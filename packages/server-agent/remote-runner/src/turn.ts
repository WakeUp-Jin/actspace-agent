import type { RemoteSubmission } from "@actspace/session-journal";
import { randomUUID } from "node:crypto";
import { MainAgentInbox } from "@actspace/agent";
import { coreEvent, type ApprovalDecision, type ApprovalRequest, type CoreEventDataMap, type RuntimeAgentMode, type RuntimeJsonValue, type SessionEventEnvelopeV1, type TaskSnapshot } from "@actspace/shared/runtime-v2";
import { confirmStop, restartTail } from "./stop.js";
import { ApprovalMirror } from "./approval.js";
import { contentText, firstLine, isRecord, isTransient, messageText } from "./format.js";
import { hasRecordedInput, interruptedRemoteTurnOf, mirroredIdsOf, remoteSessionIdFor, remoteSessionOf, stoppedRemoteTurn, stoppedSubmissions, submissionEvent, submissionOwner } from "./state.js";
import type { RemoteLiveEvent, RemoteSession, RemoteTurnInput, RemoteTurnResult } from "./types.js";

const DEFAULT_CANCEL_WAIT_MS = 10_000;
const DEFAULT_POLL_MS = 1_000;
/** 这么久没收到服务器推来的事件，主动读一次任务状态和日志，防止漏掉通知。 */
const REFRESH_AFTER_MS = 5_000;
export const OFFLINE_MESSAGE = "服务器连不上，这一轮没有执行。";
const FAILURE_CODES = { offline: "SERVER_OFFLINE", failed: "SERVER_RUN_FAILED" } as const;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

type OpenStep = { readonly stepId: string; readonly calls: Map<string, { readonly pluginId: string; readonly name: string }>; readonly resulted: Set<string> };
type Settled = { readonly outcome: "completed" | "aborted" | "failed"; readonly error?: string; /** 电脑退出打断的：服务器那一轮没有取消，本机记「被打断」，下次启动接着观察。 */ readonly interrupted?: boolean };

const noop = () => undefined;

/**
 * 跑一轮服务器 Agent 的成员会话（规范第 6.1 节）：看连接、取输入、找到或新建服务器上的会话、`tasks.submit`、
 * 订阅并把服务器的事件按本机格式一步一步写进会话日志、两步之间取信箱和中途插入、结束时返回和 `AgentLoop.runTurn` 一样的结果。
 *
 * 断线时这一轮不结束，等连回来后补抄：服务器的事件按编号去重（服务器日志里的序号，以及步骤、消息、调用的编号），
 * 补写不会重复。停止时先取消服务器那一轮，等它确认；`cancelWaitMs` 内没确认则明确报告失败，留下停止目标供重连核对。
 */
