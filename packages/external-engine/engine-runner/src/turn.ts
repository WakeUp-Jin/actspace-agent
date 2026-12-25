import { randomUUID } from "node:crypto";
import { delimiter } from "node:path";
import { MainAgentInbox } from "@actspace/agent";
import { detectEngine, startEngine, type EngineAvailability, type EngineEvent, type EngineProcess } from "@actspace/engine-driver";
import { coreEvent, type CoreEventDataMap, type RuntimeAgentMode, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { askApproval, ENGINE_PLUGIN_ID } from "./approval.js";
import { contentText, firstLine, jsonArgs, sanitizeToolName, summarizeTool, truncateOutput } from "./format.js";
import { registerEngineRecord } from "./record-paths.js";
import { engineSessionOf } from "./state.js";
import type { EngineDriverPort, EngineLiveEvent, EngineTurnInput, EngineTurnResult } from "./types.js";

/** 第一个工具调用出现后再等这么久，让同一次回复里并行的工具调用凑齐，再写助手消息。 */
const FLUSH_DELAY_MS = 100;
/** 停止：先中断，引擎 2 秒没停就结束进程。 */
const CLOSE_AFTER_MS = 2000;

type Call = { readonly callId: string; readonly engineId: string; readonly name: string; readonly toolName: string; readonly args: RuntimeJsonValue; readonly summary: string };
type Outcome = { readonly ok: boolean; readonly output: string; readonly status?: "aborted" | "outcome-unknown" };
type Approval = { readonly mode: "auto" | "manual"; readonly reason?: string; readonly denied: boolean };
type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
type Step = {
  readonly stepId: string;
  readonly requestId: string;
  readonly messageId: string;
  readonly calls: Call[];
  readonly results: Map<string, Outcome>;
  readonly approvals: Map<string, Approval>;
  readonly texts: string[];
  readonly keys: Set<string>;
  thinking: string | undefined;
  flushed: boolean;
  committed: number;
  usage: Usage | undefined;
  firstTokenAt: string | undefined;
};
type StepEnd = "completed" | "tool-use" | "aborted" | "failed";
type Settled = { readonly outcome: "completed" | "aborted" | "failed"; readonly error?: string };

const noop = () => undefined;
const FAILURE_CODES = { unavailable: "ENGINE_UNAVAILABLE", failed: "ENGINE_FAILED" } as const;

function isAbortError(error: unknown): boolean { return error instanceof Error && error.name === "AbortError"; }

/**
 * 跑一轮外部引擎会话（规范第 7–9、11 节）：取输入、启动驱动、把驱动的事件一步一步写进会话日志，
 * 两步之间取信箱和中途插入、用 `steer` 发给引擎，结束时返回和 `AgentLoop.runTurn` 一样的结果。
 */
export async function runEngineTurn(input: EngineTurnInput): Promise<EngineTurnResult> {
  const { session, signal } = input;
  const sessionId = session.header.sessionId;
  const inbox = new MainAgentInbox(session);
  const agentRunId = input.agentRunId;
  const turnId = randomUUID();
  const mode: RuntimeAgentMode = input.mode ?? "agent";
  const lineage = session.header.lineage;
  const driver: EngineDriverPort = input.driver ?? { detect: detectEngine, start: startEngine };
  const live = (event: Omit<EngineLiveEvent, "sessionId" | "agentRunId" | "turnId" | "workspaceRoot" | "parentSessionId" | "parentCallId">) => {
    try {
      input.live?.(Object.freeze({ ...event, sessionId, agentRunId, turnId, workspaceRoot: input.cwd, ...(lineage?.origin === "delegation" ? { parentSessionId: lineage.parentSessionId, parentCallId: lineage.parentCallId } : {}) }));
    } catch { /* 观察者不能影响执行和日志 */ }
  };

  if (input.wake && !inbox.hasPendingNotifications()) return Object.freeze({ agentRunId, turnId, reason: "completed", steps: 0, finalText: "" });

  // 日志里的调用编号在整条会话里不能重复；引擎换了进程或线程后可能从头编号，重复时前面加这一轮的编号。
  // 同一步可能先收齐多个调用再写日志，把尚未提交的编号也算进去。
  const assignedCallIds = new Set<string>();
  const hasCallId = (id: string) => assignedCallIds.has(id) || session.journal.hasToolCallId(id);
  const journalCallId = (engineId: string): string => {
    let id = engineId;
    if (hasCallId(id)) {
      id = `${turnId.slice(0, 8)}-${engineId}`;
      if (hasCallId(id)) id = `${randomUUID()}-${engineId}`;
    }
    assignedCallIds.add(id);
    return id;
  };
  let steps = 0;
  let finalText = "";
  let step: Step | undefined;
  let model: string | undefined = input.engineModel?.model;
  let proc: EngineProcess | undefined;
  let turnOpen = false;
  const carry: string[] = [];
  const deferred: string[] = [];
  let revoke: (() => void) | undefined;
  let unregisterRecord: (() => void) | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let modeRevision = 0;

  const write = <T extends keyof CoreEventDataMap>(type: T, data: CoreEventDataMap[T], append = false) =>
    session.append(coreEvent(type, data, append ? { surface: { kind: "append" } } : {}));
  const recordPath = () => proc?.recordPath;

  const engineFact = () => ({ id: input.engine, externalId: proc?.externalId ?? "", ...(proc?.recordPath ? { recordPath: proc.recordPath } : {}) });

  const openStep = async (): Promise<void> => {
    const stepId = randomUUID();
    const requestId = randomUUID();
    steps += 1;
    step = { stepId, requestId, messageId: randomUUID(), calls: [], results: new Map(), approvals: new Map(), texts: [...carry.splice(0)], keys: new Set(), thinking: undefined, flushed: false, committed: 0, usage: undefined, firstTokenAt: undefined };
    // 请求头的时间就是这一步开始等引擎回复的时间；带上外部会话的编号和记录路径，下一轮据此接上。
    const header = { requestId, turnId, stepId, routeId: "external-engine", model: model ?? input.engine, contextWindow: null, attempt: 1, agentMode: mode, agentModeRevision: modeRevision, engine: engineFact() };
    await session.appendMany([
      coreEvent("step/start", { turnId, stepId, agentRunId, stepIndex: steps }),
      coreEvent("request/header", header as CoreEventDataMap["request/header"]),
      coreEvent("request/context", { requestId, turnId, stepId, snapshot: {} }),
    ]);
    live({ kind: "run-state", stepId, message: "step-started" });
    live({ kind: "run-state", stepId, requestId, message: "request-started", model: header.model });
  };

  const callEvent = (current: Step, call: Call) => coreEvent("tool/call", { requestId: current.requestId, turnId, stepId: current.stepId, agentRunId, callId: call.callId, pluginId: ENGINE_PLUGIN_ID, name: call.toolName, args: call.args });

  /** 助手消息要在它的工具调用之前写：文字、思考、这一步要调的工具一起进这一条。 */
  const flushAssistant = async (finish?: "aborted" | "failed"): Promise<void> => {
    const current = step;
    if (current === undefined || current.flushed) return;
    current.flushed = true;
    const blocks: RuntimeJsonValue[] = [];
    if (current.thinking) blocks.push({ type: "reasoning", text: current.thinking });
    const text = current.texts.join("\n\n");
    if (text) blocks.push({ type: "text", text });
    for (const call of current.calls) blocks.push({ type: "tool-call", callId: call.callId, name: call.toolName, arguments: JSON.stringify(call.args) });
    const message = coreEvent("assistant/message", {
      messageId: current.messageId, requestId: current.requestId, turnId, stepId: current.stepId, content: blocks,
      finishReason: finish ?? (current.calls.length > 0 ? "tool-use" : "completed"), usage: {},
      ...(current.firstTokenAt ? { firstTokenAt: current.firstTokenAt } : {}),
    }, blocks.length > 0 ? { surface: { kind: "append" } } : {});
    await session.appendMany([message, ...current.calls.map((call) => callEvent(current, call))]);
    if (text) finalText = text;
  };

  const resultEvent = (current: Step, call: Call, outcome: Outcome) => {
    const approval = current.approvals.get(call.callId);
    const status = outcome.status ?? (outcome.ok ? "completed" : approval?.denied ? "denied" : "failed");
    const shown = truncateOutput(outcome.output, recordPath(), call.engineId);
    return coreEvent("tool/result", {
      ...(approval ? { approvalMode: approval.mode === "auto" ? "auto" as const : "manual" as const, ...(approval.reason ? { approvalReason: approval.reason } : {}) } : {}),
      callId: call.callId, pluginId: ENGINE_PLUGIN_ID, name: call.toolName, status, summary: call.summary,
      modelOutput: shown.text ? [{ type: "text", text: shown.text }] : [], detail: shown.detail, artifacts: [],
      failure: status === "completed" ? null : { code: status === "denied" ? "APPROVAL_DENIED" : "ENGINE_TOOL_FAILED", message: firstLine(outcome.output).slice(0, 300), retryable: false, phase: "body" },
      renderer: null,
    }, { surface: { kind: "append" } });
  };

  /** 工具结果要按调用的顺序写；排在前面的还没回来，后面的先放着。 */
  const commitReady = async (): Promise<void> => {
    const current = step;
    if (current === undefined) return;
    const events = [];
    const calls: Call[] = [];
    while (current.committed < current.calls.length) {
      const call = current.calls[current.committed]!;
      const outcome = current.results.get(call.callId);
      if (outcome === undefined) break;
      events.push(resultEvent(current, call, outcome));
      calls.push(call);
      current.committed += 1;
    }
    if (events.length === 0) return;
    const written = await session.appendMany(events);
    // 和 AgentLoop 一样：结果写进日志后发 tool-finished，界面的工具行靠它从 Running 收尾（停止时的 aborted 也走这里）。
    written.forEach((event, index) => {
      const call = calls[index]!;
      live({ kind: "tool-finished", stepId: current.stepId, requestId: current.requestId, callId: call.callId, name: call.toolName, result: event.data as unknown as NonNullable<EngineLiveEvent["result"]>, resultEventId: `v2-${event.seq}` });
    });
  };

  const closeStep = async (reason: StepEnd, force?: "aborted" | "outcome-unknown"): Promise<void> => {
    const current = step;
    if (current === undefined) return;
    await flushAssistant(reason === "aborted" || reason === "failed" ? reason : undefined);
    if (force !== undefined) for (const call of current.calls) if (!current.results.has(call.callId)) current.results.set(call.callId, { ok: false, output: "", status: force });
    await commitReady();
    await write("step/end", { turnId, stepId: current.stepId, reason, ...(current.usage ? { usage: { ...current.usage } } : {}) });
    step = undefined;
  };

  /** 每一步和这一轮的收尾：没处理完的文字放进最后一步，没回来的工具标成中止或结果不明。 */
  const settleSteps = async (outcome: Settled["outcome"]): Promise<void> => {
    const force = outcome === "completed" ? "outcome-unknown" as const : outcome === "aborted" ? "aborted" as const : "outcome-unknown" as const;
    if (step !== undefined && step.calls.length === 0 && step.texts.length === 0 && carry.length > 0) step.texts.push(...carry.splice(0));
    if (step !== undefined) await closeStep(outcome === "completed" ? (step.calls.length > 0 ? "tool-use" : "completed") : outcome, force);
    if (carry.length > 0) {
      await openStep();
      await closeStep(outcome === "completed" ? "completed" : outcome, force);
    }
  };

  const collectInput = async (): Promise<string | undefined> => {
    const parts: string[] = [];
    if (input.supplements?.has()) {
      for (const task of await input.supplements.claim()) {
        parts.push(contentText(task.content));
        live({ kind: "inbox-claimed", ...(step ? { stepId: step.stepId } : {}), messageId: task.id, source: "steer" });
      }
    }
    for (const item of await inbox.claim({ opensTurn: input.wake && steps === 0 })) {
      parts.push(contentText(item.content));
      live({ kind: "inbox-claimed", ...(step ? { stepId: step.stepId } : {}), messageId: item.messageId, ...(item.source === undefined ? {} : { source: item.source }) });
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  };

  const finish = async (settled: Settled): Promise<EngineTurnResult> => {
    try {
      if (turnOpen) {
        await write("turn/end", {
          turnId, reason: settled.outcome,
          ...(settled.outcome === "failed" ? { failure: { code: FAILURE_CODES.failed, message: settled.error ?? "外部引擎失败" } } : {}),
        });
        turnOpen = false;
      }
    } finally {
      // 和 AgentLoop 一样给界面一个这一轮结束的信号：agent_run_finished / aborted / failed 都由它转出，缺了就会一直停在运行中。
      live({
        kind: "run-state", message: settled.outcome,
        ...(settled.outcome === "failed" ? { failure: { kind: FAILURE_CODES.failed, message: settled.error ?? "外部引擎失败", retryable: false } } : {}),
      });
    }
    return Object.freeze({ agentRunId, turnId, reason: settled.outcome, steps, finalText, ...(settled.error === undefined ? {} : { error: settled.error }) });
  };

  const onAbort = () => {
    const engine = proc;
    if (engine === undefined) return;
    engine.interrupt().catch(noop);
    closeTimer ??= setTimeout(() => { engine.close().catch(noop); }, CLOSE_AFTER_MS);
  };

  try {
    modeRevision = revisionOf(session.journal.latestEvents(["agent/mode-set"]));
    await write("turn/start", { turnId, agentRunId, mode, modeRevision });
    turnOpen = true;
    live({ kind: "run-state", message: "started" });
    if (!input.wake && !hasUserMessage(session, input.messageId)) await write("user/message", { messageId: input.messageId, agentRunId, turnId, content: input.content }, true);
    // 旧日志里的插入记录不能进新的一轮；当前用户输入由 Host 的任务队列管。
    for (const item of inbox.pending()) if (item.source === "steer" || item.target === "next-turn") await inbox.discard(item.messageId, "stale-steer");

    const claimed = await collectInput();
    const userText = input.wake ? "" : contentText(input.content);
    const firstInput = [userText, claimed].filter((part): part is string => typeof part === "string" && part.length > 0).join("\n\n");
    if (firstInput.length === 0) return await finish({ outcome: "completed" });

    const availability: EngineAvailability = driver.command ? { available: true, command: driver.command } : await driver.detect(input.engine);
    if (!availability.available) return await finish({ outcome: "failed", error: firstLine(availability.reason ?? "找不到这个引擎的命令行工具") });

    const prompt = await input.prompt?.();
    const env: Record<string, string> = {};
    if (prompt?.commands && input.entrance) {
      const issued = input.entrance.issueToken(sessionId);
      revoke = issued.revoke;
      env.ACTSPACE_ENTRANCE = input.entrance.address;
      env.ACTSPACE_TOKEN = issued.token;
      env.ACTSPACE_NODE = process.execPath;
      if (input.entrance.cliBinDir) env.PATH = `${input.entrance.cliBinDir}${delimiter}${process.env.PATH ?? ""}`;
    }
    const previous = engineSessionOf(session);
    // 启动参数（引擎的沙箱档位）按这时的模式定，中途切换不重启进程。
    const launchMode = input.permissionMode();
    if (signal.aborted) return await finish({ outcome: "aborted" });
    try {
      proc = await driver.start(input.engine, {
        cwd: input.cwd,
        ...(previous?.engine === input.engine ? { resumeId: previous.externalId } : {}),
        ...(input.engineModel?.model ? { model: input.engineModel.model } : {}),
        ...(input.engineModel?.effort ? { effort: input.engineModel.effort } : {}),
        ...(prompt?.system ? { appendSystemPrompt: prompt.system } : {}),
        permission: launchMode === "full-access" ? "full-access" : "ask",
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(prompt?.commands ? { autoAllowCommandPrefixes: ["actspace"] } : {}),
        ...(availability.command ? { command: availability.command } : {}),
      });
    } catch (error) {
      return await finish({ outcome: "failed", error: firstLine(error instanceof Error ? error.message : String(error)) });
    }
    unregisterRecord = registerEngineRecord(proc.recordPath, { sessionId, ...(session.header.space ? { spaceId: session.header.space.spaceId } : {}), ...(session.header.lineage?.origin === "delegation" ? { parentSessionId: session.header.lineage.parentSessionId } : {}) });
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });

    const active = proc;
    const settleApprovals = async (event: Extract<EngineEvent, { type: "approval" }>): Promise<void> => {
      if (step === undefined) await openStep();
      const current = step!;
      let call = event.callId === undefined ? undefined : current.calls.find((item) => item.engineId === event.callId);
      if (call === undefined) {
        call = { callId: journalCallId(event.callId ?? `approval-${event.requestId}`), engineId: event.callId ?? `approval-${event.requestId}`, name: event.name, toolName: sanitizeToolName(event.name), args: jsonArgs(event.input), summary: summarizeTool(event.name, event.input) };
        current.calls.push(call);
        if (current.flushed) await session.append(callEvent(current, call));
      }
      await flushAssistant();
      // 每次来问都按当时的权限模式处理；定下来之前模式又变了就按新模式重来。
      for (;;) {
        const permission = input.permissionMode();
        if (permission === "full-access") { await active.respond(event.requestId, signal.aborted ? "deny" : "allow").catch(noop); return; }
        const outcome = await askApproval({
          session, port: input.approval, callId: call.callId, toolName: call.toolName, summary: call.summary, args: call.args, agentRunId,
          ...(input.agentId ? { agentId: input.agentId } : {}), ...(model ? { model } : {}), workspaceRoot: input.cwd,
          mode: permission, signal, modeChanged: () => input.permissionMode() !== permission,
          ...(input.subscribePermissionMode ? { subscribePermissionMode: input.subscribePermissionMode } : {}),
          ...(input.memberApproval ? { memberApproval: true } : {}),
        });
        if (outcome === "mode-changed") continue;
        current.approvals.set(call.callId, { mode: outcome.mode, ...(outcome.reason ? { reason: outcome.reason } : {}), denied: !outcome.allow });
        await active.respond(event.requestId, outcome.allow ? "allow" : "deny").catch(noop);
        return;
      }
    };

    const onEvent = async (event: EngineEvent): Promise<void> => {
      switch (event.type) {
        case "text-delta": {
          if (step === undefined) await openStep();
          const current = step!;
          // 同一步里工具调用之后来的文字属于下一步，那一步的消息编号现在还没有，不转发。
          if (current.calls.length > 0) break;
          current.firstTokenAt ??= new Date().toISOString();
          live({ kind: "assistant-delta", stepId: current.stepId, requestId: current.requestId, messageId: current.messageId, message: event.delta });
          break;
        }
        case "assistant-text": {
          if (step === undefined) await openStep();
          const current = step!;
          // 工具调用之后来的文字是下一次回复：先把这一步写下来，文字留给下一步。
          if (current.calls.length > 0) {
            await flushAssistant();
            if (event.text) carry.push(event.text);
            break;
          }
          if (current.keys.has(event.messageKey)) break;
          current.keys.add(event.messageKey);
          if (event.text) current.texts.push(event.text);
          if (event.thinking) current.thinking = event.thinking;
          break;
        }
        case "tool-call": {
          if (step === undefined) await openStep();
          const current = step!;
          if (current.calls.some((item) => item.engineId === event.callId)) break;
          const call: Call = { callId: journalCallId(event.callId), engineId: event.callId, name: event.name, toolName: sanitizeToolName(event.name), args: jsonArgs(event.input), summary: summarizeTool(event.name, event.input) };
          current.calls.push(call);
          // 助手消息已经写出去的步里又来了调用：直接补写调用记录。
          if (current.flushed) await session.append(callEvent(current, call));
          live({ kind: "tool-prepared", stepId: current.stepId, requestId: current.requestId, callId: call.callId, name: call.toolName, arguments: call.args });
          live({ kind: "tool-started", stepId: current.stepId, requestId: current.requestId, callId: call.callId, name: call.toolName });
          break;
        }
        case "tool-result": {
          const current = step;
          const target = current?.calls.find((item) => item.engineId === event.callId);
          if (current === undefined || target === undefined) break;
          await flushAssistant();
          current.results.set(target.callId, { ok: event.ok, output: event.output });
          await commitReady();
          if (current.committed === current.calls.length) {
            await closeStep("tool-use");
            const extra = await collectInput();
            if (extra !== undefined) await active.steer(extra).catch(() => { deferred.push(extra); });
            await openStep();
          }
          break;
        }
        case "usage": {
          if (event.model) model = event.model;
          if (step === undefined) break;
          const usage = step.usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
          usage.inputTokens += event.inputTokens;
          usage.outputTokens += event.outputTokens;
          usage.cacheReadTokens += event.cacheReadTokens ?? 0;
          usage.cacheWriteTokens += event.cacheWriteTokens ?? 0;
          step.usage = usage;
          break;
        }
        case "approval":
          await settleApprovals(event);
          break;
        default:
          break;
      }
    };

    const iterator = active.events[Symbol.asyncIterator]();
    let pending: Promise<IteratorResult<EngineEvent>> | undefined;
    await openStep();
    const sent = [prompt?.notices, firstInput].filter((part): part is string => typeof part === "string" && part.length > 0).join("\n\n");
    try { await active.send(sent); } catch (error) {
      await settleSteps("failed");
      return await finish({ outcome: "failed", error: firstLine(error instanceof Error ? error.message : String(error)) });
    }

    let end: { outcome: "completed" | "interrupted" | "failed"; error?: string } | undefined;
    for (;;) {
      pending ??= iterator.next();
      const waiting = step !== undefined && !step.flushed && step.calls.length > 0;
      let result: IteratorResult<EngineEvent> | "flush";
      if (waiting) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        result = await Promise.race([pending, new Promise<"flush">((resolve) => { timer = setTimeout(() => resolve("flush"), FLUSH_DELAY_MS); })]);
        if (timer !== undefined) clearTimeout(timer);
        if (result === "flush") { await flushAssistant(); continue; }
      } else result = await pending;
      pending = undefined;
      if (result.done) { end = { outcome: signal.aborted ? "interrupted" : "failed", error: "外部引擎进程提前退出" }; break; }
      const event = result.value;
      if (event.type !== "turn-end") { await onEvent(event); continue; }
      const outcome = signal.aborted || event.outcome === "interrupted" ? "interrupted" : event.outcome;
      if (outcome === "completed") {
        const extra = [...deferred.splice(0), await collectInput()].filter((part): part is string => typeof part === "string");
        if (extra.length > 0) {
          // 引擎说做完了，信箱里还有没取的：这一步收尾，再接着发给引擎，仍算在这一轮里。
          await closeStep(step !== undefined && step.calls.length > 0 ? "tool-use" : "completed", "outcome-unknown");
          await openStep();
          try { await active.send(extra.join("\n\n")); } catch (error) {
            end = { outcome: "failed", error: firstLine(error instanceof Error ? error.message : String(error)) };
            break;
          }
          continue;
        }
      }
      end = { outcome, ...(event.error ? { error: event.error } : {}) };
      break;
    }
    const settled: Settled = end.outcome === "completed" ? { outcome: "completed" } : end.outcome === "interrupted" ? { outcome: "aborted" } : { outcome: "failed", error: end.error ?? "外部引擎失败" };
    await settleSteps(settled.outcome);
    return await finish(settled);
  } catch (error) {
    if (isAbortError(error) && signal.aborted) {
      await settleSteps("aborted").catch(noop);
      return await finish({ outcome: "aborted" }).catch(() => Object.freeze({ agentRunId, turnId, reason: "aborted" as const, steps, finalText }));
    }
    const message = firstLine(error instanceof Error ? error.message : String(error));
    await settleSteps("failed").catch(noop);
    return await finish({ outcome: "failed", error: message }).catch(() => Object.freeze({ agentRunId, turnId, reason: "failed" as const, steps, finalText, error: message }));
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    revoke?.();
    unregisterRecord?.();
    await proc?.close().catch(noop);
  }
}

function revisionOf(events: readonly { readonly type: string; readonly data: unknown }[]): number {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const data = event.data as { revision?: unknown } | null;
    if (event.type === "agent/mode-set" && data !== null && typeof data === "object" && typeof data.revision === "number") return data.revision;
  }
  return 0;
}

const USER_MESSAGE_IDS = Symbol.for("actspace.user-message-ids");
function hasUserMessage(session: EngineTurnInput["session"], messageId: string): boolean {
  const ids = session.journal.project(USER_MESSAGE_IDS, () => new Set<string>(), (prior, event) => {
    const data = event.data as { messageId?: unknown } | null;
    if (event.type !== "user/message" || data === null || typeof data !== "object" || typeof data.messageId !== "string") return prior;
    const next = new Set(prior);
    next.add(data.messageId);
    return next;
  });
  return ids.has(messageId) || session.journal.surface.entries.some((entry) => entry.node.kind === "user" && entry.node.messageId === messageId);
}
