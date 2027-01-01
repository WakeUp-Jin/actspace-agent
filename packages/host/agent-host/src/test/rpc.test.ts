import { fixtureRpc } from "./rpc-fixture.js";
import { expect, it, vi } from "vitest";
import { HostRequestError, SESSION_PANELS } from "@actspace/shared/host-protocol";
import { HostMethodRegistry } from "../rpc.js";
import { HostObservations } from "../observation.js";
import type { HostRpcOptions } from "../rpc.js";
import type { HostRequestContext } from "../server.js";
const WITH_MODEL = { workspaces: [{ id: "main", path: "/workspace" }], providers: [{ id: "p", models: ["m"] }], defaultModel: "p/m" };
const NO_MODEL = { workspaces: [{ id: "main", path: "/workspace" }], providers: [] };
const context: HostRequestContext = { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} };
it("keeps Harness runs out of user lists and prevents client writes and branches from internal run directories", async () => {
  const run = { sessionId: "run", harnessEngineer: { runId: "h1" } };
  const ordinary = { sessionId: "ordinary" };
  const taskCommand = vi.fn(async () => ({ snapshot: { tasks: [] } }));
  const mutate = vi.fn();
  const rpc = fixtureRpc({
    state: () => "ready", config: WITH_MODEL,
    application: {
      listSessions: async () => [run, ordinary],
      sessionSummary: async (id: string) => id === run.sessionId ? run : ordinary,
      taskCommand, submitTask: mutate, forkMainSession: mutate, openSideChat: mutate, archiveSessions: mutate, setAgentMode: mutate,
    },
  } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.list", {}, context)).resolves.toEqual([ordinary]);
  const sessionId = run.sessionId;
  await rpc.dispatch("tasks.command", { sessionId, op: "snapshot" }, context);
  await rpc.dispatch("tasks.command", { sessionId, op: "stop", runId: "active" }, context);
  for (const [method, params] of [
    ["tasks.submit", { sessionId, submissionId: "one", content: "continue" }],
    ["tasks.command", { sessionId, op: "resume", revision: 2 }],
    ["sessions.update", { sessionId, patch: { mode: "plan", expectedRevision: 0 } }],
    ["sessions.fork", { sessionId, boundarySeq: 1, newSessionId: "child" }],
    ["sessions.openSideChat", { parentSessionId: sessionId }],
    ["sessions.archiveMany", { sessionIds: [ordinary.sessionId, sessionId] }],
  ] as const) {
    await expect(rpc.dispatch(method, params, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  }
  expect(mutate).not.toHaveBeenCalled();
  expect(taskCommand).toHaveBeenCalledTimes(2);
});
it("also prevents task submission from a legacy fork in the Host's Harness run directory", async () => {
  const submitTask = vi.fn();
  const rpc = fixtureRpc({
    state: () => "ready", config: { ...WITH_MODEL, dataRoot: "D:/QA/Home" },
    application: {
      sessionSummary: async () => ({ workspaceRoot: "d:\\qa\\home\\harness\\evolution\\runs\\one", lineage: { origin: "fork" } }),
      taskCommand: async () => ({ snapshot: { tasks: [] } }), submitTask,
    },
  } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("tasks.submit", { sessionId: "old", submissionId: "one", content: "continue" }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(submitTask).not.toHaveBeenCalled();
});
// 写请求随后会把会话打开（整份日志读一遍）；放不放行看的几件事摘要里都有，不为它们先读一遍（perf-backlog S11）。
it("admits a write on the Session's summary and does not read the whole Session for it", async () => {
  const inspectSession = vi.fn(async () => ({}));
  const sessionSummary = vi.fn(async (id: string) => id === "bound" ? { space: { binding: { ownerHostId: "mac" } } } : {});
  const updateSessionMetadata = vi.fn(async () => ({ sessionId: "free", historyGeneration: 0 }));
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: { inspectSession, sessionSummary, updateSessionMetadata } } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.update", { sessionId: "free", patch: { pinned: true } }, context)).resolves.toMatchObject({ sessionId: "free" });
  await expect(rpc.dispatch("sessions.update", { sessionId: "bound", patch: { pinned: true } }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await expect(rpc.dispatch("sessions.archiveMany", { sessionIds: ["free", "bound"] }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(sessionSummary.mock.calls).toEqual([["free"], ["bound"], ["free"], ["bound"]]);
  expect(inspectSession).not.toHaveBeenCalled();
  expect(updateSessionMetadata.mock.calls).toEqual([["free", { pinned: true }]]);
});
// 任务快照会把会话打开，日志在这时读进内存；这一屏排在它后面就从内存里出，排在前面日志要为它单独读一遍（perf-backlog S11）。
it("takes the task snapshot before the observed page, so the page is read from the Session the snapshot opened", async () => {
  const order: string[] = [];
  const rpc = fixtureRpc({
    state: () => "ready", config: WITH_MODEL, observations: new HostObservations("epoch", "host"),
    approvals: { list: () => ["approval"] }, output: { describe: () => ({ runId: "run", revision: 0 }) },
    application: {
      taskCommand: async (input: object) => { order.push("tasks"); return { snapshot: { tasks: [input] } }; },
      readSessionObservation: async (input: object) => { order.push("page"); return { snapshot: { historyGeneration: 0 }, input }; },
    },
  } as unknown as HostRpcOptions);
  const { snapshot } = await rpc.dispatch("sessions.observe", { sessionId: "s" }, context) as { readonly snapshot: unknown };
  expect(order).toEqual(["tasks", "page"]);
  expect(snapshot).toEqual({
    observation: { snapshot: { historyGeneration: 0 }, input: { sessionId: "s", maxWindowEvents: 100, maxWindowBytes: 262144 } },
    tasks: { tasks: [{ sessionId: "s", op: "snapshot" }] }, approvals: ["approval"], output: { runId: "run", revision: 0 }, canPauseOutput: true,
  });
  rpc.dispose();
});
it("keeps ordinary attachments as artifact references instead of exposing Host paths in user text", async () => {
  const submitTask = vi.fn();
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: { submitTask, taskCommand: async () => ({ snapshot: { tasks: [] } }), inspectSession: async () => ({}) }, uploads: { pin: async () => [{ id: "file", name: "notes.txt", size: 15 }], resolve: async () => ({ mediaType: "text/plain", path: "/private/host/uploads/file" }), confirm: async () => {} } } as unknown as HostRpcOptions);
  const progress = vi.spyOn(rpc.registry,"publish");
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "id", content: "read it", uploadIds: ["file"] }, context);
  expect(progress.mock.calls).toEqual(["submitting","finished"].map(state=>[{kind:"hostUploadProgress",payload:{sessionId:"s",submissionId:"id",bytes:15,total:15,state}},"c"]));
  expect(submitTask.mock.calls[0]?.[2].prepared).toEqual([{ type: "text", text: "read it" }, { type: "artifact", artifact: { artifactId: "file", mediaType: "text/plain" }, label: "notes.txt" }]);
});
it("rejects unadvertised model selection, arbitrary paths and new work during maintenance", async () => {
  const submitTask = vi.fn(), taskCommand = vi.fn(); let state: "ready" | "draining" = "ready";
  const options = { application: { submitTask, taskCommand }, config: { workspaces: [{ id: "main", path: "/workspace" }], providers: [{ id: "p", models: ["m"] }] }, state: () => state } as unknown as HostRpcOptions;
  const rpc = fixtureRpc(options);
  await expect(rpc.dispatch("tasks.command", { sessionId: "s", op: "configure", configuration: { model: "other/model" } }, context)).rejects.toThrow("not published");
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", workspaceRoot: "/private" }, context)).rejects.toThrow("Unexpected");
  expect(taskCommand).not.toHaveBeenCalled(); state = "draining";
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "one", content: "hello" }, context)).rejects.toMatchObject({ kind: "MAINTENANCE" });
  expect(submitTask).not.toHaveBeenCalled();
  await expect(rpc.dispatch("tasks.command", { sessionId: "s", op: "stop", runId: "r" }, context)).rejects.toMatchObject({ kind:"MAINTENANCE" });
  state = "ready"; await rpc.dispatch("tasks.command", { sessionId: "s", op: "stop", runId: "r" }, context);
  expect(taskCommand).toHaveBeenCalledWith({ sessionId: "s", op: "stop", runId: "r" });
});
it("validates response ownership before accepting a reference and reuses accepted content without revalidation", async () => {
  const annotation = { annotationId: "a", assistantMessageId: "v2-2", selectedText: "reply", startOffset: 0, endOffset: 5, prefixContext: "", suffixContext: "" };
  let tasks: unknown[] = [], valid = false;
  const submitTask = vi.fn(async (_session, submissionId, content) => { tasks = [{ submissionId, content }]; return { accepted: true }; });
  const readSessionProjection = vi.fn(async () => ({ window: { events: valid ? [{ seq: 2, type: "assistant/message", data: { messageId: "a", content: "reply" }, surface: { kind: "append" } }] : [] } }));
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: { submitTask, taskCommand: async () => ({ snapshot: { tasks } }), inspectSession: async () => ({ throughJournalSeq: 2 }), readSessionProjection } } as unknown as HostRpcOptions);
  const input = { sessionId: "s", submissionId: "id", content: "", responseAnnotations: [annotation] };
  await expect(rpc.dispatch("tasks.submit", input, context)).rejects.toThrow("annotation_source_missing");
  expect(submitTask).not.toHaveBeenCalled(); valid = true;
  await rpc.dispatch("tasks.submit", input, context); const accepted = submitTask.mock.calls[0][2];
  valid = false; await rpc.dispatch("tasks.submit", input, context);
  expect(submitTask.mock.calls[1][2]).toEqual(accepted);
  await expect(rpc.dispatch("tasks.submit", { ...input, content: "changed" }, context)).rejects.toThrow("different content");
});
it("paginates each workspace and pin group without duplicating the next page", async () => {
  const items = Array.from({ length: 15 }, (_, index) => ({ sessionId: `s${String(index).padStart(2, "0")}`, updatedAt: "2026-10-04", metadata: { title: `Session ${index}`, archived: false, pinned: false }, workspaceRoot: "/workspace", lineage: null, agentMode: "agent", agentForm: "agent" }));
  const rpc = fixtureRpc({ state: () => "ready", application: { listSessions: async () => items } } as unknown as HostRpcOptions);
  const first = await rpc.dispatch("sessions.browse", {}, context) as import("@actspace/shared").SessionListPage;
  expect(first.items).toHaveLength(10); expect(first.groups[0]?.hasMore).toBe(true);
  const second = await rpc.dispatch("sessions.browse", { workspaceRoot: "/workspace", pinned: false, after: first.items.at(-1)!.id }, context) as import("@actspace/shared").SessionListPage;
  expect(second.items).toHaveLength(5); expect(second.groups[0]?.hasMore).toBe(false);
  expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(15);
});

