// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import { RemoteHostRegistry } from "../remote-hosts/registry";

const tunnel = vi.hoisted(() => ({ opened: [] as { alias: string; port: number }[], localPort: 0 }));
vi.mock("../remote-hosts/ssh", () => ({
  openSshTunnel: async (alias: string, port: number) => { tunnel.opened.push({ alias, port }); return { port: tunnel.localPort, close: async () => undefined }; },
}));
vi.mock("electron", () => ({ safeStorage: { isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => "gnome_libsecret", encryptStringAsync: async (s: string) => Buffer.from(s), decryptStringAsync: async (b: Buffer) => ({ result: b.toString() }) } }));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { tunnel.opened.length = 0; for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "registry-ssh-"));
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(server, "listening");
  const paired: string[] = [];
  server.on("connection", socket => socket.on("message", bytes => {
    const { id, method, params } = JSON.parse(String(bytes));
    let result: unknown = {};
    if (method === "host.hello") result = { protocol: HOST_PROTOCOL, hostId: "host-ssh", epoch: "epoch" };
    if (method === "auth.pair") { paired.push(params.code); result = { hostId: "host-ssh", deviceId: "device-1", token: "token-1" }; }
    if (method === "host.describe") result = { hostName: "Ubuntu Dev", role: "hand" };
    socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  tunnel.localPort = (server.address() as { port: number }).port;
  const registry = new RemoteHostRegistry(root);
  cleanups.push(async () => { await registry.dispose(); for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); });
  return { registry, paired };
}

it("adds a server from an SSH tunnel code: tunnel to the alias and port, name is the alias, same pairing code", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode("actspace+ssh://EV:4317/k7qd-m2xp");
  expect(tunnel.opened).toEqual([{ alias: "EV", port: 4317 }]);
  expect(connection).toMatchObject({ name: "EV", state: "connected", endpoint: { kind: "ssh", alias: "EV", port: 4317 } });
  expect(f.paired).toEqual(["K7QDM2XP"]);
});

it("ignores 改用的地址 for an SSH code", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode("actspace+ssh://EV:4317/K7QD-M2XP", undefined, "203.0.113.9");
  expect(connection.endpoint).toEqual({ kind: "ssh", alias: "EV", port: 4317 });
});

it("rejects an SSH code whose alias is not valid without opening a tunnel", async () => {
  const f = await fixture();
  await expect(f.registry.addByCode("actspace+ssh://-bad:4317/K7QD-M2XP")).rejects.toThrow("Invalid connection code");
  expect(tunnel.opened).toEqual([]);
});

it.each(["actspace://10.0.0.5:4317/K7QD-M2XP", "actspace+ssh://EV:4317/K7QD-M2XP"])("uses the selected SSH alias for %s and ignores the address", async code => {
  const f = await fixture();
  const connection = await f.registry.addByCode(code, undefined, "invalid/address", "selected-box");
  expect(tunnel.opened).toEqual([{ alias: "selected-box", port: 4317 }]);
  expect(connection).toMatchObject({ name: "selected-box", state: "connected", endpoint: { kind: "ssh", alias: "selected-box", port: 4317 } });
  expect(f.paired).toEqual(["K7QDM2XP"]);
});

it.each(["-bad", "a b", "a/b", "*", "!box", "a".repeat(129)])("rejects invalid selected alias %s before opening a tunnel", async alias => {
  const registry = new RemoteHostRegistry("unused");
  await expect(registry.addByCode("actspace://10.0.0.5:4317/K7QD-M2XP", undefined, undefined, alias)).rejects.toThrow("Invalid connection code");
  expect(tunnel.opened).toEqual([]);
});
