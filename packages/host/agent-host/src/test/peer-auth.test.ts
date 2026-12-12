import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostAuth } from "../auth.js";
import { ReverseRequests } from "../reverse.js";
import { fixtureRpc } from "./rpc-fixture.js";
import type { HostRpcOptions } from "../rpc.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it("binds device and service credentials to distinct handshake identities across restart and repair", async () => {
  const root = await mkdtemp(join(tmpdir(), "peer-auth-"));
  roots.push(root);
  const auth = new HostAuth(root);
  await auth.open();
  const service = await auth.pair((await auth.createPairCode()).code, "Service", "one", "mac");
  const device = await auth.pair((await auth.createPairCode()).code, "Device", "two");
  const resumed = new HostAuth(root);
  await resumed.open();
  expect(resumed.list()).toMatchObject([{ serviceHostId: "mac", id: service.deviceId }, { id: device.deviceId }]);
  expect(resumed.authenticate(service.token, "mac")).toBe(service.deviceId);
  expect(() => resumed.authenticate(service.token, "other")).toThrow("Invalid device");
  expect(() => resumed.authenticate(service.token)).toThrow("Invalid device");
  expect(() => resumed.authenticate(device.token, "mac")).toThrow("Invalid device");
  await resumed.revoke(service.deviceId);
  expect(() => resumed.authenticate(service.token, "mac")).toThrow(/revoked/);
  const next = await resumed.pair((await resumed.createPairCode()).code, "Service", "one", "mac");
  expect(next.deviceId).not.toBe(service.deviceId);
  expect(resumed.authenticate(next.token, "mac")).toBe(next.deviceId);
  const removed = vi.fn();
  resumed.onRevoke(removed);
  const replacement = await resumed.pair((await resumed.createPairCode()).code, "New", "one", "mac");
  expect(() => resumed.authenticate(next.token, "mac")).toThrow(/revoked/);
  expect(resumed.authenticate(replacement.token, "mac")).toBe(replacement.deviceId);
  expect(resumed.authenticate(device.token)).toBe(device.deviceId);
  expect(removed).toHaveBeenCalledExactlyOnceWith(next.deviceId);
});

it("only the original socket settles reverse calls, once, with typed errors, timeout or disconnect", async () => {
  vi.useFakeTimers();
  const frames: unknown[] = [];
  const a = new ReverseRequests(value => frames.push(value)), b = new ReverseRequests(() => {});
  const request = () => a.request({ method: "roster.watch" });
  const pending = request(), id = Reflect.get(frames[0] as object, "id");
  b.accept({ jsonrpc: "2.0", id, result: "other" });
  a.accept({ jsonrpc: "2.0", id, result: "mine" });
  a.accept({ jsonrpc: "2.0", id, result: "late" });
  await expect(pending).resolves.toBe("mine");
  const refused = request();
  a.accept({ jsonrpc: "2.0", id: Reflect.get(frames[1] as object, "id"),
    error: { code: -32000, message: "Busy", data: { kind: "LIMIT_EXCEEDED", retryable: true } } });
  await expect(refused).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED", retryable: true });
  const timeout = expect(request()).rejects.toMatchObject({ kind: "MAINTENANCE", retryable: true });
  await vi.advanceTimersByTimeAsync(60_000);
  await timeout;
  const closed = request();
  a.close();
  await expect(closed).rejects.toMatchObject({ kind: "MAINTENANCE", retryable: true });
  expect(vi.getTimerCount()).toBe(0);
});

it("blocks direct and relayed member writes including cancellation, grants and bulk archive", async () => {
  const update = vi.fn(), submit = vi.fn();
  const rpc = fixtureRpc({
    config: { providers: [], workspaces: [] }, state: () => "ready",
    application: {
      inspectSession: async (id: string) => id === "visiting" ? { space: { binding: { ownerHostId: "mac" } } } : {},
      updateSessionMetadata: update, submitTask: submit,
    },
  } as unknown as HostRpcOptions);
  const user = { connectionId: "c", deviceId: "d", notify() {}, onClose() {}, afterReply() {} };
  const relay = { ...user, peer: { pairingId: "d", hostId: "mac", direction: "initiator" as const }, forwarded: true as const };
  for (const caller of [user, relay]) {
    const sessionId = "visiting";
    for (const [method, params] of [
      ["tasks.submit", { sessionId, submissionId: "new", content: "bypass" }],
      ["tasks.command", { op: "stop", sessionId, runId: "first" }],
      ["sessions.update", { sessionId, patch: { permissionMode: "full-access" } }],
      ["sessions.revokeGrant", { sessionId, grantId: "grant" }],
      ["sessions.archiveMany", { sessionIds: ["own", sessionId] }],
    ] as const) await expect(rpc.dispatch(method, params, caller)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  }
  expect(update).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  rpc.dispose();
});
