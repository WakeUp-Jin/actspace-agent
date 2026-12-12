import { expect, it, vi, afterEach } from "vitest";
import { desktopBridgeContract as contract, desktopBridgeRoutes } from "@actspace/shared/desktop-bridge";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { registerFixedRendererIpc } from "../remote-hosts/desktop-adapter";
import { DesktopRpc } from "../service";
import { ClientSettings } from "../client-settings";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const { handlers, listeners, showMessageBox } = vi.hoisted(() => ({ handlers: new Map(), listeners: new Map(), showMessageBox: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: {
  handle: (key, fn) => { if (handlers.has(key)) throw Error(key); handlers.set(key, fn); },
  on: (key, fn) => listeners.set(key, fn),
  removeHandler: key => handlers.delete(key), removeListener: key => listeners.delete(key),
}, dialog: { showMessageBox }, Menu: {}, nativeImage: {}, nativeTheme: {}, shell: {}, app: {} }));
afterEach(() => { handlers.clear(); listeners.clear(); });
function setup() {
  const send = vi.fn();
  const webContents = { mainFrame: {}, send };
  const window = { isDestroyed: () => false, webContents, reload: vi.fn() };
  const hello = { state: "ready", epoch: "e" };
  const call = vi.fn(async (method, input) => {
    if (method === "hosts.list") return [];
    if (method === "host.observe") return { subscriptionId: "global", snapshot: { approvals: [] } };
    if (method === "agents.list" || method === "agents.watch") return { ok: true, value: [{ id: "agt_main" }, { id: "agt_1" }] };
    if (method === "hosts.call" && input.method === "settings.getV4") return { revision: "remote" };
    if (method === "hosts.call" && input.method === "sessions.create") return { sessionId: "s" };
    if (method === "hosts.call" && input.method === "sessions.page") return { sessionId: "s", snapshot: { sessionId: "s", sessionGrants: [] }, projection: {}, window: { events: [] } };
    return null;
  });
  const ipc = registerFixedRendererIpc({ rpc: new DesktopRpc({ call }), settings: { subscribeV4Changes: () => () => {} },
    hello: () => hello, speech: { stop: vi.fn() }, getMainWindow: () => window, roots: {} });
  const invoke = (spec, input?) => handlers.get(spec.channel)({ sender: webContents, senderFrame: webContents.mainFrame }, input);
  return { ipc, window, hello, call, send, invoke };
}

it("registers every main route except separately owned resource monitor channels", () => {
  const { ipc } = setup();
  for (const [key, route] of Object.entries(desktopBridgeRoutes)) {
    const [domain, name] = key.split(".");
    const spec = contract[domain][name];
    if (route.kind === "preload" || spec.kind === "event" || domain === "resourceMonitor") continue;
    expect((spec.kind === "send" ? listeners : handlers).has(spec.channel), key).toBe(true);
  }
  ipc.dispose();
  expect(handlers.size).toBe(0);
});
it("filters agt_main on both roster snapshots and changes, resubscribes and reloads on restart", async () => {
  const { ipc, hello, call, window, send, invoke } = setup();
  await ipc.connected(hello);
  expect((await invoke(contract.agents.list)).value).toEqual([{ id: "agt_1" }]);
  expect((await invoke(contract.agents.watch, true)).value).toEqual([{ id: "agt_1" }]);
  send.mockClear();
  const remove = agentId => ipc.event({ subscriptionId: "global", value: { kind: "agentsChanged", payload: { type: "change", change: { type: "removed", agentId } } } });
  remove("agt_main");
  expect(send).not.toHaveBeenCalled();
  remove("agt_1");
  expect(send).toHaveBeenCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.agentsChanged, expect.objectContaining({ type: "change" }));
  await invoke(contract.app.relaunch);
  expect(call).toHaveBeenLastCalledWith("host.restart", { epoch: "e" });
  ipc.disconnected();
  await ipc.connected({ ...hello, epoch: "next" });
  expect(call).toHaveBeenLastCalledWith("agents.watch", { enabled: true });
  expect(window.reload).toHaveBeenCalledTimes(1);
  ipc.dispose();
});
it.each([0, 1, 2])("routes blocked recovery choice %i with the observed revision", async response => {
  const { ipc, hello, call } = setup();
  hello.state = "blocked";
  call.mockResolvedValueOnce({ revision: "current", failure: { pluginId: "broken", message: "broken" }, lastGoodRevision: "previous" });
  showMessageBox.mockResolvedValueOnce({ response });
  await ipc.connected(hello);
  await new Promise(resolve => setImmediate(resolve));
  expect(call.mock.calls).toEqual([
    ["recovery.status", {}],
    ...(response ? [
      response === 1 ? ["recovery.disable", { pluginId: "broken", expectedRevision: "current" }] : ["recovery.rollback", { expectedRevision: "current" }],
      ["host.restart", { epoch: "e" }],
    ] : []),
  ]);
  ipc.dispose();
});
it("keeps explicit instance IDs and translates only the matching server agent", async () => {
  const { invoke, ipc, call } = setup();
  for (const agentId of ["agt_1", "agt_srv_h"]) {
    await invoke(contract.sessions.create, { hostId: "h", agentId });
    expect(call).toHaveBeenCalledWith("hosts.call", { hostId: "h", method: "sessions.create", params: { agentId: agentId === "agt_1" ? agentId : "agt_main" } });
  }
  ipc.dispose();
});
it("uses remote revision but submits the selected connection to the local service", async () => {
  const { invoke, ipc, call } = setup();
  const input = { hostId: "h", requestId: "r1", source: null };
  await invoke(contract.hosts.setModel, input);
  expect(call.mock.calls).toEqual([["hosts.call", { hostId: "h", method: "settings.getV4", params: {} }],
    ["modelConnections.applyRemote", { ...input, expectedRevision: "remote" }]]);
  ipc.dispose();
});

