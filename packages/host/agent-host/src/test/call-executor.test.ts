import { expect, it, vi } from "vitest";
import { FINAL_REPLY_BYTES } from "@actspace/shared/host-protocol";
import { createCallExecutor } from "../call-executor.js";
import type { HostRpcOptions } from "../rpc.js";
import { fixtureRpc } from "./rpc-fixture.js";

const binding = { hostId: "host", agentId: "agt_main", spaceId: "s", memberId: "m", ownerHostId: "owner", pairingId: "pair" };
const session = { sessionId: "sid", space: { role: "worker", spaceId: "s", binding }, metadata: {}, throughJournalSeq: 50, ownerAgentId: "agt_main" };
const call = { binding, target: { hostId: "host", agentId: "agt_main" }, callId: "c", input: "question",
  context: { channel: "business" }, sender: "coordinator", permissionMode: "default" as const };
const agent = { id: binding.agentId, scope: "global", runnable: true };
const registry = { hostId: binding.hostId, resolve: () => async () => ({ ok: true, value: agent }) };
const task = { acceptedSeq: 1, taskId: "task", submissionId: "c", content: { serviceCall: call }, state: "claimed", runId: "r" };
const snapshot = { sessionId: "sid", revision: 1, tasks: [task], runs: [] };

it.each([{ engine: "external" }, { server: {} }, { scope: "space" }, { runnable: false }, { id: "someone" }])(
  "checks the receiving instance before allocating a workspace: %j", async patch => {
    const prepare = vi.fn();
    const executor = createCallExecutor({
      registry: { ...registry, resolve: () => async () => ({ ok: true, value: { ...agent, ...patch } }) },
      workspace: { prepare }, application: { inspectSession: vi.fn() },
    } as unknown as HostRpcOptions);
    await expect(executor.ensure(binding, "sid")).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(prepare).not.toHaveBeenCalled();
  });

it("repairs only an incomplete owner write after the header reached disk", async () => {
  const target = { ...binding, agentId: "agt_visitor" };
  let owner = session.ownerAgentId;
  const updateSessionOwner = vi.fn(async (_id: string, agentId: string) => { owner = agentId; });
  const latestSessionEvent = vi.fn(async (): Promise<unknown> => undefined);
  const executor = createCallExecutor({
    registry: { ...registry, resolve: () => async () => ({ ok: true, value: { ...agent, id: target.agentId } }) },
    application: { inspectSession: async () => ({ ...session, space: { ...session.space, binding: target }, ownerAgentId: owner }),
      latestSessionEvent, updateSessionOwner },
  } as unknown as HostRpcOptions);
  await executor.ensure(target, "sid");
  await executor.ensure(target, "sid");
  expect(updateSessionOwner.mock.calls).toEqual([["sid", "agt_visitor"]]);
  owner = "agt_other";
  latestSessionEvent.mockResolvedValue({ data: { ownerAgentId: owner } });
  await expect(executor.ensure(target, "sid")).rejects.toMatchObject({ kind: "CONFLICT" });
  expect(updateSessionOwner).toHaveBeenCalledTimes(1);
});

it("protects the binding on ensure, submit and ordinary Host writes", async () => {
  const submitTask = vi.fn(), updateSessionPermissionMode = vi.fn();
  const application = { inspectSession: async () => session, sessionSummary: async () => session, submitTask, updateSessionPermissionMode };
  const executor = createCallExecutor({ application, registry } as unknown as HostRpcOptions);
  const other = { ...binding, pairingId: "other" };
  await expect(executor.ensure(other, "sid")).rejects.toMatchObject({ kind: "CONFLICT" });
  await expect(executor.submit("sid", { ...call, binding: other }, "default")).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await expect(executor.submit("sid", { ...call, target: { ...call.target, sessionId: "elsewhere" } }, "default"))
    .rejects.toMatchObject({ kind: "FORBIDDEN" });
  const rpc = fixtureRpc({ application, config: { workspaces: [], providers: [] }, state: () => "ready" } as unknown as HostRpcOptions);
  const caller = { deviceId: "device", connectionId: "client", notify() {}, afterReply() {}, onClose() {} };
  try {
    await expect(rpc.dispatch("tasks.submit", { sessionId: "sid", submissionId: "new", content: "x" }, caller))
      .rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(rpc.dispatch("sessions.update", { sessionId: "sid", permissionMode: "full-access" }, caller))
      .rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(rpc.dispatch("tasks.command", { sessionId: "sid", op: "stop" }, caller))
      .rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(submitTask).not.toHaveBeenCalled();
    expect(updateSessionPermissionMode).not.toHaveBeenCalled();
  } finally { rpc.dispose(); }
});

