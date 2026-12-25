import { fixtureCommand } from "../../../engine-driver/src/test/fixtures/cli.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectEngine, startEngine, type EngineId, type EngineStartOptions } from "@actspace/engine-driver";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import { OUTPUT_LIMIT, TRUNCATED_NOTE, engineSessionOf, runEngineTurn, type EngineLiveEvent, type EnginePermissionMode, type EngineSession, type EngineTurnInput } from "../index.js";

const dirs: string[] = [];
let root = "";
let store: SessionStore;
let storage: JsonlSessionStorage;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ee-d-"));
  dirs.push(root);
  const registry = createCoreCodecRegistry();
  storage = new JsonlSessionStorage({ dataRoot: root, runtimeId: "ee-d", registry });
  store = new SessionStore({ registry }, storage);
});
afterEach(async () => {
  delete process.env.EE_FIXTURE_SCENARIO;
  delete process.env.EE_FIXTURE_TRACE;
  await storage.close();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function newSession(): Promise<EngineSession> {
  const sessionId = `ses-${++counter}`;
  return store.create({
    sessionId,
    createdAt: new Date().toISOString(),
    cwd: root,
    lineage: null,
    createdWith: {
      profileId: "test", presetId: "actspace.main", agentFormId: "actspace.main", agentFormVersion: 1, agentCompositionDigest: "x", agentMembers: [],
      initialAgentMode: "agent", runtimeContractVersion: "actspace.runtime.v2", manifestDigest: "x", plugins: [], codecSetDigest: registry().digest,
    },
  } as never);
}
function registry() { return store.options.registry; }

type Setup = {
  engine?: EngineId;
  scenario?: string;
  permission?: EnginePermissionMode;
  /** 会话里可中途切换的权限模式。 */
  modes?: ReturnType<typeof modeSwitch>;
  memberApproval?: boolean;
  signal?: AbortSignal;
  broker?: (request: ApprovalRequest, signal: AbortSignal) => ApprovalDecision | Promise<ApprovalDecision>;
  autoReview?: (callId: string) => { approved: boolean; reason?: string };
  supplements?: EngineTurnInput["supplements"];
  entrance?: EngineTurnInput["entrance"];
  commands?: boolean;
  onLive?: (event: EngineLiveEvent) => void;
  session?: EngineSession;
  runId?: string;
};
function modeSwitch(initial: EnginePermissionMode) {
  let mode = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => mode,
    set: (next: EnginePermissionMode) => { mode = next; for (const listener of listeners) listener(); },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    listening: () => listeners.size,
  };
}
/** 运行器回给假引擎的审批回答（Claude 是 control_response，Codex 是带请求 id 的结果）。 */
async function answers(trace: string): Promise<string[]> {
  return (await readFile(trace, "utf8")).split("\n").filter((line) => /control_response|"decision"/.test(line));
}
/** 一直不决定，直到运行器撤销请求。 */
const waitForCancel = (request: ApprovalRequest, signal: AbortSignal) => new Promise<ApprovalDecision>((resolve) => {
  signal.addEventListener("abort", () => resolve({ requestId: request.requestId, kind: "deny", code: "aborted", decidedAt: new Date().toISOString() }), { once: true });
});
const once = (request: ApprovalRequest): ApprovalDecision => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() });
async function run(setup: Setup = {}) {
  const session = setup.session ?? await newSession();
  process.env.EE_FIXTURE_SCENARIO = setup.scenario ?? "basic";
  const trace = join(root, `trace-${counter}.jsonl`);
  process.env.EE_FIXTURE_TRACE = trace;
  const engine = setup.engine ?? "claude-code";
  const starts: EngineStartOptions[] = [];
  const live: EngineLiveEvent[] = [];
  const brokered: ApprovalRequest[] = [];
  const result = await runEngineTurn({
    session, engine, agentRunId: setup.runId ?? "run-1", messageId: `msg-${setup.runId ?? "1"}`, content: "hello", wake: false,
    signal: setup.signal ?? new AbortController().signal, cwd: root, agentId: "agt_test",
    permissionMode: () => setup.modes?.read() ?? setup.permission ?? "default",
    ...(setup.modes ? { subscribePermissionMode: setup.modes.subscribe } : {}),
    ...(setup.memberApproval ? { memberApproval: true } : {}),
    live: (event) => { live.push(event); setup.onLive?.(event); },
    ...(setup.supplements ? { supplements: setup.supplements } : {}),
    ...(setup.entrance ? { entrance: setup.entrance } : {}),
    ...(setup.commands ? { prompt: async () => ({ commands: true, system: "SYS" }) } : {}),
    approval: {
      broker: async (request, signal) => {
        brokered.push(request);
        if (!setup.broker) throw new Error("no broker");
        return setup.broker(request, signal);
      },
      ...(setup.autoReview ? { autoReview: async (input) => setup.autoReview!(input.callId) } : {}),
    },
    driver: {
      detect: detectEngine,
      start: (id, options) => { starts.push(options); return startEngine(id, options); },
      command: fixtureCommand(engine === "codex" ? "codex" : "claude"),
    },
  });
  await session.flush();
  const inspected = await store.inspect(session.header.sessionId);
  return { session, result, starts, live, brokered, events: inspected.events, inspected, trace };
}
const types = (events: readonly { type: string }[]) => events.map((event) => event.type);
const data = <T = Record<string, unknown>>(events: readonly { type: string; data: unknown }[], type: string) => events.filter((event) => event.type === type).map((event) => event.data as T);