it("saves a mixed settings change once at each owner and detects a stale composite revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "desktop-settings-"));
  try {
    const snapshot = { revision: "s1", settings: { general: {}, tools: {} } };
    const call = vi.fn(async method => method === "settings.getV4" ? snapshot : { ok: true, snapshot });
    const settings = new ClientSettings(root, new DesktopRpc({ call }), () => false);
    await settings.load();
    const input = { namespace: "tools", expectedRevision: (await settings.get()).revision, patch: { showFileChangeStats: false, plugins: { example: true } } };
    expect(await settings.update(input)).toMatchObject({ ok: true, snapshot: { settings: { tools: { showFileChangeStats: false } } } });
    expect(call).toHaveBeenCalledWith("settings.updateV4", { namespace: "tools", patch: { plugins: { example: true } }, expectedRevision: "s1" });
    const saved = JSON.parse(await readFile(settings.path, "utf8"));
    expect(saved.settings.tools).toEqual({ showFileChangeStats: false });
    expect(await settings.update(input)).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(call.mock.calls.filter(([m]) => m === "settings.updateV4")).toHaveLength(1);
    saved.settings.tools.plugins = { example: false };
    await writeFile(settings.path, JSON.stringify(saved));
    await expect(settings.load()).rejects.toThrow("客户端设置字段无效");
    expect((await settings.get()).settings.tools).toEqual({ showFileChangeStats: false });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("projects remote host upload receipts to the original composer session and releases only its generation", async () => {
  const { remoteSessionKey } = await import("../remote-hosts/session-router");
  const { HOST_IPC } = await import("@actspace/shared/host-protocol");
  const { ipc, hello, call, send } = setup();
  const position = { epoch: "e", sourceHostId: "h", sourceEpoch: "r", subscriptionId: "host-h", generation: 9 };
  await ipc.connected(hello);
  call.mockImplementationOnce(async () => ({ ...position, snapshot: { approvals: [] } }));
  const publish = value => ipc.event({ subscriptionId: "global", value });
  publish({ kind: "hostsChanged", payload: [{ hostId: "h", state: "connected" }] });
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith("hosts.call", { hostId: "h", method: "host.observe", params: {} }));
  await new Promise(resolve => setImmediate(resolve));
  const payload = { sessionId: "s", bytes: 41, total: 41, submissionId: "submit", state: "finished" };
  publish({ kind: "hostEvent", payload: { hostId: "h", event: { ...position, value: { kind: "hostUploadProgress", payload } } } });
  expect(send).toHaveBeenCalledWith(HOST_IPC.uploadProgress, { ...payload, sessionId: remoteSessionKey({ hostId: "h", sessionId: "s" }) });
  publish({ kind: "hostsChanged", payload: [] });
  expect(call).toHaveBeenCalledWith("hosts.call", { hostId: "h", method: "host.unobserve", params: { subscriptionId: "host-h", generation: 9 } });
  ipc.dispose();
});