it("revokes a session-owned grant through the typed Host API when ready", async () => {
  const revokeSessionGrant = vi.fn(async () => {});
  const publish = vi.fn();
  const rpc = fixtureRpc({ state: () => "ready", application: { revokeSessionGrant }, observations: { publish } } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.revokeGrant", { sessionId: "s1", grantId: "g1" }, context)).resolves.toEqual({ ok: true });
  expect(revokeSessionGrant).toHaveBeenCalledWith("s1", "g1");
  await expect(rpc.dispatch("sessions.revokeGrant", { sessionId: "s1", grantId: "g1", selector: {} }, context)).rejects.toThrow("Unexpected");
  expect(revokeSessionGrant).toHaveBeenCalledOnce();
});

it("forks by Journal position or by assistant turn, never both and never neither", async () => {
  const forkMainSession = vi.fn(async () => ({ sessionId: "child", historyGeneration: 0 }));
  const rpc = fixtureRpc({ state: () => "ready", application: { forkMainSession } } as unknown as HostRpcOptions);
  await rpc.dispatch("sessions.fork", { sessionId: "p", boundarySeq: 7, newSessionId: "child" }, context);
  expect(forkMainSession).toHaveBeenLastCalledWith("p", 7, "child");
  await rpc.dispatch("sessions.fork", { sessionId: "p", turnId: "turn-1", newSessionId: "child" }, context);
  expect(forkMainSession).toHaveBeenLastCalledWith("p", { turnId: "turn-1" }, "child");
  await expect(rpc.dispatch("sessions.fork", { sessionId: "p", newSessionId: "child" }, context)).rejects.toThrow("exactly one");
  await expect(rpc.dispatch("sessions.fork", { sessionId: "p", boundarySeq: 7, turnId: "turn-1", newSessionId: "child" }, context)).rejects.toThrow("exactly one");
  expect(forkMainSession).toHaveBeenCalledTimes(2);
});

it("passes a rewind and the client's Run id to the application and maps rewind refusals to Host errors", async () => {
  const submitTask = vi.fn(async () => ({ task: { taskId: "plain" } }));
  let refusal: string | undefined;
  const rewindAndSubmit = vi.fn(async () => { if (refusal) throw Object.assign(new Error(refusal), { code: refusal }); return { task: { taskId: "edited" } }; });
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: { submitTask, rewindAndSubmit, taskCommand: async () => ({ snapshot: { tasks: [], runs: [] } }), inspectSession: async () => ({}) } } as unknown as HostRpcOptions);
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "a", content: "hi", agentRunId: "run-new" }, context);
  expect(submitTask).toHaveBeenCalledWith("s", "a", "hi", "run-new");
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "b", content: "edited", rewind: { runId: "run-2", expectedThroughSeq: 40 }, agentRunId: "run-new" }, context);
  expect(rewindAndSubmit).toHaveBeenCalledWith("s", { runId: "run-2", expectedThroughSeq: 40 }, "b", "edited", "run-new");
  const rewind = { runId: "run-1", expectedThroughSeq: 16, expectedHistoryGeneration: 2 };
  const configured = { ...rewind, configuration: { model: "p/m", thinkingEnabled: true, speed: "default" } };
  const desktop = { ...context, localDesktop: true, deviceId: "local-desktop" };
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "remote", content: "new", rewind: configured }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "fresh", content: "new", rewind: configured }, desktop);
  expect(rewindAndSubmit).toHaveBeenCalledWith("s", configured, "fresh", "new", undefined);
  for (const invalid of [{ model: "missing" }, { speed: "slow" }, { thinkingEnabled: 1 }, { reasoningEffort: "bad" }, { deadline: 5 }, { selectedSkillIds: [] }, { permissionMode: "full-access" }]) {
    await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "invalid", content: "x", rewind: { ...rewind, configuration: { ...configured.configuration, ...invalid } } }, desktop)).rejects.toBeInstanceOf(HostRequestError);
  }
  for (const expectedHistoryGeneration of [-1, 1.2, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "bad", content: "x", rewind: { ...rewind, expectedHistoryGeneration } }, context)).rejects.toBeInstanceOf(HostRequestError);
  }
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "c", content: "x", rewind: { runId: "r", expectedThroughSeq: -2 } }, context)).rejects.toBeInstanceOf(HostRequestError);
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "c", content: "x", rewind: { runId: "r", expectedThroughSeq: 1, extra: true } }, context)).rejects.toBeInstanceOf(HostRequestError);
  for (const [code, kind] of [["SESSION_BUSY", "CONFLICT"], ["REWIND_CONFLICT", "CONFLICT"], ["REWIND_INHERITED", "FORBIDDEN"]] as const) {
    refusal = code;
    await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: `d-${code}`, content: "x", rewind: { runId: "r", expectedThroughSeq: 1 } }, context)).rejects.toMatchObject({ kind, message: code });
  }
  const unrelated = new Error("SESSION_BUSY");
  rewindAndSubmit.mockRejectedValueOnce(unrelated);
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "e", content: "edited", rewind: { runId: "r", expectedThroughSeq: 1 } }, context)).rejects.toBe(unrelated);
});