it("reports only approvals of the current call, without reading its transcript", async () => {
  const inspectSessionEventsAfter = vi.fn();
  const executor = createCallExecutor({
    application: { inspectSession: async () => session, taskCommand: async () => ({ snapshot }), inspectSessionEventsAfter },
    approvals: { list: () => [{ agentRunId: "r", requestId: "mine" }, { agentRunId: "other", requestId: "theirs" }] },
  } as unknown as HostRpcOptions);
  expect(await executor.inspect("sid", "c")).toEqual({ taskId: "task", state: "approval", approvalIds: ["mine"] });
  expect(await executor.inspect("sid", "other")).toBeNull();
  expect(inspectSessionEventsAfter).not.toHaveBeenCalled();
});

it("settles all runs and only their own child events, preserves the final UTF-8 boundary", async () => {
  const e = (seq: number, type: string, data: unknown) => ({ seq, type, data, time: new Date(seq * 10).toISOString() });
  const run = (seq: number, op: string, runId: string) => e(seq, "plugin/actspace.agent-service/run", { op, runId });
  const request = (seq: number, model: string, usage: unknown) => [
    e(seq, "request/header", { model, requestId: model, turnId: "turn", stepId: model }),
    e(seq + 1, "assistant/message", { requestId: model, usage }),
  ];
  const events = [
    run(2, "start", "r"),
    ...request(3, "main", { inputTokens: 3, outputTokens: 2, cost: 1, costCurrency: "USD" }),
    e(5, "tool/call", { callId: "t", name: "read" }), e(6, "tool/result", { callId: "t", status: "failed" }),
    e(7, "permission/asked", { requestId: "q" }), e(10, "permission/decided", { requestId: "q" }),
    e(11, "subagent/spawned", { agentId: "child", inheritedThroughSeq: 4 }), run(12, "finish", "r"),
    run(15, "start", "continuation"), ...request(16, "second", { cacheReadTokens: 1, cacheWriteTokens: 4 }),
    e(18, "tool/call", { callId: "b", name: "bash" }), e(19, "tool/recovery-outcome", { callId: "b", outcome: "not-started" }),
    run(20, "finish", "continuation"),
    run(21, "start", "late"), ...request(22, "other", { inputTokens: 1000 }), run(25, "finish", "late"),
  ];
  const child = [...request(12, "sub", { inputTokens: 1, cost: 7.2, costCurrency: "CNY" }),
    ...request(24, "future", { inputTokens: 1000 })];
  const inspectSessionEventsAfter = vi.fn(async (id: string, _after: number) => ({ events: id === "child" ? child : events }));
  const next = { ...task, submissionId: "restart:r", continuationOf: "task", taskId: "continued", runId: "continuation", state: "completed" };
  const reply = "a".repeat(FINAL_REPLY_BYTES - 1);
  const result = { finalText: reply + "终" };
  const executor = createCallExecutor({ application: {
    inspectSession: async (id: string) => ({ ...session, sessionId: id }), inspectSessionEventsAfter,
    sessionQuerySource: async () => ({ header: { lineage: { parentSessionId: "sid", origin: "delegation" } }, throughSeq: 25 }),
    taskCommand: async () => ({ snapshot: { ...snapshot, tasks: [{ ...task, state: "interrupted" }, next],
      runs: [{ runId: "continuation", result }] } }),
  } } as unknown as HostRpcOptions);
  const status = await executor.inspect("sid", "c");
  expect(inspectSessionEventsAfter.mock.calls).toEqual([["sid", 1], ["child", 4]]);
  expect(status?.result?.reply).toEqual(reply);
  expect(status?.result?.truncated).toBe(true);
  expect(status?.result?.usage).toEqual({ requests: 3, models: { main: 1, second: 1, sub: 1 }, totalTokens: 11,
    inputTokens: 4, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 4, costUsd: 2, unpricedRequests: 1,
    tools: { read: { calls: 1, failures: 1 } }, approvalMs: 30, durationMs: 150, subagents: 1 });
});
