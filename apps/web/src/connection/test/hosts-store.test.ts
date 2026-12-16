import { HostError, type HostObserveSnapshot } from "@actspace/shared/host-protocol";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { HostsStore, normalizeHostUrl, RECONNECT_DELAYS_MS } from "../hosts-store";
import { activeSavedHost, readSavedHosts, saveHost } from "../saved-hosts";
import { createSessionWithMessage } from "../../sessions/create-session-with-message";
import { fakeHosts, FakeSocket, RpcFailure, type FakeHostOptions } from "../../test/helpers/fake-host";

const urls = { a: "ws://a:4317/rpc", b: "ws://b:4317/rpc" };
const pair = (store: HostsStore, address = "a:4317") => store.pair({ address, code: "k7qd-m2xp" }, "Safari · iPhone");
const saved = (hostId = "a") => ({ hostId, deviceId: "d1", url: urls[hostId as keyof typeof urls], token: "t1", name: hostId, pairedAt: "2026-10-17T00:00:00.000Z" });
function setup(a: FakeHostOptions = {}, b: FakeHostOptions = {}) {
  const factory = fakeHosts({ [urls.a]: { hostId: "a", ...a }, [urls.b]: { hostId: "b", ...b } });
  const events = new EventTarget() as unknown as Window;
  let visible = true;
  const store = new HostsStore({ createSocket: factory.create, storage: localStorage, target: events, isVisible: () => visible });
  stores.push(store);
  return { store, factory, events, hide: (value: boolean) => { visible = !value; } };
}
const stores: HostsStore[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
const view = (store: HostsStore, hostId = "a") => store.getState().hosts.find(host => host.hostId === hostId)!;
export const approval = (requestId: string, requestedAt: string, sessionId = "same"): ApprovalRequest => ({
  schemaVersion: 1, requestId, requestedAt, sessionId, expiresAt: "2099-01-01", agentRunId: "run", agentId: "main", callId: requestId, pluginId: "bash", toolName: "bash", definitionDigest: "d", normalizedArgsDigest: "a", reasons: [], resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const store of stores.splice(0)) store.dispose(); vi.useRealTimers(); });

