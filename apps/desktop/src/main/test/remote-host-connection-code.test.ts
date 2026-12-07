// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import { RemoteHostRegistry, validateEndpoint } from "../remote-hosts/registry";
vi.mock("electron", () => ({ safeStorage: { isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => "gnome_libsecret", encryptStringAsync: async (s: string) => Buffer.from(s), decryptStringAsync: async (b: Buffer) => ({ result: b.toString() }) } }));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(hostName: string | null = "Ubuntu Dev") {
  const root = await mkdtemp(join(tmpdir(), "registry-code-"));
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" }); await once(server, "listening");
  const paired: string[] = [];
  server.on("connection", socket => socket.on("message", bytes => {
    const { id, method, params } = JSON.parse(String(bytes));
    let result: unknown = {};
    if (method === "host.hello") result = { protocol: HOST_PROTOCOL, hostId: "host-hand", epoch: "epoch" };
    if (method === "auth.pair") { paired.push(params.code); result = { hostId: "host-hand", deviceId: "device-1", token: "token-1" }; }
    if (method === "auth.resume") result = { hostId: "host-hand", deviceId: "device-1" };
    if (method === "host.describe") { if (hostName === null) { socket.send(JSON.stringify({ jsonrpc: "2.0", id, error: { message: "nope" } })); return; } result = { hostName, role: "hand" }; }
    socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  const registry = new RemoteHostRegistry(root);
  cleanups.push(async () => { await registry.dispose(); for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); });
  const port = (server.address() as { port: number }).port;
  return { registry, paired, port, root };
}

it("accepts ws:// endpoints with /rpc and still refuses credentials, queries, other paths and other schemes", () => {
  expect(() => validateEndpoint({ kind: "wss", url: "ws://192.168.1.20:4317/rpc" })).not.toThrow();
  expect(() => validateEndpoint({ kind: "wss", url: "wss://host.example/rpc" })).not.toThrow();
  for (const url of ["http://h:1/rpc", "ws://h:1/other", "ws://h:1/rpc?x=1", "ws://user:pw@h:1/rpc", "ws://h:1/rpc#frag"]) expect(() => validateEndpoint({ kind: "wss", url })).toThrow();
});

it("adds a server from a pasted connection code: address from the code, name from the server, prefix from the name", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode(`actspace://127.0.0.1:${f.port}/k7qd-m2xp`);
  expect(connection).toMatchObject({ hostId: "host-hand", name: "Ubuntu Dev", state: "connected", endpoint: { kind: "wss", url: `ws://127.0.0.1:${f.port}/rpc` } });
  expect(f.paired).toEqual(["K7QDM2XP"]);
  expect(f.registry.handPrefs()).toEqual([{ id: connection.id, hostId: "host-hand", prefix: "ubuntudev", handEnabled: undefined }]);
});

it("falls back to the address as the name when the server does not answer host.describe", async () => {
  const f = await fixture(null);
  const connection = await f.registry.addByCode(`actspace://127.0.0.1:${f.port}/K7QD-M2XP`);
  expect(connection.name).toBe("127.0.0.1");
});

it("uses 改用的地址 in place of the host in the code and keeps the port and the pairing code", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode(`actspace://10.0.0.5:${f.port}/K7QD-M2XP`, undefined, "127.0.0.1");
  expect(connection).toMatchObject({ state: "connected", endpoint: { kind: "wss", url: `ws://127.0.0.1:${f.port}/rpc` } });
  expect(f.paired).toEqual(["K7QDM2XP"]);
});

it("treats an empty 改用的地址 as the address in the code and rejects an address that is not a host", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode(`actspace://127.0.0.1:${f.port}/K7QD-M2XP`, undefined, "  ");
  expect(connection.endpoint).toEqual({ kind: "wss", url: `ws://127.0.0.1:${f.port}/rpc` });
  for (const bad of ["bad host/x", "127.0.0.1:4317"]) await expect(f.registry.addByCode(`actspace://127.0.0.1:${f.port}/K7QD-M2XP`, undefined, bad)).rejects.toThrow("Invalid connection code");
});

it("rejects text that is not a connection code without touching the network", async () => {
  const f = await fixture();
  for (const text of ["", "K7QD-M2XP", "https://h:1/K7QD-M2XP", `actspace://127.0.0.1:${f.port}/short`, "actspace://h:99999/K7QD-M2XP"]) await expect(f.registry.addByCode(text)).rejects.toThrow("Invalid connection code");
  expect(f.paired).toEqual([]);
});

it("keeps the prefix and the hand switch across a restart", async () => {
  const f = await fixture();
  const connection = await f.registry.addByCode(`actspace://127.0.0.1:${f.port}/K7QD-M2XP`);
  await f.registry.setHandEnabled(connection.id, false);
  await f.registry.dispose();
  const reopened = new RemoteHostRegistry(f.root);
  cleanups.push(() => reopened.dispose());
  await reopened.open();
  expect(reopened.handPrefs()).toEqual([{ id: connection.id, hostId: "host-hand", prefix: "ubuntudev", handEnabled: false }]);
});
