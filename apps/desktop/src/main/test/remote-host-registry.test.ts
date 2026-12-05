// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import { desktopPath } from "@actspace/shared";
import { HostCredentials } from "../remote-hosts/credentials";
import { safeStorage } from "electron";
import { RemoteHostRegistry } from "../remote-hosts/registry";
vi.mock("electron", () => ({ safeStorage: { isAsyncEncryptionAvailable: vi.fn(async () => true), getSelectedStorageBackend: () => "gnome_libsecret", encryptStringAsync: vi.fn(async (s: string) => Buffer.from(s)), decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false }) } }));
// Transport trust has separate TLS/SSH tests; exercise real RPC/auth ordering here.
vi.mock("ws", async importOriginal => {
  const actual = await importOriginal<typeof import("ws")>();
  return { ...actual, WebSocket: class extends actual.WebSocket {
    constructor(url: string, options: import("ws").ClientOptions) { super(url.replace("wss://", "ws://"), options); }
  } };
});
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockResolvedValue(true); vi.mocked(safeStorage.encryptStringAsync).mockImplementation(async s => Buffer.from(s)); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(blockMethod?: string) {
  vi.clearAllMocks();
  let releaseRpc = () => {};
  const root = await mkdtemp(join(tmpdir(), "registry-pair-"));
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(server, "listening");
  const consumed: string[] = [];
  server.on("connection", socket => socket.on("message", bytes => {
    const { id, method, params } = JSON.parse(String(bytes));
    let result: unknown = {};
    if (method === "host.hello") result = { protocol: HOST_PROTOCOL, hostId: "host-one", epoch: "epoch" };
    if (method === "auth.pair") {
      if (consumed.includes(params.code)) { socket.send(JSON.stringify({ jsonrpc: "2.0", id, error: { message: "Code consumed" } })); return; }
      consumed.push(params.code); result = { hostId: "host-one", deviceId: `device-${consumed.length}`, token: `token-${consumed.length}` };
    }
    if (method === blockMethod) { releaseRpc = () => socket.send(JSON.stringify({ jsonrpc: "2.0", id, result })); return; }
    socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  const registry = new RemoteHostRegistry(root);
  cleanups.push(async () => { await registry.dispose(); for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); });
  const port = (server.address() as { port: number }).port;
  const add = (code: string, alias = "127.0.0.1") => registry.add({ requestId: code, name: "Cloud", code, endpoint: { kind: "wss", url: `wss://${alias}:${port}/rpc` } });
  return { registry, consumed, add, root, server, releaseRpc: () => releaseRpc() };
}
it("rejects duplicate identity before consuming its code, leaving it usable after removal", async () => {
  const f = await fixture(); const first = await f.add("first");
  await expect(f.add("second", "localhost")).rejects.toThrow("already connected");
  expect(f.consumed).toEqual(["first"]);
  expect(f.registry.list()).toEqual([first]);
  await f.registry.remove(first.id);
  await expect(f.add("second")).resolves.toMatchObject({ hostId: "host-one", state: "connected" });
  expect(f.consumed).toEqual(["first", "second"]);
});
it("serializes concurrent adds so only one pairing device is created", async () => {
  const f = await fixture();
  const results = await Promise.allSettled([f.add("first"), f.add("second")]);
  expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(f.consumed).toHaveLength(1); expect(f.registry.list()).toHaveLength(1);
});

it("reports actual pairing stages before committing the connection", async () => {
  const f = await fixture(); const stages: string[] = [];
  f.registry.subscribePairing(progress => stages.push(`${progress.stage}:${progress.state}`));
  await f.registry.add({ requestId: "pair-1", name: "Cloud", code: "first", endpoint: { kind: "wss", url: "wss://127.0.0.1:1/rpc" } }).catch(() => undefined);
  expect(stages[0]).toBe("connect:running");
  expect(stages.at(-1)).toBe("connect:failed");
  stages.length = 0;
  await f.add("second");
  expect(stages).toEqual(["connect:running", "authenticate:running", "credentials:running", "verify:running", "verify:completed"]);
});
it("cancels a pending keychain request and discards its late result, allowing another add", async () => {
  const f = await fixture(); let release!: (value: boolean) => void;
  vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const progress: string[] = []; f.registry.subscribePairing(p => progress.push(p.stage));
  const blocked = f.add("first"); const rejected = expect(blocked).rejects.toThrow(/已取消.*连接码已经用掉/);
  await vi.waitFor(() => expect(progress).toContain("credentials"));
  await f.registry.cancelPairing("first");
  await rejected;
  expect(f.registry.list()).toEqual([]);
  await expect(readFile(desktopPath(f.root, "remoteHosts"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(desktopPath(f.root, "remoteHostCredentials"))).rejects.toMatchObject({ code: "ENOENT" });
  await f.add("second");
  release(true);
  await new Promise(resolve => setImmediate(resolve));
  expect(f.registry.list()).toHaveLength(1);
  expect(vi.mocked(safeStorage.encryptStringAsync)).toHaveBeenCalledTimes(1);
});
it("fails a keychain wait at the overall 60 second deadline without saving a connection", async () => {
  const f = await fixture(); vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockImplementationOnce(() => new Promise(() => {}));
  const progress: string[] = []; f.registry.subscribePairing(p => progress.push(p.stage));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const pending = f.add("first"); const rejected = expect(pending).rejects.toThrow(/60 秒.*钥匙串.*连接码已经用掉/);
  await vi.waitFor(() => expect(progress).toContain("credentials"));
  await vi.advanceTimersByTimeAsync(60_000); await rejected;
  expect(f.registry.list()).toEqual([]);
});

it("does not write either file before server verification, and closes its socket on cancel", async () => {
  const f = await fixture("host.observe"); const progress: string[] = [];
  f.registry.subscribePairing(p => progress.push(p.stage));
  const pending = f.add("verify-cancel"); const rejected = expect(pending).rejects.toThrow("已取消");
  await vi.waitFor(() => expect(progress).toContain("verify"));
  await expect(readFile(desktopPath(f.root, "remoteHosts"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(desktopPath(f.root, "remoteHostCredentials"))).rejects.toMatchObject({ code: "ENOENT" });
  await f.registry.cancelPairing("verify-cancel"); await rejected;
  await vi.waitFor(() => expect(f.server.clients.size).toBe(0));
  expect(f.registry.list()).toEqual([]);
});
it("cancels a queued add without consuming its code or releasing another active add", async () => {
  const f = await fixture(); vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockImplementationOnce(() => new Promise(() => {}));
  const first = f.add("first"); const firstRejected = expect(first).rejects.toThrow("已取消");
  await vi.waitFor(() => expect(f.consumed).toEqual(["first"]));
  const queued = f.add("queued"); const queuedRejected = expect(queued).rejects.toThrow("已取消");
  await f.registry.cancelPairing("queued"); await queuedRejected;
  const last = f.add("last");
  await new Promise(resolve => setImmediate(resolve)); expect(f.consumed).toEqual(["first"]);
  await f.registry.cancelPairing("first"); await firstRejected;
  await last; expect(f.consumed).toEqual(["first", "last"]);
});

it("rolls back a cancellation arriving after credentials reached disk but before the connection was saved", async () => {
  const f = await fixture(); let release!: () => void; let committed = false;
  const original = HostCredentials.prototype.commit;
  vi.spyOn(HostCredentials.prototype, "commit").mockImplementationOnce(async function (this: HostCredentials, ...args) {
    await original.apply(this, args); committed = true;
    await new Promise<void>(resolve => { release = resolve; });
  });
  const pending = f.add("commit-cancel"); const rejected = expect(pending).rejects.toThrow("已取消");
  await vi.waitFor(() => expect(committed).toBe(true));
  expect(f.registry.list()).toEqual([]);
  const cancelled = f.registry.cancelPairing("commit-cancel"); release();
  await cancelled; await rejected;
  expect(JSON.parse(await readFile(desktopPath(f.root, "remoteHostCredentials"), "utf8"))).toEqual({});
  await expect(readFile(desktopPath(f.root, "remoteHosts"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("discards late ciphertext when encryption itself is waiting for system authorization", async () => {
  const f = await fixture(); let release!: (value: Buffer) => void;
  vi.mocked(safeStorage.encryptStringAsync).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = f.add("encrypt-cancel"); const rejected = expect(pending).rejects.toThrow("已取消");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  await f.registry.cancelPairing("encrypt-cancel"); await rejected;
  release(Buffer.from("old-ciphertext")); await new Promise(resolve => setImmediate(resolve));
  await expect(readFile(desktopPath(f.root, "remoteHostCredentials"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("cancels waiting for the credential writer without a late write", async () => {
  const f = await fixture(); const store = new HostCredentials(desktopPath(f.root, "remoteHostCredentials"));
  let release!: (value: boolean) => void;
  vi.mocked(safeStorage.isAsyncEncryptionAvailable).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const previous = store.set("other-host", "other-token");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  const controller = new AbortController(); let stopped = false;
  const queued = store.commit("cancelled-host", "ciphertext", controller.signal).catch(error => { stopped = true; throw error; });
  const rejected = expect(queued).rejects.toThrow("cancelled");
  controller.abort(new Error("cancelled"));
  await new Promise(resolve => setImmediate(resolve));
  const cancelledBeforeRelease = stopped;
  release(true); await previous; await rejected;
  expect(cancelledBeforeRelease).toBe(true);
  expect(JSON.parse(await readFile(desktopPath(f.root, "remoteHostCredentials"), "utf8"))).toEqual({ "other-host": Buffer.from("other-token").toString("base64") });
});