it("normalizes manual addresses to ws /rpc and accepts explicit TLS", () => {
  expect(normalizeHostUrl("a:4317/")).toBe(urls.a);
  expect(normalizeHostUrl("http://a:4317/rpc")).toBe(urls.a);
  expect(normalizeHostUrl("https://a")).toBe("wss://a/rpc");
  expect(() => normalizeHostUrl("ftp://a")).toThrow();
  expect(() => normalizeHostUrl("a:4317/other")).toThrow();
});
it("pairs two servers independently, persists names, and reconnects only the dropped one", async () => {
  const { store, factory } = setup({ hostName: "服务器甲" });
  await pair(store); await pair(store, "b:4317");
  expect(store.getState().hosts.map(host => host.status)).toEqual(["ready", "ready"]);
  expect(view(store).name).toBe("服务器甲");
  expect(view(store).deviceName).toBe("Safari · iPhone");
  expect(activeSavedHost()?.hostId).toBe("b");
  const b = store.connectionOf("b");
  factory.forHost("a")[0].close(1006);
  expect(view(store).status).toBe("reconnecting");
  expect(view(store).description).not.toBeNull();
  expect(store.connectionOf("b")).toBe(b);
  await vi.advanceTimersByTimeAsync(1000);
  expect(view(store).status).toBe("ready");
  expect(factory.forHost("b")).toHaveLength(1);
  expect(factory.forHost("a")[0].sent.map(call => call.method)).toEqual(["host.hello", "auth.pair", "host.observe", "host.describe"]);
});
it("starts all saved servers once without switching the active server", async () => {
  saveHost(saved()); saveHost(saved("b"));
  const { store, factory } = setup(); store.start(); store.start(); await settle();
  expect(store.getState().hosts.map(host => host.status)).toEqual(["ready", "ready"]);
  expect(store.getState().activeHostId).toBe("b");
  expect(factory.sockets).toHaveLength(2);
  expect(factory.sockets.every(socket => socket.sent.some(call => call.method === "auth.resume"))).toBe(true);
});
it("4003 revokes only its server, clears its token and stops retrying", async () => {
  const { store, factory } = setup(); await pair(store); await pair(store, "b:4317");
  factory.forHost("a")[0].close(4003);
  expect(view(store).status).toBe("revoked");
  expect(view(store).error).toContain("已在服务器上被移除");
  expect(view(store, "b").status).toBe("ready");
  expect(readSavedHosts()?.hosts.map(host => host.token)).toEqual(["", "t1"]);
  await vi.advanceTimersByTimeAsync(60000); expect(factory.sockets).toHaveLength(2);
});
it("replaces a duplicate hostId in its original position and makes it active", async () => {
  const { store, factory } = setup(); await pair(store); await pair(store, "b:4317"); await pair(store);
  expect(store.getState().hosts.map(host => host.hostId)).toEqual(["a", "b"]);
  expect(readSavedHosts()?.hosts).toHaveLength(2);
  expect(store.getState().activeHostId).toBe("a");
  expect(factory.forHost("a")[0].readyState).toBe(3);
});
it("renames locally, selects a server, and falls back only when deleting the active server", async () => {
  const { store } = setup(); await pair(store); await pair(store, "b:4317");
  store.rename("a", " 工作机 "); store.setActive("a");
  expect(view(store).name).toBe("工作机"); expect(activeSavedHost()?.name).toBe("工作机");
  store.remove("b"); expect(store.getState().activeHostId).toBe("a");
  await pair(store, "b:4317"); store.remove("b");
  expect(store.getState().activeHostId).toBe("a");
  store.remove("a"); expect(store.getState().activeHostId).toBeNull(); expect(readSavedHosts()).toBeNull();
});
it("parses connection codes and rejects bad connection codes and manual pair codes before dialing", async () => {
  const { store, factory } = setup();
  await expect(store.pair({ connectionCode: "actspace://a:4317/K7QD-M2XP" }, "browser")).resolves.toBe("a");
  await expect(store.pair({ connectionCode: "actspace://a:99999/invalid" }, "browser")).rejects.toThrow("这不是连接码");
  await expect(store.pair({ address: "b:4317", code: "bad" }, "browser")).rejects.toThrow("配对码无效");
  expect(factory.sockets).toHaveLength(1);
});
it("rejects an SSH tunnel connection code without dialing", async () => {
  const { store, factory } = setup();
  await expect(store.pair({ connectionCode: "actspace+ssh://EV:4317/K7QD-M2XP" }, "browser")).rejects.toThrow("手机端不能用 SSH 隧道连接码");
  expect(factory.sockets).toHaveLength(0);
  expect(store.getState().hosts).toHaveLength(0);
});
it("reports invalid pairing without saving or retrying", async () => {
  const { store, factory } = setup({ pairCode: "ABCDEFGH" });
  await expect(pair(store)).rejects.toThrow("配对码无效或已过期");
  expect(readSavedHosts()).toBeNull(); await vi.advanceTimersByTimeAsync(60000); expect(factory.sockets).toHaveLength(1);
});
it("marks only an expired login unauthenticated and rejects a changed host identity", async () => {
  saveHost(saved()); saveHost(saved("b"));
  const { store } = setup({ resumeError: "UNAUTHENTICATED" }); store.start(); await settle();
  expect(view(store).status).toBe("unauthenticated"); expect(view(store).error).toBe("登录已失效，请重新配对"); expect(view(store, "b").status).toBe("ready");
  store.dispose(); localStorage.clear(); saveHost(saved());
  const other = setup({ hostId: "changed" }); other.store.start(); await settle();
  expect(view(other.store).status).toBe("failed");
});
it("backs off 1, 2, 4, 8, 16, 30 and then 30 seconds", async () => {
  saveHost(saved()); const { store, factory } = setup({ refuse: true }); store.start(); await settle();
  for (const delay of [...RECONNECT_DELAYS_MS, 30000]) {
    const count = factory.sockets.length;
    expect(view(store).retryAt).toBe(Date.now() + delay);
    await vi.advanceTimersByTimeAsync(delay - 1); expect(factory.sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1); expect(factory.sockets).toHaveLength(count + 1);
  }
});
it("4008 immediately obtains a new connection without backoff", async () => {
  const { store, factory } = setup(); await pair(store);
  const first = store.connectionOf("a"); factory.last().close(4008); await settle();
  expect(store.connectionOf("a")).not.toBe(first); expect(view(store).status).toBe("ready");
});
it("wakes reconnecting servers only when visible and probes silent connections", async () => {
  const { store, factory, events, hide } = setup(); await pair(store);
  factory.last().close(1006); hide(true); events.dispatchEvent(new Event("online")); await settle(); expect(factory.sockets).toHaveLength(1);
  hide(false); events.dispatchEvent(new Event("visibilitychange")); await settle(); expect(factory.sockets).toHaveLength(2);
  factory.options.set(urls.a, { hostId: "a", extra: request => request.method === "host.describe" ? new Promise(() => {}) : undefined });
  events.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(4000); expect(factory.sockets).toHaveLength(3);
});
it("times out socket opening after ten seconds and cancels it on removal", async () => {
  saveHost(saved()); const sockets: FakeSocket[] = [];
  const store = new HostsStore({ createSocket: url => { const socket = new FakeSocket(url, () => null); sockets.push(socket); return socket; } }); stores.push(store);
  store.start(); await vi.advanceTimersByTimeAsync(9999); expect(view(store).status).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1); expect(view(store).status).toBe("reconnecting"); expect(sockets[0].readyState).toBe(3);
  store.remove("a"); await vi.advanceTimersByTimeAsync(60000); expect(sockets).toHaveLength(1);
});
it("keeps maintenance connections and publishes hand role", async () => {
  const { store, factory } = setup({ role: "hand", state: "draining" }); await pair(store);
  expect(view(store)).toMatchObject({ role: "hand", maintenance: true, status: "ready" });
  factory.last().event("sub-host", { kind: "state", state: "ready" }); await settle(); expect(view(store).maintenance).toBe(false);
  store.reportError("a", new HostError("RECOVERY_BLOCKED", "blocked")); expect(view(store).maintenance).toBe(true);
});
const changed = (...changedNamespaces: string[]) => ({ kind: "settingsChanged", payload: { revision: "rev", changedNamespaces } });
it("picks up a newly configured model on the right server without restarting its session subscriptions", async () => {
  let configured = false;
  const { store, factory } = setup({ role: "hand", extra: request => {
    if (request.method === "host.describe" && configured) return { ...view(store).description, role: "agent", defaultModel: "demo/new" };
    if (request.method === "sessions.create") return { sessionId: "created", historyGeneration: 0 };
    if (request.method === "tasks.submit") return {};
  } });
  await pair(store); await pair(store, "b:4317");
  store.rename("a", "测试甲");
  const connection = store.connectionOf("a"), socket = factory.forHost("a")[0];
  socket.event("sub-host", { kind: "activity", sessionId: "running", running: true });
  socket.event("sub-host", changed("general")); await settle();
  expect(view(store).role).toBe("hand");
  expect(socket.sent.filter(call => call.method === "host.describe")).toHaveLength(1);
  configured = true;
  socket.event("sub-host", changed("models")); await settle();
  expect(view(store)).toMatchObject({ role: "agent", name: "测试甲", description: { defaultModel: "demo/new" } });
  expect(store.connectionOf("a")).toBe(connection);
  expect([...view(store).running]).toEqual(["running"]);
  expect(factory.forHost("b")[0].sent.filter(call => call.method === "host.describe")).toHaveLength(1);
  expect(await createSessionWithMessage(store, "a", "新消息")).toEqual({ ok: true, sessionId: "created" });
});
it("ignores stale model details and preserves the connection on a failed refresh", async () => {
  let release!: (value: unknown) => void, calls = 0;
  const { store, factory } = setup({ extra: request => {
    if (request.method !== "host.describe") return;
    calls++;
    if (calls === 2) return new Promise(resolve => { release = resolve; });
    if (calls === 3) return { ...view(store).description, role: "hand", models: [], defaultModel: undefined };
    if (calls === 4) throw new RpcFailure("INTERNAL");
  } });
  await pair(store);
  const previous = view(store).description;
  factory.last().event("sub-host", changed("models")); await settle();
  factory.last().event("sub-host", changed("models")); await settle();
  expect(view(store).role).toBe("hand");
  release(previous); await settle();
  factory.last().event("sub-host", changed("models")); await settle();
  expect(view(store)).toMatchObject({ role: "hand", status: "ready", description: { models: [] } });
  expect(await createSessionWithMessage(store, "a", "新消息")).toMatchObject({ ok: false, message: "这台服务器还没配置模型" });
});
it("aggregates approvals chronologically across servers, including timezone offsets, and removes settled requests", async () => {
  const newer = approval("new", "2026-12-02T03:00:00Z"), older = approval("old", "2026-12-02T10:00:00+08:00");
  const { store, factory } = setup(); await pair(store); await pair(store, "b:4317");
  factory.forHost("a")[0].event("sub-host", { kind: "approvals", sessionId: "same", requests: [newer] });
  factory.forHost("b")[0].event("sub-host", { kind: "approvals", sessionId: "same", requests: [older] });
  await settle();
  expect(store.getState().pendingApprovals.map(item => [item.hostId, item.request.requestId])).toEqual([["b", "old"], ["a", "new"]]);
  store.approvalDecided("b", "same", "old"); expect(store.getState().pendingApprovals).toHaveLength(1);
  factory.forHost("a")[0].event("sub-host", { kind: "approvals", sessionId: "same", requests: [] }); await settle(); expect(store.getState().pendingApprovals).toEqual([]);
});
it("replaces all approvals and running sessions on reconnect and applies buffered events after the snapshot", async () => {
  let snapshot: HostObserveSnapshot = { state: "ready", approvals: [approval("old", "2026-01-01")], running: ["old"] };
  let buffer = false;
  const { store, factory } = setup({ extra: (request, socket) => {
    if (request.method !== "host.observe") return;
    if (buffer) socket.event("sub-host", { kind: "approvals", sessionId: "same", requests: [approval("buffered", "2026-01-03")] });
    return { subscriptionId: "sub-host", snapshot };
  } });
  await pair(store); expect(store.getState().pendingApprovals[0].request.requestId).toBe("old");
  factory.last().close(1006); snapshot = { state: "ready", approvals: [], running: ["new"] }; buffer = true;
  await vi.advanceTimersByTimeAsync(1000);
  expect([...view(store).running]).toEqual(["new"]);
  expect(store.getState().pendingApprovals.map(item => item.request.requestId)).toEqual(["buffered"]);
});
it("disposes pending pairing sockets and does not install late results", async () => {
  let release!: (value: unknown) => void;
  const { store, factory } = setup({ extra: request => request.method === "host.describe" ? new Promise(resolve => { release = resolve; }) : undefined });
  const result = pair(store); const rejected = expect(result).rejects.toThrow(); await settle();
  store.dispose(); release({}); await rejected;
  expect(factory.last().readyState).toBe(3); expect(readSavedHosts()).toBeNull();
});
it("reports rate limiting with a readable Chinese reason", async () => {
  const { store } = setup({ extra: request => { if (request.method === "auth.pair") throw new RpcFailure("LIMIT_EXCEEDED"); } });
  await expect(pair(store)).rejects.toThrow("尝试太频繁，请一分钟后再试");
  expect(readSavedHosts()).toBeNull();
});
