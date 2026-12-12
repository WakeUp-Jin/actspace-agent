import { expect, it, vi } from "vitest";
import { Observations } from "../remote-hosts/observations";
import { remoteSessionKey } from "../remote-hosts/session-router";
import { DesktopRpc } from "../service";
import { Approvals } from "../remote-hosts/approvals";
import { RUNTIME_FIXED_RENDERER_CHANNELS as channels } from "@actspace/shared/runtime-v2";

const position = { subscriptionId: "sub", generation: 3, cursor: 10, epoch: "local", sourceHostId: "h", sourceEpoch: "remote" };
const snapshot = { observation: { snapshot: {} }, tasks: { runs: [] }, approvals: [], output: null };
const id = remoteSessionKey({ hostId: "h", sessionId: "s" });
const progress = { kind: "tool-progress", sessionId: "s", callId: "c", message: "copy", completed: 2, total: 5, agentRunId: "run", turnId: "t", stepId: "step", pluginId: "p", name: "copy" };
const event = { ...position, cursor: 11, value: { kind: "live", event: progress } };
function fixture(call) {
  const callbacks = { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn() };
  const watches = new Observations(new DesktopRpc({ call }), callbacks);
  watches.select([id]);
  watches.online("local");
  return { watches, ...callbacks };
}
it("releases late subscriptions by generation and deduplicates overlap with the active session", async () => {
  const deferred = Promise.withResolvers();
  const call = vi.fn(async (_, input) => input.method === "sessions.observe" ? deferred.promise : null);
  const { watches, approvals } = fixture(call);
  watches.activate(id);
  watches.select([]);
  expect(call).toHaveBeenCalledTimes(1);
  watches.activate(null);
  deferred.resolve({ ...position, snapshot });
  await vi.waitFor(() => expect(call).toHaveBeenLastCalledWith("hosts.call", {
    hostId: "h", method: "sessions.unobserve", params: { subscriptionId: "sub", generation: 3 },
  }));
  expect(approvals).not.toHaveBeenCalled();
  watches.offline();
});
it("orders baseline before buffered tool progress, rejects stale sources, reuses active subscriptions", async () => {
  const deferred = Promise.withResolvers();
  const call = vi.fn(async (_, input) => input.method === "sessions.output" ? deferred.promise :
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
  expect(call.mock.calls.filter(([, x]) => x.method === "sessions.observe")).toHaveLength(1);
  watches.offline();
  watches.accept({ ...event, cursor: 12 });
  expect(sent().filter(x => x.event?.kind === "tool-progress")).toHaveLength(1);
  watches.online("new");
  expect(call.mock.calls.filter(([, x]) => x.method === "sessions.observe")).toHaveLength(2);
  watches.offline();
});
it("resubscribes when a proxy asks for resync at its last delivered cursor", async () => {
  const call = vi.fn(async () => ({ ...position, snapshot }));
  const { watches, approvals } = fixture(call);
  await vi.waitFor(() => expect(approvals).toHaveBeenCalledOnce());
  watches.accept({ ...position, value: { kind: "resync-required", reason: "reconnected" } });
  await vi.waitFor(() => expect(approvals).toHaveBeenCalledTimes(2));
  expect(call.mock.calls.map(([, x]) => x.method)).toEqual(["sessions.observe", "sessions.unobserve", "sessions.observe"]);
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
  expect(call).toHaveBeenCalledWith("hosts.call", { hostId: "h", method: "approvals.decide", params: { requestId: "q", sessionId: "s", kind: "once" } });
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