it("checks history before pinning attachments, but still answers a retry of an accepted edit", async () => {
  const submitTask = vi.fn(async () => ({})), rewindAndSubmit = vi.fn(), pin = vi.fn();
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, uploads: { pin }, application: {
    inspectSession: async () => ({ historyGeneration: 1, throughJournalSeq: 19 }),
    taskCommand: async () => ({ snapshot: { sessionId: "s", revision: 19, tasks: [{ taskId: "t", submissionId: "accepted", content: "revised" }] } }),
    rewindAndSubmit, submitTask,
  } } as unknown as HostRpcOptions);
  const input = { sessionId: "s", content: "revised", rewind: { runId: "r", expectedThroughSeq: 18, expectedHistoryGeneration: 0 } };
  await expect(rpc.dispatch("tasks.submit", { ...input, submissionId: "old", uploadIds: ["a"] }, context)).rejects.toMatchObject({ kind: "CONFLICT", message: "REWIND_CONFLICT" });
  expect(pin).not.toHaveBeenCalled();
  await rpc.dispatch("tasks.submit", { ...input, submissionId: "accepted" }, context);
  expect(submitTask).toHaveBeenCalledWith("s", "accepted", "revised", undefined);
  expect(rewindAndSubmit).not.toHaveBeenCalled();
});

