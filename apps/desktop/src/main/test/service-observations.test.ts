import { expect, it, vi } from "vitest";
import { Observations } from "../remote-hosts/observations";
import { remoteSessionKey } from "../remote-hosts/session-router";
import { DesktopRpc } from "../service";
import { Approvals } from "../remote-hosts/approvals";
import { RUNTIME_FIXED_RENDERER_CHANNELS as channels } from "@actspace/shared/runtime-v2";

const position = { subscriptionId: "sub", generation: 3, cursor: 10, epoch: "local", sourceHostId: "h", sourceEpoch: "remote" };
const snapshot = { observation: { sessionId: "s", snapshot: { sessionId: "s", historyGeneration: 0 } }, tasks: { runs: [] }, approvals: [], output: null };
const id = remoteSessionKey({ hostId: "h", sessionId: "s" });
const progress = { kind: "tool-progress", sessionId: "s", callId: "c", message: "copy", completed: 2, total: 5, agentRunId: "run", turnId: "t", stepId: "step", pluginId: "p", name: "copy" };
const event = { ...position, cursor: 11, value: { kind: "live", event: progress } };
function fixture(call, sessionId = id) {
  const callbacks = { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn() };
  const watches = new Observations(new DesktopRpc({ call }), callbacks);
  watches.select([sessionId]);
  watches.online("local");
  return { watches, ...callbacks };
}
it.each([
  { name: "remote member", sessionId: id, space: { role: "worker", spaceId: "sp", binding: { memberId: "member", hostId: "h", spaceId: "sp" } } },
  { name: "local member", sessionId: "s", space: { role: "worker", spaceId: "sp" } },
  { name: "coordinator", sessionId: "s", space: { role: "coordinator", spaceId: "sp" } },
])("refreshes $name tasks when a run finished while its tab was unobserved", async ({ sessionId, space }) => {
  const member = { ...snapshot, observation: { ...snapshot.observation, snapshot: { ...snapshot.observation.snapshot, space } } };
  const call = vi.fn().mockResolvedValueOnce({ ...position, snapshot: member }).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...position, subscriptionId: "reopened", snapshot: {
      ...member, tasks: { runs: [{ runId: "run", state: "completed" }] },
    } });
  const { watches, send, approvals } = fixture(call, sessionId);
  try {
    await vi.waitFor(() => expect(approvals).toHaveBeenCalledOnce());
    watches.accept({ ...event, value: { kind: "live", event: { ...progress, kind: "run-state", message: "started" } } });
    expect(send).toHaveBeenCalledWith(channels.agentStream, expect.objectContaining({ type: "agent_run_started", sessionId, agentRunId: "run" }));
    watches.select([]);
    send.mockClear();
    watches.select([sessionId]);
    await vi.waitFor(() => expect(approvals).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenCalledWith(channels.sessionLiveEvent, expect.objectContaining({
      event: expect.objectContaining({ sessionId, message: "task-queue-updated" }),
    }));
    expect(send).not.toHaveBeenCalledWith(channels.agentStream, expect.anything());
  } finally { watches.offline(); }
});
it.each(["local", "paired"])("refreshes a %s queue once after a disconnect without a live finish event", async kind => {
  const sessionId = kind === "local" ? "s" : id;
  const call = vi.fn().mockResolvedValueOnce({ ...position, snapshot })
    .mockResolvedValueOnce({ ...position, epoch: "new", subscriptionId: "resumed", snapshot: {
      ...snapshot, tasks: { paused: true, runs: [{ runId: "run", state: "interrupted" }] },
    } });
  const { watches, send, approvals } = fixture(call, sessionId);
  const refreshes = () => send.mock.calls.filter(([channel, payload]) => channel === channels.sessionLiveEvent
    && payload.event?.sessionId === sessionId && payload.event.message === "task-queue-updated");
  try {
    await vi.waitFor(() => expect(approvals).toHaveBeenCalledOnce());
    expect(refreshes()).toHaveLength(0);
    watches.offline();
    watches.online("new");
    await vi.waitFor(() => expect(approvals).toHaveBeenCalledTimes(2));
    expect(refreshes()).toHaveLength(1);
    watches.select([sessionId]);
    expect(call).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalledWith(channels.agentStream, expect.anything());
  } finally { watches.offline(); }
});