describe("engine runner", () => {
  it("writes a whole turn in validator order and returns the final text", async () => {
    const { result, events, inspected, live } = await run();
    expect(result.reason).toBe("completed");
    expect(result.finalText).toBe("OK");
    expect(result.steps).toBe(2);
    expect(inspected.validation).not.toBeNull();
    expect(inspected.accessState).not.toBe("corrupt");
    const order = types(events);
    expect(order[0]).toBe("turn/start");
    expect(order.at(-1)).toBe("turn/end");
    expect(order).not.toContain("request/system-prompt");
    expect(order).not.toContain("request/tools");
    expect(order.filter((type) => type === "step/start")).toHaveLength(2);
    const call = data<{ name: string; args: unknown }>(events, "tool/call")[0]!;
    expect(call.name).toBe("Bash");
    const res = data<{ summary: string; status: string; modelOutput: string }>(events, "tool/result")[0]!;
    expect(res.status).toBe("completed");
    expect(res.summary).toContain("echo OK");
    const assistant = data<{ messageId: string }>(events, "assistant/message");
    const deltas = live.filter((event) => event.kind === "assistant-delta");
    expect(deltas.length).toBeGreaterThan(0);
    expect(assistant.map((item) => item.messageId)).toContain(deltas.at(-1)!.messageId);
    expect(data<{ reason: string }>(events, "turn/end")[0]!.reason).toBe("completed");
  });

  it("records the engine session in the Journal so the next turn resumes it", async () => {
    const first = await run();
    expect(first.starts[0]!.resumeId).toBeUndefined();
    const ref = engineSessionOf(first.session);
    expect(ref?.engine).toBe("claude-code");
    expect(ref?.externalId).toBeTruthy();
    const second = await run({ session: first.session, runId: "2" });
    expect(second.starts[0]!.resumeId).toBe(ref!.externalId);
    expect(second.result.error).toBeUndefined();
    expect(second.result.reason).toBe("completed");
  });

  it.each(["claude-code", "codex"] as const)("keeps tool calls unique when %s restarts its numbering every turn", async (engine) => {
    const first = await run({ engine });
    const second = await run({ engine, session: first.session, runId: "2" });
    const third = await run({ engine, session: first.session, runId: "3" });
    expect(third.result.error).toBeUndefined();
    expect(third.result.reason).toBe("completed");
    const calls = data<{ callId: string }>(third.events, "tool/call").map(call => call.callId);
    const original = data<{ callId: string }>(first.events, "tool/call")[0]!.callId;
    expect(calls).toEqual([original, `${second.result.turnId.slice(0, 8)}-${original}`, `${third.result.turnId.slice(0, 8)}-${original}`]);
    expect(data<{ callId: string }>(third.events, "tool/result").map(result => result.callId)).toEqual(calls);
    expect(third.inspected.accessState).toBe("read-write");
  });

  it("runs a Codex turn through the same path", async () => {
    const { result, events, inspected } = await run({ engine: "codex" });
    expect(result.reason).toBe("completed");
    expect(inspected.accessState).not.toBe("corrupt");
    expect(types(events)[0]).toBe("turn/start");
    expect(types(events).at(-1)).toBe("turn/end");
    expect(types(events)).toContain("tool/result");
  });

  it("keeps the first 2000 characters of a long output with the record path and call id in text and detail", async () => {
    const { events } = await run({ scenario: "long-output" });
    const res = data<{ modelOutput: { type: string; text: string }[]; detail: unknown[] }>(events, "tool/result")[0]!;
    const text = res.modelOutput.map((block) => block.text).join("\n");
    expect(text).toContain(TRUNCATED_NOTE);
    expect(text).toContain("call-1");
    expect(text).toContain(".jsonl");
    expect(text.startsWith("X".repeat(OUTPUT_LIMIT))).toBe(true);
    expect(text).not.toContain("X".repeat(OUTPUT_LIMIT + 1));
    expect(JSON.stringify(res.detail)).toContain("call-1");
    expect(JSON.stringify(res.detail)).toContain(".jsonl");
  });

  it("fails the turn with the first line of the CLI error and writes no steps", async () => {
    const { result, events } = await run({ scenario: "startup-error" });
    expect(result.reason).toBe("failed");
    expect(result.error).toContain("fixture startup failed");
    expect(types(events)).toEqual(["turn/start", "user/message", "turn/end"]);
  });

  it("keeps an insert made while a tool runs inside the same turn and steers it after that tool finished", async () => {
    // 验收 E6：运行中被「引导」的消息要在这一轮两步之间消费，不能变成下一轮（只有一个 turn/start）。
    let ready = false, claimed = false;
    const { result, trace, live, events } = await run({
      onLive: (event) => { if (event.kind === "tool-started") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-3", content: "DATE TOO" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(types(events).filter((type) => type === "turn/start")).toHaveLength(1);
    expect(await readFile(trace, "utf8")).toContain("DATE TOO");
    const kinds = live.map((event) => event.kind === "inbox-claimed" ? `inbox:${event.messageId}:${event.source}` : event.kind);
    expect(kinds.indexOf("tool-finished")).toBeGreaterThan(-1);
    expect(kinds.indexOf("inbox:ins-3:steer")).toBeGreaterThan(kinds.indexOf("tool-finished"));
  });

  it("keeps the turn open for a Claude steer the CLI answers after its first result and records that answer (E6 recheck)", async () => {
    let ready = false, claimed = false;
    const { result, events } = await run({
      scenario: "late-steer",
      onLive: (event) => { if (event.kind === "tool-started") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-4", content: "DATE TOO" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(result.finalText).toContain("QUEUED DATE TOO");
    expect(types(events).filter((type) => type === "turn/start")).toHaveLength(1);
    const texts = data<{ content: { type: string; text?: string }[] }>(events, "assistant/message").flatMap((message) => message.content).filter((block) => block.type === "text").map((block) => block.text);
    expect(texts.join("\n")).toContain("QUEUED DATE TOO");
  });

  it("tells the live channel every tool ended and the run finished, like AgentLoop (acceptance BUG-2)", async () => {
    const { result, events, live } = await run();
    expect(result.reason).toBe("completed");
    const finished = live.filter((event) => event.kind === "tool-finished");
    expect(finished).toHaveLength(1);
    const call = data<{ callId: string }>(events, "tool/call")[0]!;
    expect(finished[0]).toMatchObject({ callId: call.callId, name: "Bash", result: { status: "completed", summary: expect.stringContaining("echo OK") } });
    const resultSeq = events.find((event) => event.type === "tool/result")!.seq;
    expect(finished[0]!.resultEventId).toBe(`v2-${resultSeq}`);
    const last = live.at(-1)!;
    expect(last).toMatchObject({ kind: "run-state", message: "completed", agentRunId: "run-1" });
    expect(live.filter((event) => event.kind === "run-state" && ["completed", "aborted", "failed"].includes(event.message ?? ""))).toHaveLength(1);
  });

  it("ends a stopped run with an aborted run-state and an aborted tool-finished for the running tool", async () => {
    const controller = new AbortController();
    const { result, live } = await run({
      scenario: "approval", signal: controller.signal,
      broker: (_request, signal) => new Promise<ApprovalDecision>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        controller.abort("user-stop");
      }),
    });
    expect(result.reason).toBe("aborted");
    const finished = live.filter((event) => event.kind === "tool-finished");
    expect(finished).toHaveLength(1);
    expect(finished[0]!.result?.status).toBe("aborted");
    expect(live.at(-1)).toMatchObject({ kind: "run-state", message: "aborted" });
  });

  it("ends a stop during streaming text with an aborted run-state", async () => {
    const controller = new AbortController();
    const { live } = await run({
      scenario: "hold", signal: controller.signal,
      onLive: (event) => { if (event.kind === "assistant-delta") controller.abort("user-stop"); },
    });
    expect(live.at(-1)).toMatchObject({ kind: "run-state", message: "aborted" });
  });

  it("ends a failed run with a failed run-state carrying the CLI error", async () => {
    const { result, live } = await run({ scenario: "api-error" });
    expect(result.reason).toBe("failed");
    expect(live.at(-1)).toMatchObject({ kind: "run-state", message: "failed", failure: { message: "fixture API failure", retryable: false } });
  });

  it("sends a mid-run insert with steer after the step that was running", async () => {
    let ready = false, claimed = false;
    const { result, trace, live } = await run({
      onLive: (event) => { if (event.kind === "tool-started") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-1", content: "ALSO DO THIS" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(await readFile(trace, "utf8")).toContain("ALSO DO THIS");
    expect(live.some((event) => event.kind === "inbox-claimed" && event.messageId === "ins-1")).toBe(true);
  });

  it("checks the inbox once more when the engine says it is done and keeps going in the same turn", async () => {
    let ready = false, claimed = false;
    const { result, trace, events } = await run({
      onLive: (event) => { if (event.kind === "assistant-delta" && event.message === "OK") ready = true; },
      supplements: { has: () => ready && !claimed, claim: async () => { claimed = true; return [{ id: "ins-2", content: "AGAIN PLEASE" }]; } },
    });
    expect(result.reason).toBe("completed");
    expect(await readFile(trace, "utf8")).toContain("AGAIN PLEASE");
    expect(types(events).filter((type) => type === "turn/start")).toHaveLength(1);
    expect(types(events).filter((type) => type === "step/start").length).toBeGreaterThan(2);
  });

  it("answers an approval in default mode with once and writes asked and decided", async () => {
    const { result, events, brokered } = await run({
      scenario: "approval",
      broker: (request) => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }),
    });
    expect(brokered).toHaveLength(1);
    expect(result.reason).toBe("completed");
    expect(types(events)).toContain("permission/asked");
    expect(types(events)).toContain("permission/decided");
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
    const order = types(events);
    expect(order.indexOf("tool/call")).toBeLessThan(order.indexOf("permission/asked"));
  });

  it("fails the tool when the user denies", async () => {
    const { events } = await run({
      scenario: "approval",
      broker: (request) => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() }),
    });
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).not.toBe("completed");
  });

  it("auto-review tries first: approved means no prompt, not approved falls to the user", async () => {
    const approved = await run({ scenario: "approval", permission: "auto-review", autoReview: () => ({ approved: true, reason: "safe" }) });
    expect(approved.brokered).toHaveLength(0);
    expect(data<{ status: string }>(approved.events, "tool/result")[0]!.status).toBe("completed");
    const refused = await run({
      scenario: "approval", permission: "auto-review", autoReview: () => ({ approved: false }),
      broker: (request) => ({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }),
    });
    expect(refused.brokered).toHaveLength(1);
  });

  it("full-access starts the engine without prompts and never asks the user", async () => {
    const { starts, brokered, events } = await run({ scenario: "approval", permission: "full-access" });
    expect(starts[0]!.permission).toBe("full-access");
    expect(brokered).toHaveLength(0);
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
  });

  describe.each(["claude-code", "codex"] as const)("permission mode switched during a %s turn", (engine) => {
    const switchOnTool = (modes: ReturnType<typeof modeSwitch>, next: EnginePermissionMode) => (event: EngineLiveEvent) => { if (event.kind === "tool-started") modes.set(next); };

    it("allows a later request without a prompt after a switch to full access", async () => {
      const modes = modeSwitch("default");
      const { starts, brokered, events, trace, result } = await run({ engine, scenario: "approval", modes, onLive: switchOnTool(modes, "full-access"), broker: once });
      expect(starts[0]!.permission).toBe("ask");
      expect(brokered).toHaveLength(0);
      expect(types(events)).not.toContain("permission/asked");
      expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
      expect(await answers(trace)).toHaveLength(1);
      expect(result.reason).toBe("completed");
    });

    it("asks by the new mode after it got stricter", async () => {
      const modes = modeSwitch("auto-review");
      let reviews = 0;
      const { brokered } = await run({
        engine, scenario: "approval", modes, onLive: switchOnTool(modes, "default"), broker: once,
        autoReview: () => { reviews++; return { approved: true }; },
      });
      expect(reviews).toBe(0);
      expect(brokered).toHaveLength(1);
    });

    it("releases a waiting request on a switch to full access, settles its record and answers once", async () => {
      const modes = modeSwitch("default");
      const { events, brokered, trace, result, inspected } = await run({
        engine, scenario: "approval", modes,
        broker: (request, signal) => { const waiting = waitForCancel(request, signal); modes.set("full-access"); return waiting; },
      });
      expect(brokered).toHaveLength(1);
      expect(data(events, "permission/decided")).toEqual([expect.objectContaining({ requestId: brokered[0]!.requestId, kind: "deny", code: "aborted", reason: "permission-mode-changed" })]);
      expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
      expect(await answers(trace)).toHaveLength(1);
      expect(modes.listening()).toBe(0);
      expect(result.reason).toBe("completed");
      expect(inspected.accessState).toBe("read-write");
    });

    it("keeps the user's refusal when it arrives together with the switch", async () => {
      const modes = modeSwitch("default");
      const { events, trace } = await run({
        engine, scenario: "approval", modes,
        broker: (request) => new Promise<ApprovalDecision>((resolve) => setImmediate(() => {
          resolve({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() });
          modes.set("full-access");
        })),
      });
      expect(data(events, "permission/decided")).toEqual([expect.objectContaining({ kind: "deny", code: "user-denied" })]);
      expect(data<{ status: string }>(events, "tool/result")[0]!.status).not.toBe("completed");
      expect(await answers(trace)).toHaveLength(1);
    });
  });

  it("asks again under auto-review when the mode switches to it while a request waits", async () => {
    const modes = modeSwitch("default");
    let reviews = 0;
    const { events, brokered } = await run({
      scenario: "approval", modes, autoReview: () => { reviews++; return { approved: true }; },
      broker: (request, signal) => { const waiting = waitForCancel(request, signal); modes.set("auto-review"); return waiting; },
    });
    expect(reviews).toBe(1);
    expect(brokered).toHaveLength(1);
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
  });

  it("drops a running auto review when the mode switches to full access", async () => {
    const modes = modeSwitch("auto-review");
    const { brokered, events, trace } = await run({
      scenario: "approval", modes, broker: once,
      autoReview: () => { modes.set("full-access"); return new Promise<{ approved: boolean }>(() => {}) as never; },
    });
    expect(brokered).toHaveLength(0);
    expect(types(events)).not.toContain("permission/asked");
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).toBe("completed");
    expect(await answers(trace)).toHaveLength(1);
  });

  it("leaves a waiting member approval to the user when the mode switches, like ActSpace tools", async () => {
    const modes = modeSwitch("default");
    let cancelled = false;
    const { events } = await run({
      scenario: "approval", modes, memberApproval: true,
      broker: (request, signal) => new Promise<ApprovalDecision>((resolve) => {
        modes.set("full-access");
        setImmediate(() => { cancelled = signal.aborted; resolve(once(request)); });
      }),
    });
    expect(cancelled).toBe(false);
    expect(data(events, "permission/decided")).toEqual([expect.objectContaining({ kind: "once" })]);
  });

  it("does not allow a waiting request when the turn is stopped together with the switch", async () => {
    const modes = modeSwitch("default");
    const controller = new AbortController();
    const { events, result } = await run({
      scenario: "approval", modes, signal: controller.signal,
      broker: (request, signal) => { const waiting = waitForCancel(request, signal); modes.set("full-access"); controller.abort("user-stop"); return waiting; },
    });
    expect(result.reason).toBe("aborted");
    expect(data(events, "permission/decided")).toEqual([expect.objectContaining({ kind: "deny", code: "aborted" })]);
    expect(data<{ status: string }>(events, "tool/result")[0]!.status).not.toBe("completed");
  });

  it("interrupts on stop and ends the turn as aborted with every step closed", async () => {
    const controller = new AbortController();
    const { result, events, inspected } = await run({
      scenario: "hold", signal: controller.signal,
      onLive: (event) => { if (event.kind === "assistant-delta") controller.abort("user-stop"); },
    });
    expect(result.reason).toBe("aborted");
    expect(data<{ reason: string }>(events, "turn/end")[0]!.reason).toBe("aborted");
    expect(types(events).filter((type) => type === "step/start")).toHaveLength(types(events).filter((type) => type === "step/end").length);
    expect(inspected.accessState).not.toBe("corrupt");
  });

  it("closes the process 2 seconds after the interrupt when the engine ignores it", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const { result } = await run({
      scenario: "stubborn", signal: controller.signal,
      onLive: (event) => { if (event.kind === "assistant-delta") controller.abort("user-stop"); },
    });
    expect(result.reason).toBe("aborted");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  }, 20_000);

  it("issues a token per turn with the command environment and revokes it at the end", async () => {
    let revoked = 0;
    const { starts } = await run({
      commands: true,
      entrance: { address: "/tmp/e.sock", cliBinDir: "/tmp/bin", issueToken: () => ({ token: "tok", revoke: () => { revoked++; } }) },
    });
    const env = starts[0]!.env!;
    expect(env.ACTSPACE_ENTRANCE).toBe("/tmp/e.sock");
    expect(env.ACTSPACE_TOKEN).toBe("tok");
    expect(env.ACTSPACE_NODE).toBe(process.execPath);
    expect(env.PATH!.startsWith("/tmp/bin")).toBe(true);
    expect(starts[0]!.appendSystemPrompt).toBe("SYS");
    expect(revoked).toBe(1);
  });
});