const hand = (overrides: Record<string, unknown> = {}) => ({
  tools: vi.fn(async () => ({ tools: [], digest: "d", sandbox: false, workspaceRoot: "/workspace" })),
  evaluate: vi.fn(async () => ({ decision: "allow" })),
  call: vi.fn(async () => ({ callId: "c", status: "completed" })),
  cancel: vi.fn(async () => ({ cancelled: false })),
  result: vi.fn(async () => ({ found: false })),
  isHandSession: (id: string) => id === "hand:d:desk",
  ...overrides,
});

it("describes a server without a model as a hand, and one with a model as an agent", async () => {
  const bare = fixtureRpc({ state: () => "ready", config: NO_MODEL, hostName: "box", hand: hand() as never, application: {} } as unknown as HostRpcOptions);
  expect(await bare.dispatch("host.describe", {}, context)).toMatchObject({ role: "hand", hostName: "box", models: [], capabilities: { hand: true, panels: true } });
  const full = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: {} } as unknown as HostRpcOptions);
  const described = await full.dispatch("host.describe", {}, context) as { role: string; defaultModel?: string; capabilities: Record<string, unknown> };
  expect(described).toMatchObject({ role: "agent", defaultModel: "p/m" });
  expect(described.capabilities.hand).toBeUndefined();
  const cleared = fixtureRpc({ state: () => "ready", config: { ...WITH_MODEL, defaultModel: undefined }, application: {} } as unknown as HostRpcOptions);
  expect(await cleared.dispatch("host.describe", {}, context)).toMatchObject({ role: "hand", models: [{ id: "p/m" }] });
  await expect(cleared.dispatch("sessions.create", { workspaceId: "main" }, context)).rejects.toThrow(/NO_MODEL_CONFIGURED/);
});

it("creates a session under an Agent from the roster (ownership goes to createMainSession), and refuses an unknown Agent or a Host without a roster", async () => {
  const createMainSession = vi.fn(async (sessionId: string) => ({ sessionId, historyGeneration: 0 })), taskCommand = vi.fn(async () => ({}));
  const refuseNewSession = vi.fn(async (agentId: string) => agentId === "agt_known" ? null : agentId === "agt_local" ? `Agent ${agentId} is a local Agent` : `Agent ${agentId} is not in this Host's roster`);
  const options = { state: () => "ready", config: WITH_MODEL, application: { createMainSession, taskCommand }, observations: { publish() {} } };
  const registry = new HostMethodRegistry();
  registry.add("agents.get", 1, async () => ({ ok: true, value: { id: "agt_known", scope: "global", runnable: true } }));
  const rpc = fixtureRpc({ ...options, registry, agents: { refuseNewSession } } as unknown as HostRpcOptions);
  await rpc.dispatch("sessions.create", { workspaceId: "main", sessionId: "s1", agentId: "agt_known" }, context);
  expect(createMainSession).toHaveBeenCalledWith("s1", "/workspace", "agent", undefined, undefined, { agentId: "agt_known" });
  await rpc.dispatch("sessions.create", { workspaceId: "main", sessionId: "s2" }, context);
  expect(createMainSession).toHaveBeenLastCalledWith("s2", "/workspace", "agent", undefined, undefined, undefined);
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_missing" }, context)).rejects.toMatchObject({ kind: "NOT_FOUND", message: expect.stringContaining("agt_missing") });
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_local" }, context)).rejects.toMatchObject({ kind: "NOT_FOUND", message: expect.stringContaining("local Agent") });
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "" }, context)).rejects.toThrow("Invalid agentId");
  const bare = fixtureRpc(options as unknown as HostRpcOptions);
  await expect(bare.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_known" }, context)).rejects.toMatchObject({ kind: "NOT_FOUND", message: expect.stringContaining("no Agent roster") });
  expect(createMainSession).toHaveBeenCalledTimes(2);
  expect(taskCommand).not.toHaveBeenCalled();
});

