import { expect, it, vi } from "vitest";
import { HostApprovalBroker } from "../approval.js";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
const request = (): ApprovalRequest => ({ schemaVersion: 1, requestId: "approval", sessionId: "session", agentRunId: "run", agentId: "main", callId: "call", pluginId: "tool", toolName: "write", definitionDigest: "d", normalizedArgsDigest: "a", reasons: [], resources: [], grantSuggestions: [], supportedLifetimes: ["once"], requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1000).toISOString() });
it("accepts only the first valid device decision and abort settles pending approval", async () => {
  const broker = new HostApprovalBroker(); const controller = new AbortController();
  const pending = broker.requestApproval(request(), controller.signal);
  expect(() => broker.decide("other", "approval", "once")).toThrow("unavailable");
  broker.decide("session", "approval", "once");
  expect(() => broker.decide("session", "approval", "deny")).toThrow("settled");
  expect(await pending).toMatchObject({ kind: "once" });
  const next = broker.requestApproval(request(), controller.signal); controller.abort();
  expect(await next).toMatchObject({ kind: "deny", code: "aborted" }); expect(broker.list()).toEqual([]);
});
it("expires independently of device connections", async () => {
  vi.useFakeTimers();
  try { const broker = new HostApprovalBroker(); const pending = broker.requestApproval(request(), new AbortController().signal); await vi.advanceTimersByTimeAsync(1001); expect(await pending).toMatchObject({ kind: "deny", code: "timeout" }); }
  finally { vi.useRealTimers(); }
});
it("a deny carries the reason the user wrote, and only a deny may", async () => {
  const broker = new HostApprovalBroker();
  const pending = broker.requestApproval(request(), new AbortController().signal);
  expect(() => broker.decide("session", "approval", "once", undefined, "no")).toThrow("only come with a deny");
  broker.decide("session", "approval", "deny", undefined, "把名字改成 word_count");
  expect(await pending).toMatchObject({ kind: "deny", code: "user-denied", reason: "把名字改成 word_count" });
  const plain = broker.requestApproval(request(), new AbortController().signal);
  broker.decide("session", "approval", "deny");
  expect(await plain).not.toHaveProperty("reason");
});
it("lists pending requests by the Agent that owns the session; a base session's request has no owner (V1-02 §5)", async () => {
  const broker = new HostApprovalBroker(); const controller = new AbortController();
  const owned = { ...request(), requestId: "worker", sessionId: "s-worker", ownerAgentId: "agt_worker" } as ApprovalRequest;
  const base = { ...request(), requestId: "base", sessionId: "s-base" };
  const pending = [broker.requestApproval(owned, controller.signal), broker.requestApproval(base, controller.signal)];
  expect(broker.list().map(item => item.requestId).sort()).toEqual(["base", "worker"]);
  expect(broker.list(undefined, "agt_worker").map(item => item.requestId)).toEqual(["worker"]);
  expect(broker.list("s-base", "agt_worker")).toEqual([]);
  expect(broker.list(undefined, "agt_main")).toEqual([base]);
  expect(base).not.toHaveProperty("ownerAgentId");
  controller.abort(); await Promise.all(pending);
});