export async function runRemoteTurn(input: RemoteTurnInput): Promise<RemoteTurnResult> {
  const { session, port, hostId, signal } = input;
  const sessionId = session.header.sessionId;
  const inbox = new MainAgentInbox(session);
  const agentRunId = input.agentRunId;
  const turnId = randomUUID();
  const mode: RuntimeAgentMode = input.mode ?? "agent";
  const pollMs = input.pollMs ?? DEFAULT_POLL_MS;
  const cancelWaitMs = input.cancelWaitMs ?? DEFAULT_CANCEL_WAIT_MS;
  const live = (event: Omit<RemoteLiveEvent, "sessionId" | "agentRunId" | "turnId" | "workspaceRoot">) => {
    try { input.live?.(Object.freeze({ ...event, sessionId, agentRunId, turnId, workspaceRoot: input.cwd })); } catch { /* 观察者不能影响执行和日志 */ }
  };
  const write = <T extends keyof CoreEventDataMap>(type: T, data: CoreEventDataMap[T], surface?: SessionEventEnvelopeV1["surface"]) =>
    session.append(coreEvent(type, data, surface ? { surface } : {}));

  // 叫醒时上一轮是被重启打断的远程轮：接着观察它，不管信箱有没有信。
  const resume = input.wake ? interruptedRemoteTurnOf(session, true) : undefined;
  if (input.wake && stoppedRemoteTurn(session)) return Object.freeze({ agentRunId, turnId, reason: "aborted", steps: 0, finalText: "" });
  if (input.wake && !inbox.hasPendingNotifications() && resume === undefined) return Object.freeze({ agentRunId, turnId, reason: "completed", steps: 0, finalText: "" });

  // 1. 看连接：连不上就不取信，信留在信箱里，连回来时由 Space 叫醒。
  if (!resume && port.status(hostId) !== "connected") {
    if (input.wake) return Object.freeze({ agentRunId, turnId, reason: "failed", steps: 0, finalText: "", error: OFFLINE_MESSAGE });
    await write("turn/start", { turnId, agentRunId, mode, modeRevision: revisionOf(session.journal.latestEvents(["agent/mode-set"])) });
    if (!hasRecordedInput(session, agentRunId, input.messageId)) await write("user/message", { messageId: input.messageId, agentRunId, turnId, content: input.content }, { kind: "append" });
    await write("turn/end", { turnId, reason: "failed", failure: { code: FAILURE_CODES.offline, message: OFFLINE_MESSAGE } });
    live({ kind: "run-state", message: "failed", failure: { kind: FAILURE_CODES.offline, message: OFFLINE_MESSAGE, retryable: true } });
    return Object.freeze({ agentRunId, turnId, reason: "failed", steps: 0, finalText: "", error: OFFLINE_MESSAGE });
  }

  let steps = 0;
  let finalText = "";
  let open: OpenStep | undefined;
  let turnOpen = false;
  let remoteId = "";
  let subscriptionId: string | undefined;
  let lastSeq = -1;
  let tasks: TaskSnapshot | undefined;
  let primaryTaskId: string | undefined;
  let needResync = false;
  let lastEventAt = Date.now();
  let insertCount = resume ? (resume.inserts?.length ?? 0) + 1 : 0;
  let modeRevision = 0;
  let stepBoundary = false;
  const ours = new Set<string>();
  const deferred: RemoteSubmission[] = [...(resume?.inserts ?? [])];
  const inserts = [...deferred];
  const skipSteps = new Set<string>();
  const incoming: { readonly subscriptionId: string; readonly value: unknown }[] = [];
  let notify: (() => void) | undefined;
  const wakeUp = () => notify?.();
  const idle = (ms: number) => new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); notify = undefined; resolve(); };
    const timer = setTimeout(done, ms);
    notify = done;
  });
  const remote = <T = unknown>(method: Parameters<typeof port.call>[1], params: Readonly<Record<string, unknown>> = {}) => port.call(hostId, method, { sessionId: remoteId, ...params }) as Promise<T>;
  const mirror = new ApprovalMirror({
    session, port: input.approval, hostId, hostName: input.hostName ?? hostId, agentId: input.agentId ?? `main:${sessionId}`, agentRunId, signal,
    decide: async (requestId, kind) => { await remote("approvals.decide", { requestId, kind }); },
  });

  const closeStep = async (reason: "completed" | "tool-use" | "aborted" | "failed" | "interrupted", usage?: RuntimeJsonValue): Promise<void> => {
    const current = open;
    if (current === undefined) return;
    open = undefined;
    // 没拿到结果的调用补一条，日志里每个调用都得有结果。
    for (const [callId, call] of current.calls) {
      if (current.resulted.has(callId)) continue;
      const status = reason === "aborted" ? "aborted" as const : "outcome-unknown" as const;
      const event = await write("tool/result", { callId, pluginId: call.pluginId, name: call.name, status, summary: call.name, modelOutput: [], detail: [], artifacts: [], failure: { code: "SERVER_RESULT_MISSING", message: "没有收到服务器上这个工具的结果", retryable: false, phase: "body" }, renderer: null }, { kind: "append" });
      live({ kind: "tool-finished", stepId: current.stepId, callId, name: call.name, result: event.data as unknown as NonNullable<RemoteLiveEvent["result"]>, resultEventId: `v2-${event.seq}` });
    }
    await write("step/end", { turnId, stepId: current.stepId, reason, ...(usage === undefined ? {} : { usage }) });
  };

  /** 把服务器日志里的一条事件按本机格式写一份。已经写过的（按编号）不再写。 */
  const mirrorEvent = async (event: SessionEventEnvelopeV1): Promise<void> => {
    const data = isRecord(event.data) ? event.data : undefined;
    if (data === undefined) return;
    const ids = mirroredIdsOf(session);
    const str = (key: string): string | undefined => (typeof data[key] === "string" ? data[key] as string : undefined);
    const stepId = str("stepId");
    const inStep = stepId !== undefined && open?.stepId === stepId;
    switch (event.type) {
      case "step/start": {
        if (stepId === undefined) return;
        if (ids.steps.has(stepId)) { skipSteps.add(stepId); return; }
        if (open !== undefined) await closeStep("interrupted");
        steps += 1;
        await write("step/start", { turnId, stepId, agentRunId, stepIndex: steps, metadata: { remoteSeq: event.seq } });
        open = { stepId, calls: new Map(), resulted: new Set() };
        live({ kind: "run-state", stepId, message: "step-started" });
        return;
      }
      case "request/header": {
        const requestId = str("requestId");
        if (!inStep || requestId === undefined || ids.headers.has(requestId)) return;
        const model = str("model") ?? "server";
        await session.appendMany([
          coreEvent("request/header", { requestId, turnId, stepId: stepId!, routeId: str("routeId") ?? "server", model, contextWindow: typeof data.contextWindow === "number" ? data.contextWindow : null, attempt: typeof data.attempt === "number" ? data.attempt : 1, agentMode: mode, agentModeRevision: modeRevision, remote: { hostId, sessionId: remoteId } }),
          // 请求详情留在服务器上，本机的是空的。
          coreEvent("request/context", { requestId, turnId, stepId: stepId!, snapshot: {} }),
        ]);
        live({ kind: "run-state", stepId: stepId!, requestId, message: "request-started", model });
        return;
      }
      case "assistant/message": {
        const messageId = str("messageId"), requestId = str("requestId");
        if (!inStep || messageId === undefined || requestId === undefined || ids.messages.has(messageId) || data.recovery !== undefined) return;
        await write("assistant/message", { messageId, requestId, turnId, stepId: stepId!, content: data.content as RuntimeJsonValue, finishReason: str("finishReason") ?? "completed", usage: (data.usage ?? {}) as RuntimeJsonValue, ...(str("firstTokenAt") ? { firstTokenAt: str("firstTokenAt")! } : {}) }, event.surface);
        const text = messageText(data.content);
        if (text) finalText = text;
        return;
      }
      case "tool/call": {
        const callId = str("callId"), requestId = str("requestId"), name = str("name");
        if (!inStep || callId === undefined || requestId === undefined || name === undefined || ids.calls.has(callId)) return;
        const pluginId = str("pluginId") ?? "server";
        await write("tool/call", { requestId, turnId, stepId: stepId!, agentRunId, callId, pluginId, name, args: (data.args ?? {}) as RuntimeJsonValue }, event.surface);
        open!.calls.set(callId, { pluginId, name });
        live({ kind: "tool-prepared", stepId: stepId!, requestId, callId, name, arguments: (data.args ?? {}) as RuntimeJsonValue });
        live({ kind: "tool-started", stepId: stepId!, requestId, callId, name });
        return;
      }
      case "tool/result": {
        const callId = str("callId");
        if (callId === undefined || open?.calls.has(callId) !== true || ids.results.has(callId)) return;
        const written = await write("tool/result", data as unknown as CoreEventDataMap["tool/result"], event.surface);
        const call = open?.calls.get(callId);
        open?.resulted.add(callId);
        live({ kind: "tool-finished", ...(open ? { stepId: open.stepId } : {}), callId, name: call?.name ?? str("name") ?? "tool", result: written.data as unknown as NonNullable<RemoteLiveEvent["result"]>, resultEventId: `v2-${written.seq}` });
        return;
      }
      case "step/end": {
        if (!inStep) return;
        const reason = str("reason");
        await closeStep(reason === "tool-use" || reason === "aborted" || reason === "failed" || reason === "interrupted" ? reason : "completed", data.usage as RuntimeJsonValue | undefined);
        stepBoundary = true;
        return;
      }
      case "permission/asked": {
        const requestId = str("requestId");
        if (requestId === undefined || ids.decided.has(requestId)) return;
        await mirror.asked(data as unknown as ApprovalRequest, ids.asked.has(requestId));
        return;
      }
      case "permission/decided": {
        const requestId = str("requestId");
        if (requestId === undefined) return;
        await mirror.decided(data as unknown as ApprovalDecision, ids.decided.has(requestId));
        return;
      }
      default: return;
    }
  };

  const applyEvent = async (event: SessionEventEnvelopeV1): Promise<void> => {
    if (event.seq <= lastSeq) return;
    lastSeq = event.seq;
    await mirrorEvent(event);
  };

  /** 从记下的服务器序号往后补：`sessions.page` 只能往前翻，从最新一页翻到接上为止，再按序号从小到大写。 */
  const catchUp = async (): Promise<void> => {
    const collected: SessionEventEnvelopeV1[] = [];
    let before: number | undefined;
    for (let pages = 0; pages < 200; pages++) {
      const page = await remote<{ window?: { events: SessionEventEnvelopeV1[]; fromSeq: number; beforeSeq: number | null } }>("sessions.page", before === undefined ? {} : { beforeSeq: before });
      const window = page.window;
      if (window === undefined) break;
      collected.unshift(...window.events.filter((event) => event.seq > lastSeq));
      if (window.fromSeq <= lastSeq + 1 || window.beforeSeq === null || window.events.length === 0) break;
      before = window.fromSeq;
    }
    collected.sort((a, b) => a.seq - b.seq);
    for (const event of collected) await applyEvent(event);
  };

  const refreshTasks = async (): Promise<void> => {
    const result = await remote<{ snapshot: TaskSnapshot }>("tasks.command", { op: "snapshot" });
    tasks = result.snapshot;
  };

  /** 订阅服务器会话。第一次记下现在的日志位置（之前的事件不属于这一轮），重连时从记下的序号补。 */
  const observe = async (first: boolean): Promise<void> => {
    const result = await remote<{ subscriptionId: string; snapshot: { observation: { snapshot: { throughJournalSeq: number } }; tasks: TaskSnapshot } }>("sessions.observe");
    if (subscriptionId && subscriptionId !== result.subscriptionId) {
      void port.call(hostId, "sessions.unobserve", { subscriptionId }).catch(noop);
    }
    subscriptionId = result.subscriptionId;
    tasks = result.snapshot.tasks;
    if (first) lastSeq = result.snapshot.observation.snapshot.throughJournalSeq;
    else await catchUp();
  };

  /** 重启后接着观察：找回上一轮在服务器上的任务，从记下的那一步往后补抄。 */
  const resumeObserve = async (previous: NonNullable<typeof resume>): Promise<string> => {
    const result = await remote<{ subscriptionId: string; snapshot: { observation: { snapshot: { throughJournalSeq: number } }; tasks: TaskSnapshot } }>("sessions.observe");
    if (subscriptionId && subscriptionId !== result.subscriptionId) {
      void port.call(hostId, "sessions.unobserve", { subscriptionId }).catch(noop);
    }
    subscriptionId = result.subscriptionId;
    tasks = result.snapshot.tasks;
    const known = new Set([previous.agentRunId, ...inserts.map(intent => intent.submissionId)]);
    const mine = tasks.tasks.filter(task => known.has(task.submissionId));
    const primary = mine.find((task) => task.submissionId === previous.agentRunId);
    if (primary === undefined) {
      if (!previous.submission) throw new Error("服务器上找不到被打断的那一轮。");
      lastSeq = previous.submission.cursor;
      return sendOriginal(previous.submission);
    }
    for (const task of mine) ours.add(task.taskId);
    insertCount = Math.max(mine.length, inserts.length + 1);
    lastSeq = previous.lastStepSeq === undefined ? previous.submission?.cursor ?? result.snapshot.observation.snapshot.throughJournalSeq : previous.lastStepSeq - 1;
    await catchUp();
    return primary.taskId;
  };

  const connected = async <T>(operation: () => Promise<T>): Promise<T> => {
    for (;;) {
      signal.throwIfAborted();
      if (stoppedRemoteTurn(session)) throw new Error("这轮任务已经停止。");
      if (port.status(hostId) === "connected") {
        unsubscribe ??= subscribe();
        try { return await operation(); }
        catch (error) { if (!isTransient(error)) throw error; }
      }
      await idle(pollMs);
    }
  };
  const reattach = (previous: NonNullable<typeof resume>) => connected(() => resumeObserve(previous));

  const ensureRemote = async (): Promise<string> => {
    const known = remoteSessionOf(session);
    if (known !== undefined && known.hostId === hostId) return known.sessionId;
    const id = remoteSessionIdFor(sessionId);
    const space = input.space;
    if (space === undefined) throw new Error("这条会话不属于任何 Space");
    const describe = await connected(() => port.call(hostId, "host.describe", {})) as { workspaces?: readonly { id: string }[] };
    const workspaceId = describe.workspaces?.[0]?.id;
    if (workspaceId === undefined) throw new Error("服务器没有发布工作区");
    await connected(async () => {
      try {
        await port.call(hostId, "sessions.create", { sessionId: id, workspaceId, agentForm: "agent", spaceMember: { spaceId: space.spaceId, spaceName: space.spaceName } });
      } catch (error) {
        // 编号固定：已经建过（上一次发出后没收到回复）就接着用，其他错误照报。
        try { await port.call(hostId, "sessions.page", { sessionId: id }); } catch { throw error; }
      }
    });
    return id;
  };

  const collectInput = async (): Promise<string | undefined> => {
    const parts: string[] = [];
    if (input.supplements?.has()) {
      for (const task of await input.supplements.claim()) {
        parts.push(contentText(task.content));
        live({ kind: "inbox-claimed", ...(open ? { stepId: open.stepId } : {}), messageId: task.id, source: "steer" });
      }
    }
    for (const item of await inbox.claim({ opensTurn: input.wake && steps === 0 })) {
      parts.push(contentText(item.content));
      live({ kind: "inbox-claimed", ...(open ? { stepId: open.stepId } : {}), messageId: item.messageId, ...(item.source === undefined ? {} : { source: item.source }) });
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  };

  let durableIntent = resume?.submission;
  const remember = async (intent: RemoteSubmission) => {
    await session.append({ type: submissionEvent, eventVersion: 1, source: { ownerPluginId: submissionOwner },
      data: { ...intent, turnId }, surface: null });
    await session.flush();
    if (intent.submissionId === (resume?.agentRunId ?? agentRunId)) durableIntent = intent;
    else inserts.push(intent);
  };
  const sendOriginal = async ({ submissionId, content, spaceContext }: RemoteSubmission) => {
    signal.throwIfAborted();
    if (stoppedRemoteTurn(session)) throw new Error("这轮任务已经停止。");
    const receipt = await remote<{ task: { taskId: string } }>("tasks.submit", {
      submissionId, ...(submissionId === durableIntent?.submissionId ? { agentRunId: submissionId } : {}), content, ...(spaceContext ? { spaceContext } : {}),
    });
    ours.add(receipt.task.taskId);
    return receipt.task.taskId;
  };
  const prepare = async (text: string, submissionId: string): Promise<RemoteSubmission> => {
    const prompt = await input.prompt?.();
    const spaceContext = prompt?.system === undefined ? undefined : { system: prompt.system, ...(prompt.notices ? { notices: prompt.notices } : {}) };
    const intent = { turnId, hostId, sessionId: remoteId, submissionId, content: text, cursor: lastSeq, ...(spaceContext ? { spaceContext } : {}) };
    await remember(intent);
    return intent;
  };

  let recoveredInput = resume?.submission ? resume.unsent : undefined;
  const insertPending = async (): Promise<void> => {
    // A later claim may have survived without its intent even if older inserts are already terminal.
    if (recoveredInput || !deferred.length) {
      const fresh = recoveredInput || await collectInput();
      if (fresh) {
        deferred.push(await prepare(fresh, `${agentRunId}:in:${++insertCount}`));
        recoveredInput = undefined;
      }
    }
    while (deferred.length > 0) {
      const intent = deferred[0]!;
      const existing = tasks?.tasks.find(task => task.submissionId === intent.submissionId);
      const taskId = existing?.taskId ?? await sendOriginal(intent);
      ours.add(taskId);
      deferred.shift();
      const running = tasks?.runs.find((run) => run.state === "running" && ours.has(run.taskId));
      if (running !== undefined) {
        try {
          const snapshot = (await remote<{ snapshot: TaskSnapshot }>("tasks.command", { op: "snapshot" })).snapshot;
          tasks = snapshot;
          await remote("tasks.command", { op: "designate", taskId, runId: running.runId, revision: snapshot.revision });
        } catch (error) {
          if (isTransient(error)) throw error;
          /* 指不上（那一轮刚结束）：任务留在队列里成为下一轮 */
        }
      }
    }
  };

  const finished = (): { readonly outcome: Settled["outcome"]; readonly error?: string; readonly text?: string } | undefined => {
    if (tasks === undefined || primaryTaskId === undefined) return undefined;
    let primary;
    let waiting = false;
    for (const id of ours) {
      const task = tasks.tasks.find(item => item.taskId === id);
      const tail = task && restartTail(tasks, task);
      if (tail === "exhausted") return { outcome: "failed", error: "服务器连续三次续跑未完成，已暂停，等待人工处理。" };
      if (!tail || !TERMINAL.has(tail.state)) waiting = true;
      if (id === primaryTaskId) primary = tail;
    }
    if (waiting || !primary) return;
    const run = tasks.runs.find((item) => item.taskId === primary?.taskId);
    const result = isRecord(run?.result) ? run.result : undefined;
    const text = typeof result?.finalText === "string" ? result.finalText : undefined;
    const state = run?.state ?? primary?.state;
    if (state === "completed") return { outcome: "completed", ...(text === undefined ? {} : { text }) };
    if (state === "cancelled") return { outcome: "aborted" };
    const reported = typeof result?.error === "string" ? firstLine(result.error) : undefined;
    return { outcome: "failed", error: reported ?? (state === "interrupted" ? "服务器上的这一轮被中断了" : "服务器上的这一轮失败了") };
  };

  const finish = async (settled: Settled): Promise<RemoteTurnResult> => {
    try {
      if (turnOpen) {
        await write("turn/end", { turnId, reason: settled.interrupted ? "interrupted" : settled.outcome, ...(settled.outcome === "failed" ? { failure: { code: FAILURE_CODES.failed, message: settled.error ?? "服务器上的这一轮失败了" } } : {}) });
        turnOpen = false;
      }
    } finally {
      live({ kind: "run-state", message: settled.outcome, ...(settled.outcome === "failed" ? { failure: { kind: FAILURE_CODES.failed, message: settled.error ?? "服务器上的这一轮失败了", retryable: false } } : {}) });
    }
    return Object.freeze({ agentRunId, turnId, reason: settled.outcome, steps, finalText, ...(settled.error === undefined ? {} : { error: settled.error }) });
  };

  const drain = async (): Promise<void> => {
    while (incoming.length > 0) {
      const item = incoming.shift()!;
      if (item.subscriptionId !== subscriptionId || !isRecord(item.value)) continue;
      lastEventAt = Date.now();
      const value = item.value;
      if (value.kind === "projection" && isRecord(value.update) && isRecord(value.update.event)) {
        const event = value.update.event as unknown as SessionEventEnvelopeV1;
        if (event.seq > lastSeq + 1) await catchUp();
        await applyEvent(event);
      } else if (value.kind === "tasks" && isRecord(value.snapshot)) {
        tasks = value.snapshot as unknown as TaskSnapshot;
      } else if (value.kind === "live" && isRecord(value.event)) {
        const event = value.event;
        if ((event.kind === "assistant-delta" || event.kind === "reasoning-delta") && typeof event.message === "string" && typeof event.stepId === "string" && open?.stepId === event.stepId && typeof event.requestId === "string" && typeof event.messageId === "string") {
          live({ kind: event.kind, stepId: event.stepId, requestId: event.requestId, messageId: event.messageId, message: event.message });
        }
      }
    }
  };

  const cancellation = async (): Promise<Settled> => {
    if (signal.reason === "host-shutdown") return { outcome: "aborted", interrupted: true };
    if (!durableIntent) return { outcome: "aborted" };
    const target = stoppedSubmissions(session).get(durableIntent.submissionId) ?? { primary: durableIntent, inserts };
    if (await confirmStop(port, target, cancelWaitMs, pollMs).catch(() => false)) return { outcome: "aborted" };
    return { outcome: "failed", error: "服务器尚未确认停止，重连后将继续核对。" };
  };

  // A port can exist before its connection registry mounts. Subscribe only once connected.
  let unsubscribe: (() => void) | undefined;
  const subscribe = () => port.subscribe((id, event) => {
    if (id !== hostId) return;
    incoming.push({ subscriptionId: event.subscriptionId, value: event.value });
    wakeUp();
  });
  const unsubscribeStatus = port.onStatusChange((id) => { if (id === hostId) { if (port.status(hostId) !== "connected") needResync = true; wakeUp(); } });
  const onAbort = wakeUp;

  try {
    modeRevision = revisionOf(session.journal.latestEvents(["agent/mode-set"]));
    await write("turn/start", { turnId, agentRunId, mode, modeRevision });
    turnOpen = true;
    live({ kind: "run-state", message: "started" });
    if (!input.wake && !hasRecordedInput(session, agentRunId, input.messageId)) await write("user/message", { messageId: input.messageId, agentRunId, turnId, content: input.content }, { kind: "append" });
    // 旧日志里的插入记录不能进新的一轮。
    for (const item of inbox.pending()) if (item.source === "steer" || item.target === "next-turn") await inbox.discard(item.messageId, "stale-steer");

    const claimed = resume?.submission ? undefined : await collectInput();
    const userText = input.wake ? (resume?.unsent ?? "") : contentText(input.content);
    const firstInput = [userText, claimed].filter((part): part is string => typeof part === "string" && part.length > 0).join("\n\n");
    if (!resume?.submission && resume?.lastStepSeq === undefined && firstInput.length === 0) return await finish({ outcome: "completed" });
    if (signal.aborted || stoppedRemoteTurn(session)) return await finish(await cancellation());
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      if (resume?.submission || resume?.lastStepSeq !== undefined) {
        if (resume.submission && resume.submission.hostId !== hostId) throw new Error("远端服务已改变，无法继续观察。");
        remoteId = resume.submission?.sessionId ?? await ensureRemote();
        primaryTaskId = await reattach(resume);
        // 信箱里新来的信照常插给还在跑的那一轮。
        stepBoundary = true;
      } else {
        remoteId = await ensureRemote();
        await connected(() => remote("sessions.update", { patch: { permissionMode: input.permissionMode() } }));
        await connected(() => observe(true));
        const primaryId = resume?.agentRunId ?? agentRunId;
        const intent = await prepare(firstInput, primaryId);
        try { primaryTaskId = await sendOriginal(intent); }
        catch (error) {
          if (!isTransient(error)) throw error;
          primaryTaskId = await reattach({ agentRunId: primaryId, submission: intent, lastStepSeq: undefined });
        }
      }
    } catch (error) {
      if (signal.aborted || stoppedRemoteTurn(session)) return await finish(await cancellation());
      return await finish({ outcome: "failed", error: isTransient(error) ? OFFLINE_MESSAGE : firstLine(error instanceof Error ? error.message : String(error)) });
    }

    let end: { readonly outcome: Settled["outcome"]; readonly error?: string; readonly text?: string; readonly interrupted?: boolean } | undefined;
    for (;;) {
      // 电脑退出：服务器那一轮照常跑完，不取消；本机记「被打断」，下次启动按记下的编号接着观察。
      if (signal.aborted || stoppedRemoteTurn(session)) { end = await cancellation(); break; }
      if (needResync || port.status(hostId) !== "connected") {
        if (port.status(hostId) === "connected") {
          try { await observe(false); await mirror.flush(); needResync = false; } catch (error) { if (!isTransient(error)) throw error; }
        }
      }
      if (!needResync) {
        try {
          await drain();
          if (stepBoundary || deferred.length > 0) { stepBoundary = false; if (!signal.aborted) await insertPending(); }
          if (signal.aborted) continue;
          if (Date.now() - lastEventAt > REFRESH_AFTER_MS) { lastEventAt = Date.now(); await refreshTasks(); await catchUp(); }
          const done = finished();
          if (done !== undefined) { await catchUp(); await drain(); end = finished() ?? done; break; }
        } catch (error) {
          if (!isTransient(error)) throw error;
          needResync = true;
        }
      }
      if (incoming.length === 0) await idle(pollMs);
    }
    if (end.text !== undefined) finalText = end.text;
    if (open !== undefined) await closeStep(end.interrupted ? "interrupted" : end.outcome === "completed" ? "completed" : end.outcome === "aborted" ? "aborted" : "failed");
    await mirror.close(end.outcome === "aborted" ? "aborted" : "failed");
    return await finish(end);
  } catch (error) {
    const aborted = signal.aborted || stoppedRemoteTurn(session);
    const message = firstLine(error instanceof Error ? error.message : String(error));
    await closeStep(aborted ? "aborted" : "failed").catch(noop);
    await mirror.close(aborted ? "aborted" : "failed").catch(noop);
    return await finish(aborted ? await cancellation() : { outcome: "failed", error: message }).catch(() => Object.freeze({ agentRunId, turnId, reason: aborted ? "aborted" as const : "failed" as const, steps, finalText, ...(aborted ? {} : { error: message }) }));
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubscribe?.();
    unsubscribeStatus();
    if (subscriptionId !== undefined && remoteId !== "") void port.call(hostId, "sessions.unobserve", { subscriptionId }).catch(noop);
  }
}

/**
 * 这个成员现在不再用服务器的循环（改成了手）：上一轮被打断的记录用一对空的「一轮开始/结束」收掉，
 * 不然叫醒的判断会一直认为它还能接着观察。
 */
export async function abandonInterruptedRemoteTurn(session: RemoteSession, agentRunId: string, mode: RuntimeAgentMode = "agent"): Promise<void> {
  if (interruptedRemoteTurnOf(session) === undefined) return;
  const turnId = randomUUID();
  await session.append(coreEvent("turn/start", { turnId, agentRunId, mode, modeRevision: revisionOf(session.journal.latestEvents(["agent/mode-set"])) }));
  await session.append(coreEvent("turn/end", { turnId, reason: "completed" }));
}

function revisionOf(events: readonly { readonly type: string; readonly data: unknown }[]): number {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const data = event.data as { revision?: unknown } | null;
    if (event.type === "agent/mode-set" && data !== null && typeof data === "object" && typeof data.revision === "number") return data.revision;
  }
  return 0;
}