it("refuses sessions and tasks on a server without a model with NO_MODEL_CONFIGURED, and keeps hand.tools working", async () => {
  const h = hand();
  const rpc = fixtureRpc({ state: () => "ready", config: NO_MODEL, hand: h as never, application: {} } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main" }, context)).rejects.toMatchObject({ kind: "FORBIDDEN", message: expect.stringContaining("NO_MODEL_CONFIGURED") });
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "i", content: "hi" }, context)).rejects.toMatchObject({ message: expect.stringContaining("NO_MODEL_CONFIGURED") });
  expect(await rpc.dispatch("hand.tools", {}, context)).toMatchObject({ digest: "d" });
});

it("routes hand.* to the hand service with the calling device, validates parameters, and refuses them when the Host has no hand", async () => {
  const h = hand();
  const rpc = fixtureRpc({ state: () => "ready", config: NO_MODEL, hand: h as never, application: {} } as unknown as HostRpcOptions);
  const input = { sessionId: "s", callId: "c1", toolName: "bash", arguments: { command: "ls" }, permissionMode: "full-access" };
  await rpc.dispatch("hand.evaluate", input, context);
  expect(h.evaluate).toHaveBeenCalledWith("d", input);
  const decision = { kind: "manual", digest: "action", askedAt: 1, decidedAt: 2 };
  const params = { ...input, turnId: "t", stepId: "p", evaluationId: "eval", decision, sessionGrant: { suggestionId: "g" } };
  await rpc.dispatch("hand.call", params, context);
  expect(h.call).toHaveBeenCalledWith("d", params);
  for (const bad of [{ ...params, approved: true }, { ...params, evaluationId: "" },
    { ...params, decision: { kind: "unneeded", digest: "action" } },
    { ...params, decision: { ...decision, decidedAt: 10800001 } }])
    await expect(rpc.dispatch("hand.call", bad, context)).rejects.toBeInstanceOf(HostRequestError);
  expect(h.call).toHaveBeenCalledTimes(1);
  const longest = "a".repeat(128);
  for (const [method, request] of [["hand.evaluate", input], ["hand.call", params]] as const) {
    await rpc.dispatch(method, { ...request, toolName: longest }, context);
    for (const toolName of [longest + "a", "invalid/name"]) {
      await expect(rpc.dispatch(method, { ...request, toolName }, context)).rejects.toBeInstanceOf(HostRequestError);
    }
  }
  expect(h.evaluate).toHaveBeenLastCalledWith("d", { ...input, toolName: longest });
  expect(h.call).toHaveBeenLastCalledWith("d", { ...params, toolName: longest });
  await rpc.dispatch("hand.cancel", { sessionId: "s", callId: "c1" }, context);
  expect(h.cancel).toHaveBeenCalledWith("d", { sessionId: "s", callId: "c1" });
  await expect(rpc.dispatch("hand.call", { sessionId: "s", callId: "c1", turnId: "t", stepId: "p", toolName: "bash", arguments: {}, permissionMode: "default", approved: false, sessionGrant: { suggestionId: "g" } }, context)).rejects.toBeInstanceOf(HostRequestError);
  await expect(rpc.dispatch("hand.evaluate", { ...input, permissionMode: "yolo" }, context)).rejects.toBeInstanceOf(HostRequestError);
  const without = fixtureRpc({ state: () => "ready", config: NO_MODEL, application: {} } as unknown as HostRpcOptions);
  await expect(without.dispatch("hand.tools", {}, context)).rejects.toMatchObject({ kind: "MISSING_CAPABILITY" });
});

it("routes bounded output reads with the authenticated device and original session", async () => {
  const range = vi.fn();
  const readOutput = vi.fn(async () => ({ text: "尾", offset: 64000, nextOffset: 64003, eof: true }));
  const rpc = fixtureRpc({ state: () => "ready", config: NO_MODEL, hand: hand({ readOutput }), readHandOutput: range, application: {} } as unknown as HostRpcOptions);
  const params = { sessionId: "s", id: "out_x", offset: 64000, length: 3 };
  await expect(rpc.dispatch("hand.readOutput", params, context)).resolves.toEqual({ text: "尾", offset: 64000, nextOffset: 64003, eof: true });
  expect(readOutput).toHaveBeenCalledWith("d", params, range);
  for (const bad of [{ length: 0 }, { length: 65537 }, { offset: -1 }, { deviceId: "other" }, { sessionId: "" }]) {
    await expect(rpc.dispatch("hand.readOutput", { ...params, ...bad }, context)).rejects.toBeInstanceOf(HostRequestError);
  }
  expect(readOutput).toHaveBeenCalledTimes(1);
});