it.each(["selected", "temporary"])("releases a stale %s snapshot without publishing its baseline or approvals", async kind => {
  const call = vi.fn().mockResolvedValueOnce({ ...position, snapshot: { ...snapshot, output: { runId: "r", revision: 1 } } }).mockResolvedValue(null);
  const callbacks = { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn(), snapshot: vi.fn(async () => false) };
  const watches = new Observations(new DesktopRpc({ call }), callbacks);
  watches.online("epoch");
  try {
    if (kind === "selected") watches.select([id]);
    else await expect(watches.liveOutput(id)).rejects.toThrow("历史已变更");
    await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith("sessions.unobserve", { subscriptionId: "sub", generation: 3 }, "h"));
    expect(callbacks.snapshot).toHaveBeenCalledWith("h", "s", snapshot.observation, undefined);
    expect(callbacks.approvals).not.toHaveBeenCalled();
    expect(call.mock.calls.map(([m]) => m)).toEqual(["sessions.observe", "sessions.unobserve"]);
  } finally { watches.offline(); }
});
it.each(["before", "after"])("releases temporary observations that resolve %s host.observe on the same reconnect", async order => {
  const pending = Promise.withResolvers();
  const call = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(null);
  const watches = new Observations(new DesktopRpc({ call }), { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn() });
  watches.online("local");
  watches.offline();
  const read = watches.liveOutput("s");
  if (order === "after") watches.online("local");
  pending.resolve({ ...position, snapshot });
  await expect(read).resolves.toBeNull();
  if (order === "before") watches.online("local");
  expect(call.mock.calls).toEqual([
    ["sessions.observe", { sessionId: "s" }], ["sessions.unobserve", { subscriptionId: "sub" }],
  ]);
  watches.offline();
});
it("never sends a temporary subscription's release on a replacement socket with the same epoch", async () => {
  const pending = Promise.withResolvers();
  const call = vi.fn().mockReturnValueOnce(pending.promise);
  const watches = new Observations(new DesktopRpc({ call }), { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn() });
  watches.online("local");
  const read = watches.liveOutput(id);
  watches.offline();
  watches.online("local");
  pending.resolve({ ...position, snapshot });
  await expect(read).rejects.toThrow("服务已断开");
  expect(call).toHaveBeenCalledOnce();
  watches.offline();
});
it("stops delivery before retrying saturated releases and forgets timers on disconnect", async () => {
  vi.useFakeTimers();
  try {
    const full = Object.assign(Error("full"), { kind: "LIMIT_EXCEEDED" });
    const call = vi.fn().mockResolvedValueOnce({ ...position, snapshot })
      .mockRejectedValueOnce(full).mockRejectedValueOnce(full).mockResolvedValueOnce(null);
    const { watches, send } = fixture(call);
    await vi.advanceTimersByTimeAsync(0);
    watches.select([]);
    send.mockClear();
    watches.accept(event);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(99);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(call).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(call).toHaveBeenCalledTimes(4);
    expect(call.mock.calls[1]).toEqual(call.mock.calls[3]);
    call.mockResolvedValueOnce({ ...position, snapshot }).mockRejectedValueOnce(full);
    expect(await watches.liveOutput(id)).toBeNull();
    watches.offline();
    watches.online("local");
    await vi.advanceTimersByTimeAsync(5000);
    expect(call).toHaveBeenCalledTimes(6);
    watches.offline();
  } finally { vi.useRealTimers(); }
});
it("does not release an old in-flight subscription on a replacement socket of the same epoch", async () => {
  const pending = Promise.withResolvers();
  const call = vi.fn().mockReturnValueOnce(pending.promise);
  const { watches } = fixture(call);
  watches.offline();
  watches.select([]);
  watches.online("local");
  pending.resolve({ ...position, snapshot });
  await new Promise(resolve => setImmediate(resolve));
  expect(call).toHaveBeenCalledTimes(1);
  watches.offline();
});
it("releases late subscriptions by generation and deduplicates overlap with the active session", async () => {
  const deferred = Promise.withResolvers();
  const call = vi.fn(async method => method === "sessions.observe" ? deferred.promise : null);
  const { watches, approvals } = fixture(call);
  watches.activate(id);
  watches.select([]);
  expect(call).toHaveBeenCalledTimes(1);
  watches.activate(null);
  deferred.resolve({ ...position, snapshot });
  await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith("sessions.unobserve", { subscriptionId: "sub", generation: 3 }, "h"));
  expect(approvals).not.toHaveBeenCalled();
  watches.offline();
});
it("orders baseline before buffered tool progress, rejects stale sources, reuses active subscriptions", async () => {
  const deferred = Promise.withResolvers();
  const call = vi.fn(async method => method === "sessions.output" ? deferred.promise :
    { ...position, snapshot: { ...snapshot, output: { runId: "run", revision: 1 }, tasks: { runs: [{ runId: "run", state: "running" }] } } });
  const { watches, send, approvals } = fixture(call);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  watches.accept({ ...event, generation: 2 });
  watches.accept({ ...event, sourceEpoch: "old" });
  watches.accept(event);
  const sent = () => send.mock.calls.map(([, value]) => value);
  expect(sent().filter(x => x.event?.kind === "tool-progress")).toHaveLength(0);
  deferred.resolve({ runId: "run", revision: 1, next: 1, chunks: [{ kind: "assistant-delta", revision: 1, messageId: "msg", text: "ok" }] });
  await vi.waitFor(() => expect(approvals).toHaveBeenCalledOnce());
  watches.accept(event);
  const events = sent();
  const baseline = events.findIndex(x => x.type === "live_output_baseline");
  expect(baseline).toBeGreaterThanOrEqual(0);
  expect(events.findIndex(x => x.event?.kind === "tool-progress")).toBeGreaterThan(baseline);
  expect(events.filter(x => x.event?.kind === "tool-progress")).toHaveLength(1);
  expect(send).toHaveBeenCalledWith(channels.sessionLiveEvent, expect.objectContaining({ event: expect.objectContaining({ sessionId: id, current: 2, total: 5 }) }));
  expect((await watches.liveOutput(id)).segments[0].text).toBe("ok");
  expect(call.mock.calls.filter(([method]) => method === "sessions.observe")).toHaveLength(1);
  watches.offline();
  watches.accept({ ...event, cursor: 12 });
  expect(sent().filter(x => x.event?.kind === "tool-progress")).toHaveLength(1);
  watches.online("new");
  expect(call.mock.calls.filter(([method]) => method === "sessions.observe")).toHaveLength(2);
  watches.offline();
});
it("resubscribes when a proxy asks for resync at its last delivered cursor", async () => {
  const call = vi.fn(async () => ({ ...position, snapshot }));
  const { watches, approvals } = fixture(call);
  await vi.waitFor(() => expect(approvals).toHaveBeenCalledOnce());
  watches.accept({ ...position, value: { kind: "resync-required", reason: "reconnected" } });
  await vi.waitFor(() => expect(approvals).toHaveBeenCalledTimes(2));
  expect(call.mock.calls.map(([method]) => method)).toEqual(["sessions.observe", "sessions.unobserve", "sessions.observe"]);
  watches.offline();
});
it("binds an approval to the offering host and removes it after a decision", async () => {
  const call = vi.fn(async () => null), send = vi.fn();
  const approvals = new Approvals(new DesktopRpc({ call }), send);
  approvals.publish("h", { kind: "approvals", sessionId: "s", requests: [{ requestId: "q", sessionId: "s", reasons: [], resources: [] }] });
  const requestId = send.mock.calls[0][1].requestId;
  await expect(approvals.decide({ hostId: "other", requestId, decision: "once" })).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  await approvals.decide({ hostId: "h", requestId, decision: "once" });
  expect(call).toHaveBeenCalledWith("approvals.decide", { requestId: "q", sessionId: "s", kind: "once" }, "h");
  await expect(approvals.decide({ hostId: "h", requestId, decision: "once" })).rejects.toThrow();
});

it("delivers a single approval when both topics publish and ignores an old snapshot after settlement", () => {
  const send = vi.fn();
  const approvals = new Approvals(new DesktopRpc({ call: vi.fn() }), send);
  const request = { requestId: "q", sessionId: "s", reasons: [], resources: [] };
  const offer = { kind: "approvals", sessionId: "s", requests: [request] };
  const settled = { ...offer, requests: [], settled: { request, decision: { kind: "deny" } } };
  for (const value of [offer, offer, settled, settled, offer]) approvals.publish("", value);
  expect(send.mock.calls.map(([, event]) => event.type)).toEqual(["tool_approval_required", "tool_approval_resolved"]);
});