it("aborts a waiting hand.result when the connection closes and refuses hand.call while the Host drains", async () => {
  let aborted = false;
  const h = hand({ result: vi.fn(async (_device: string, _params: unknown, signal: AbortSignal) => { signal.addEventListener("abort", () => { aborted = true; }); return { found: false }; }) });
  let close = () => {};
  const rpc = fixtureRpc({ state: () => "ready", config: NO_MODEL, hand: h as never, application: {} } as unknown as HostRpcOptions);
  await rpc.dispatch("hand.result", { sessionId: "s", callId: "c" }, { ...context, onClose: callback => { close = callback; } });
  close();
  expect(aborted).toBe(true);
  const draining = fixtureRpc({ state: () => "draining", config: NO_MODEL, hand: h as never, application: {} } as unknown as HostRpcOptions);
  await expect(draining.dispatch("hand.call", { sessionId: "s", callId: "c", turnId: "t", stepId: "p", toolName: "bash", arguments: {}, permissionMode: "default", evaluationId: "eval", decision: { kind: "unneeded", digest: "action" } }, context)).rejects.toMatchObject({ kind: "MAINTENANCE" });
});

it("serves the session panels, rejects unknown panels, and hides hand sessions from lists and panels", async () => {
  expect([...SESSION_PANELS]).toEqual(["subagents", "background-tasks", "context"]);
  const application = {
    inspectSession: vi.fn(async () => ({})), inspectSessionEventsAfter: vi.fn(async () => ({ lastSeq: 0, events: [] })),
    listBackgroundTasks: vi.fn(() => [{ taskId: "t1" }]), readContextProjection: vi.fn(async () => ({ used: 1 })),
    listSessions: vi.fn(async () => [{ sessionId: "desk" }, { sessionId: "hand:d:desk" }]),
  };
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, hand: hand() as never, application } as unknown as HostRpcOptions);
  expect(await rpc.dispatch("sessions.panel", { sessionId: "desk", panel: "background-tasks" }, context)).toEqual({ panel: "background-tasks", sessionId: "desk", tasks: [{ taskId: "t1" }] });
  expect(await rpc.dispatch("sessions.panel", { sessionId: "desk", panel: "context" }, context)).toEqual({ panel: "context", sessionId: "desk", projection: { used: 1 } });
  expect(await rpc.dispatch("sessions.panel", { sessionId: "desk", panel: "subagents" }, context)).toMatchObject({ panel: "subagents", runningCount: 0 });
  await expect(rpc.dispatch("sessions.panel", { sessionId: "desk", panel: "terminal" }, context)).rejects.toBeInstanceOf(HostRequestError);
  await expect(rpc.dispatch("sessions.panel", { sessionId: "hand:d:desk", panel: "context" }, context)).rejects.toMatchObject({ kind: "NOT_FOUND" });
  expect(await rpc.dispatch("sessions.list", {}, context)).toEqual([{ sessionId: "desk" }]);
});

it("reads the sub-agent panel incrementally and starts over after a rewind", async () => {
  let lastSeq = 5;
  const inspectSessionEventsAfter = vi.fn(async (_id: string, after: number) => ({ lastSeq, events: after >= lastSeq ? [] : [{ seq: 1, type: "turn/start", data: {} }] }));
  const rpc = fixtureRpc({ state: () => "ready", config: WITH_MODEL, application: { inspectSession: async () => ({}), inspectSessionEventsAfter } } as unknown as HostRpcOptions);
  const read = () => rpc.dispatch("sessions.panel", { sessionId: "s", panel: "subagents" }, context);
  expect(await read()).toMatchObject({ runningCount: 0, tree: { order: [] } });
  await read();
  expect(inspectSessionEventsAfter.mock.calls.map(call => call[1])).toEqual([0, 5]);
  lastSeq = 3;
  await read();
  expect(inspectSessionEventsAfter.mock.calls.map(call => call[1])).toEqual([0, 5, 5, 0]);
});

it("registers once, withdraws capability on unload and rejects stale calls", async () => {
  const registry = new HostMethodRegistry();
  const run = vi.fn(async () => []);
  const remove = registry.add("skills.list",1,run);
  expect(() => registry.add("skills.list",1,run)).toThrow(/Duplicate/);
  const rpc = fixtureRpc({registry, state:() => "ready"} as HostRpcOptions);
  expect(rpc.capabilities()["skills.list"]).toBe(1);
  await rpc.dispatch("skills.list", {}, context);
  remove();
  await expect(rpc.dispatch("skills.list", {}, context)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  expect(run).toHaveBeenCalledOnce();
  rpc.dispose();
  expect(registry.capabilities()).toEqual({});
});
it("holds the correct session lease through an asynchronous failure and denies absent capabilities", async () => {
  const release = vi.fn(), taskCommand = vi.fn(async () => { await Promise.resolve(); expect(release).not.toHaveBeenCalled(); throw Error("failed"); });
  const rpc = fixtureRpc({config:WITH_MODEL,state:() => "ready",application:{taskCommand},acquireSession:async (id:string) => id==="s" ? {release, getService: () => ({})} : undefined} as unknown as HostRpcOptions);
  for(const sessionId of ["absent","s"]) {
    await expect(rpc.dispatch("tasks.command",{sessionId,op:"configure",configuration:{model:null}},context)).rejects.toThrow(sessionId==="s" ? /failed/ : /能力/);
  }
  expect(taskCommand).toHaveBeenCalledWith({sessionId:"s",op:"configure",configuration:{model:null}});
  expect(release).toHaveBeenCalledOnce();
});
it("refuses to create a visiting Agent through an ordinary device request",async()=>{
  const createMainSession=vi.fn();
  const rpc=fixtureRpc({config:WITH_MODEL,state:()=>"ready",agents:{refuseNewSession:async()=>null},application:{createMainSession}} as unknown as HostRpcOptions);
  const input={workspaceId:"main",agentId:"agt_a",spaceMember:{spaceId:"sp",spaceName:"Team"}};
  await expect(rpc.dispatch("sessions.create",input,context)).rejects.toThrow();
  expect(createMainSession).not.toHaveBeenCalled();
});

it("accepts the installed key, API name and connection route through configure", async () => {
  const key = "openrouter:one:a";
  const config = { ...NO_MODEL, providers: [{ id: "one", models: ["a"], modelKeys: [key] }] };
  const taskCommand = vi.fn(async () => ({ snapshot: { tasks: [] } }));
  const rpc = fixtureRpc({ config, state: () => "ready", application: { taskCommand } } as unknown as HostRpcOptions);
  for (const model of ["a", key, "one/a"]) {
    await rpc.dispatch("tasks.command", { sessionId: "s", op: "configure", configuration: { model, connectionId: "one" } }, context);
    expect(taskCommand).toHaveBeenLastCalledWith({ sessionId: "s", op: "configure", configuration: { model: key, connectionId: "one" } });
  }
  await expect(rpc.dispatch("tasks.command", { sessionId: "s", op: "configure", configuration: { model: key, connectionId: "two" } }, context)).rejects.toThrow(/published/);
});

it.each([NO_MODEL, WITH_MODEL, { ...WITH_MODEL, defaultModel: undefined }])("checks engine readiness for creation and submission with %j", async config => {
  const registry = new HostMethodRegistry();
  let runnable = true;
  registry.add("agents.get", 1, async () => ({ ok: true, value: { id: "agt_codex", scope: "global", engine: "codex", runnable } }));
  const submitTask = vi.fn();
  const rpc = fixtureRpc({ registry, config, state: () => "ready", agents: { refuseNewSession: async () => null },
    application: { createMainSession: async () => ({ sessionId: "s", historyGeneration: 0 }), inspectSession: async () => ({ ownerAgentId: "agt_codex",
      ...(config.providers.length ? { modelSelection: { model: "p/m" } } : {}) }),
      submitTask, taskCommand: async () => ({ snapshot: { tasks: [] } }) }, observations: { publish() {} } } as unknown as HostRpcOptions);
  const create = () => rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_codex" }, context);
  const submit = () => rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "id", content: "work" }, context);
  await create();
  await submit();
  expect(submitTask).toHaveBeenCalledOnce();
  runnable = false;
  await expect(create()).rejects.toThrow(/NO_MODEL_CONFIGURED/);
  await expect(submit()).rejects.toThrow(/NO_MODEL_CONFIGURED/);
  await expect(create()).rejects.toThrow(/外部引擎不可用/);
  await expect(submit()).rejects.toThrow(/外部引擎不可用/);
  expect(submitTask).toHaveBeenCalledOnce();
});

it.each([WITH_MODEL, { ...WITH_MODEL, defaultModel: undefined }])("keeps a deleted owner's session read-only with a usable model (%j)", async config => {
  const registry = new HostMethodRegistry();
  const get = vi.fn(async () => ({ ok: true, value: null }));
  registry.add("agents.get", 1, get);
  const submitTask = vi.fn(), rewindAndSubmit = vi.fn();
  const rpc = fixtureRpc({ registry, config, state: () => "ready", application: {
    inspectSession: async () => ({ ownerAgentId: "agt_deleted", modelSelection: { model: "p/m" } }),
    submitTask, rewindAndSubmit, taskCommand: async () => ({ snapshot: { tasks: [] } }),
  } } as unknown as HostRpcOptions);
  for (const extra of [{}, { rewind: { runId: "r", expectedThroughSeq: 1 } }]) {
    await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "id", content: "work", ...extra }, context))
      .rejects.toMatchObject({ kind: "FORBIDDEN", message: expect.stringContaining("只读") });
  }
  expect(get).toHaveBeenCalledWith({ agentId: "agt_deleted" }, context);
  expect(submitTask).not.toHaveBeenCalled();
  expect(rewindAndSubmit).not.toHaveBeenCalled();
});

it.each([undefined, { model: "gone/model" }])("admits a validated local edit without a default or usable saved model (%j)", async modelSelection => {
  const config = { ...WITH_MODEL, defaultModel: undefined };
  const desktop = { ...context, localDesktop: true, deviceId: "local-desktop" };
  const registry = new HostMethodRegistry();
  registry.add("agents.get", 1, async ({ agentId }) => ({ ok: true, value: agentId === "agt_codex" ? { id: agentId, engine: "codex", runnable: false } : null }));
  let ownerAgentId: string | undefined;
  const rewindAndSubmit = vi.fn(), submitTask = vi.fn();
  const rpc = fixtureRpc({ registry, config, state: () => "ready", application: {
    inspectSession: async () => ({ ownerAgentId, modelSelection }), rewindAndSubmit, submitTask,
    taskCommand: async () => ({ snapshot: { tasks: [] } }),
  } } as unknown as HostRpcOptions);
  const submit = { sessionId: "s", submissionId: "edit", content: "edited" };
  const position = { runId: "r", expectedThroughSeq: 1 };
  const edit = (model: string) => ({ ...submit, rewind: { ...position, configuration: { model, thinkingEnabled: false } } });
  await expect(rpc.dispatch("tasks.submit", submit, desktop)).rejects.toThrow(/NO_MODEL_CONFIGURED/);
  await expect(rpc.dispatch("tasks.submit", { ...submit, rewind: position }, desktop)).rejects.toThrow(/NO_MODEL_CONFIGURED/);
  await rpc.dispatch("tasks.submit", edit("p/m"), desktop);
  expect(rewindAndSubmit).toHaveBeenCalledWith("s", edit("p/m").rewind, "edit", "edited", undefined);
  await expect(rpc.dispatch("tasks.submit", edit("gone/model"), desktop)).rejects.toThrow(/published/);
  await expect(rpc.dispatch("tasks.submit", edit("p/m"), context)).rejects.toThrow(/Local desktop required/);
  ownerAgentId = "agt_deleted";
  await expect(rpc.dispatch("tasks.submit", edit("p/m"), desktop)).rejects.toThrow(/只读/);
  ownerAgentId = "agt_codex";
  await expect(rpc.dispatch("tasks.submit", edit("p/m"), desktop)).rejects.toThrow(/外部引擎不可用/);
  expect(rewindAndSubmit).toHaveBeenCalledOnce();
  expect(submitTask).not.toHaveBeenCalled();
});

it("keeps an independently bound instance usable after clearing the default", async () => {
  const registry = new HostMethodRegistry();
  const config = { ...WITH_MODEL, defaultModel: undefined };
  registry.add("agents.get", 1, async () => ({ ok: true, value: { id: "agt_bound", scope: "global", runnable: true } }));
  const createMainSession = vi.fn(async () => ({ sessionId: "s", historyGeneration: 0 })), submitTask = vi.fn();
  const rpc = fixtureRpc({ registry, config, state: () => "ready", agents: { refuseNewSession: async () => null },
    application: { createMainSession, inspectSession: async () => ({ ownerAgentId: "agt_bound" }),
      submitTask, taskCommand: async () => ({ snapshot: { tasks: [] } }) }, observations: { publish() {} } } as unknown as HostRpcOptions);
  expect(await rpc.dispatch("host.describe", {}, context)).toMatchObject({ role: "hand", models: [{ id: "p/m" }] });
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main" }, context)).rejects.toThrow(/NO_MODEL_CONFIGURED/);
  await rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_bound" }, context);
  await rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "id", content: "work" }, context);
  expect(createMainSession).toHaveBeenCalledOnce();
  expect(submitTask).toHaveBeenCalledOnce();
});

it("refuses an unverified built-in engine even with a default", async () => {
  const rpc = fixtureRpc({ config: WITH_MODEL, state: () => "ready", agents: { refuseNewSession: async () => null },
    application: { inspectSession: async () => ({ ownerAgentId: "agt_codex" }) } } as unknown as HostRpcOptions);
  await expect(rpc.dispatch("sessions.create", { workspaceId: "main", agentId: "agt_codex" }, context)).rejects.toThrow(/外部引擎不可用/);
  await expect(rpc.dispatch("tasks.submit", { sessionId: "s", submissionId: "id", content: "work" }, context)).rejects.toThrow(/外部引擎不可用/);
});

it("releases hidden approvals through the session RPC without reading text or affecting a visible observer", async () => {
  const hub = new HostObservations("epoch", "host");
  const rpc = fixtureRpc({
    state: () => "ready", config: WITH_MODEL, observations: hub,
    approvals: { list: () => [] }, output: { describe: () => ({ runId: "r", revision: 20 }) },
    application: {
      taskCommand: async () => ({ snapshot: { tasks: [] } }),
      readSessionObservation: async () => ({ snapshot: { historyGeneration: 0 } }),
    },
  } as unknown as HostRpcOptions);
  const after: Array<() => void> = [];
  const notify = vi.fn();
  const client = { ...context, notify, afterReply: (f: () => void) => after.push(f) };
  try {
    const view = await rpc.dispatch("sessions.observe", { sessionId: "s" }, client);
    await rpc.dispatch("sessions.observe", { sessionId: "s" }, client);
    for (const reply of after.splice(0)) reply();
    hub.publish("s", { kind: "approvals", sessionId: "s", requests: [] });
    const target = { sessionId: "s", subscriptionId: view.subscriptionId, generation: view.generation, runId: "r" };
    await expect(rpc.dispatch("sessions.pauseOutput", { ...target, extra: true }, client)).rejects.toThrow();
    await expect(rpc.dispatch("sessions.pauseOutput", target, client)).resolves.toBeNull();
    expect(notify).not.toHaveBeenCalled();
    for (const reply of after.splice(0)) reply();
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith("host.event", expect.objectContaining({ subscriptionId: view.subscriptionId, value: expect.objectContaining({ kind: "approvals" }) }));
  } finally { rpc.dispose(); hub.dispose(); }
});
