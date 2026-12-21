import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { StartupCleanupError } from "@actspace/cordis-adapter";
import { homePath, type ComputerUseSystemPermission } from "@actspace/shared";
import { withOfflineSettings } from "../model-command.js";
import { bootstrapHost } from "../bootstrap.js";
import { HostAdmin, requestHostAdmin } from "../admin.js";
import { HostAuth } from "../auth.js";
import { HostUploads } from "../uploads.js";
import { HostGateway } from "../server.js";
import type { HostRuntime } from "../lifecycle.js";
import type { HostConfig } from "../config.js";
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function config(): Promise<HostConfig> {
  const root = await mkdtemp(join(tmpdir(), "host-bootstrap-")); roots.push(root);
  return { schemaVersion: 1, dataRoot: root, listen: { address: "127.0.0.1", port: 0 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: root }], providers: [], defaultModel: "mock" };
}
function runtime() {
  const stopTasks = vi.fn(), stopProjection = vi.fn();
  const r: HostRuntime = { application: { listSessions: async () => [], subscribeSessionProjection: () => stopProjection } as unknown as HostRuntime["application"], beginDrain: vi.fn(), waitForOwnedRuns: async () => {}, backgroundTask: async () => false, activeSubagents: () => 0, recovery: () => ({ blocked: "", instances: [{}] }), subscribeTasks: () => stopTasks, shutdown: vi.fn(async () => {}) };
  return { r, stopTasks, stopProjection };
}
it.each(["auth", "uploads", "runtime", "subscription", "pins", "listen"])("cleans acquired resources when %s startup fails", async stage => {
  const cfg = await config(), { r, stopTasks, stopProjection } = runtime();
  const failure = new Error(`${stage} failure`);
  const close = vi.spyOn(HostGateway.prototype, "close");
  if (stage === "auth") vi.spyOn(HostAuth.prototype, "open").mockRejectedValue(failure);
  if (stage === "uploads") vi.spyOn(HostUploads.prototype, "cleanup").mockRejectedValue(failure);
  if (stage === "subscription") vi.spyOn(r.application, "subscribeSessionProjection").mockImplementation(() => { throw failure; });
  if (stage === "pins") vi.spyOn(HostUploads.prototype, "reconcilePins").mockRejectedValue(failure);
  if (stage === "listen") vi.spyOn(HostGateway.prototype, "listen").mockRejectedValue(failure);
  const startup = bootstrapHost(cfg, { log: () => {}, bootRuntime: async () => { if (stage === "runtime") throw failure; return r; } });
  if (stage === "auth" || stage === "listen") await expect(startup).rejects.toBe(failure);
  else {
    const host = await startup;
    expect(host.state()).toBe("blocked");
    if (stage === "subscription" || stage === "pins") expect(r.shutdown).toHaveBeenCalledTimes(1);
    await host.stop();
  }
  if (["subscription", "pins", "listen"].includes(stage)) {
    expect(r.shutdown).toHaveBeenCalledTimes(1);
    expect(stopTasks).toHaveBeenCalledTimes(1);
  }
  if (["pins", "listen"].includes(stage)) expect(stopProjection).toHaveBeenCalledTimes(1);
  if (stage !== "auth") expect(close).toHaveBeenCalledTimes(1);
  const next = new HostAdmin(cfg.dataRoot, async () => ({}));
  await next.open(); await next.close();
});
it.each(["host", "command"])("keeps the writer lease after failed startup cleanup before %s owns a runtime", async launch => {
  const cfg = await config();
  const failure = new StartupCleanupError(new Error("recover"), [new Error("dispose")]);
  const fail = async () => { throw failure; };
  const start = launch === "command" ? withOfflineSettings(cfg.dataRoot, fail)
    : bootstrapHost(cfg, { log() {}, bootRuntime: fail });
  await expect(start).rejects.toBe(failure);
  const next = new HostAdmin(cfg.dataRoot, async () => ({}));
  await expect(next.open()).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
});

it("keeps the original startup error when Runtime cleanup also fails", async () => {
  const cfg = await config(), { r } = runtime();
  const failure = new Error("listen"), cleanup = new Error("cleanup");
  vi.spyOn(HostGateway.prototype, "listen").mockRejectedValue(failure);
  r.shutdown = vi.fn(async () => { throw cleanup; });
  await expect(bootstrapHost(cfg, { log: () => {}, bootRuntime: async () => r })).rejects.toMatchObject({ cause: failure, errors: [failure, { errors: [{ errors: [cleanup] }] }] });
});
it("does not return internal recovery errors through the admin status or logs", async () => {
  const cfg = await config(), { r } = runtime(), log = vi.fn();
  r.recovery = () => ({ blocked: "synthetic-private-marker", instances: [] });
  const host = await bootstrapHost(cfg, { log, bootRuntime: async () => r });
  try {
    const status = await requestHostAdmin(cfg.dataRoot, "status");
    expect(status).toMatchObject({ state: "blocked", diagnostics: [{ component: "harness-recovery" }] });
    expect(JSON.stringify([status, log.mock.calls])).not.toContain("synthetic-private-marker");
  } finally { await host.stop(); }
});
it("serves maintenance diagnostics and releases subscriptions and locks on stop", async () => {
  const cfg = await config(), { r, stopTasks, stopProjection } = runtime();
  const host = await bootstrapHost(cfg, { log: () => {}, bootRuntime: async () => r });
  expect(host.port).toBeGreaterThan(0);
  try {
    expect(await requestHostAdmin(cfg.dataRoot, "status")).toMatchObject({ state: "ready", waiting: [], diagnostics: [] });
  } finally { await host.stop(); }
  await host.stop();
  expect(r.shutdown).toHaveBeenCalledTimes(1);
  expect(stopTasks).toHaveBeenCalledTimes(1);
  expect(stopProjection).toHaveBeenCalledTimes(1);
  const next = new HostAdmin(cfg.dataRoot, async () => ({})); await next.open(); await next.close();
});
it("publishes Session run activity on the host topic and in the host.observe snapshot", async () => {
  const cfg = await config(), { r } = runtime();
  let tasks: ((snapshot: unknown) => void) | undefined;
  r.subscribeTasks = listener => { tasks = listener as (snapshot: unknown) => void; return () => {}; };
  const host = await bootstrapHost(cfg, { log: () => {}, bootRuntime: async () => r });
  const { default: WebSocket } = await import("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}/rpc`);
  try {
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const events: any[] = [];
    let id = 0;
    const call = (method: string, params: unknown = {}) => new Promise<any>(resolve => {
      const current = ++id;
      const listener = (data: Buffer) => { const reply = JSON.parse(data.toString()); if (reply.id === current) { ws.off("message", listener); resolve(reply.result); } };
      ws.on("message", listener); ws.send(JSON.stringify({ jsonrpc: "2.0", id: current, method, params }));
    });
    let subscriptionId = "";
    ws.on("message", (data: Buffer) => { const item = JSON.parse(data.toString()); if (item.method === "host.event" && item.params.subscriptionId === subscriptionId) events.push(item.params.value); });
    await call("host.hello", { protocol: "actspace-host/2", programVersion: "test", capabilities: {} });
    await call("auth.pair", { code: (await host.auth.createPairCode()).code, name: "web" });
    const observed = await call("host.observe");
    subscriptionId = observed.subscriptionId;
    expect(observed.snapshot.running).toEqual([]);
    const snapshot = (state: string) => ({ sessionId: "s1", revision: 1, paused: false, tasks: [], queue: [], runs: [{ runId: "r1", taskId: "t1", harness: {}, configuration: {}, state, result: null }] });
    tasks!(snapshot("running")); tasks!(snapshot("running"));
    expect((await call("host.observe")).snapshot.running).toEqual(["s1"]);
    tasks!(snapshot("completed"));
    await vi.waitFor(() => expect(events.filter(value => value.kind === "activity")).toEqual([
      { kind: "activity", sessionId: "s1", running: true }, { kind: "activity", sessionId: "s1", running: false },
    ]));
  } finally { ws.close(); await host.stop(); }
});

it("runs a Host with no model as a hand: describes itself so, tells the device when the tool list changes, and reports device connections to the hand", async () => {
  const cfg = await config(), { r } = runtime();
  delete (cfg as { defaultModel?: string }).defaultModel;
  let changed: (digest: string) => void = () => {};
  const hand = {
    tools: async () => ({ tools: [], digest: "d1", sandbox: false, workspaceRoot: cfg.workspaces[0]!.path }),
    evaluate: vi.fn(), call: vi.fn(), cancel: vi.fn(), result: vi.fn(), isHandSession: () => false,
    onToolsChanged: (listener: (digest: string) => void) => { changed = listener; return () => {}; },
    deviceConnected: vi.fn(), deviceDisconnected: vi.fn(),
  };
  (r as { hand?: unknown }).hand = hand;
  const host = await bootstrapHost(cfg, { log: () => {}, bootRuntime: async () => r });
  const { default: WebSocket } = await import("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}/rpc`);
  try {
    await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const events: any[] = [];
    let id = 0, subscriptionId = "";
    const call = (method: string, params: unknown = {}) => new Promise<any>((resolve, reject) => {
      const current = ++id;
      const listener = (data: Buffer) => { const reply = JSON.parse(data.toString()); if (reply.id === current) { ws.off("message", listener); reply.error ? reject(new Error(reply.error.message)) : resolve(reply.result); } };
      ws.on("message", listener); ws.send(JSON.stringify({ jsonrpc: "2.0", id: current, method, params }));
    });
    ws.on("message", (data: Buffer) => { const item = JSON.parse(data.toString()); if (item.method === "host.event" && item.params.subscriptionId === subscriptionId) events.push(item.params.value); });
    await call("host.hello", { protocol: "actspace-host/2", programVersion: "test", capabilities: {} });
    await call("auth.pair", { code: (await host.auth.createPairCode()).code, name: "desktop" });
    expect(hand.deviceConnected).toHaveBeenCalledTimes(1);
    expect(await call("host.describe")).toMatchObject({ role: "hand", models: [], capabilities: { hand: true, panels: true } });
    expect(await call("hand.tools")).toMatchObject({ digest: "d1" });
    await expect(call("sessions.create", { workspaceId: "main" })).rejects.toThrow("NO_MODEL_CONFIGURED");
    subscriptionId = (await call("host.observe")).subscriptionId;
    changed("d2");
    await vi.waitFor(() => expect(events).toContainEqual({ kind: "hand-tools-changed", digest: "d2" }));
  } finally { ws.close(); }
  await vi.waitFor(() => expect(hand.deviceDisconnected).toHaveBeenCalledTimes(1));
  await host.stop();
});
async function connect(port: number) {
  const { default: WebSocket } = await import("ws");
  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`);
  await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  let next = 0;
  const call = (method: string, params: unknown = {}, route?: { targetHostId?: string; forwarded?: true }) => new Promise<any>((resolve, reject) => {
    const id = ++next;
    const listener = (data: Buffer) => {
      const reply = JSON.parse(data.toString());
      if (reply.id !== id) return;
      ws.off("message", listener);
      if (reply.error) reject(Object.assign(new Error(reply.error.message), reply.error.data)); else resolve(reply.result);
    };
    ws.on("message", listener); ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params, ...route }));
  });
  const hello = await call("host.hello", { protocol: "actspace-host/2", programVersion: "another-version", capabilities: {} });
  return { call, hello, ws };
}
const localToken = "a".repeat(48);
it("allows local permission setup before restart, activates control only after restart and resets grants even while disabled", async () => {
  const cfg = await config();
  const { ApplicationGrants } = await import("../computer-use-applications.js");
  const id = "a".repeat(64);
  const saved = async () => JSON.parse(await readFile(homePath(cfg.dataRoot, "computerUseApplications"), "utf8")).applications;
  const allowed = { accessibility: false, screenRecording: false };
  const permissions = vi.fn(async (request?: ComputerUseSystemPermission) => {
    if (request) allowed[request] = true;
    return { ...allowed };
  });
  const createComputerUseProvider = vi.fn(async () => ({ permissions, select: vi.fn() }));
  const start = async () => {
    const host = await bootstrapHost(cfg, { launch: "desktop", localToken, mock: true, log() {},
      createComputerUseProvider, bootRuntime: async () => runtime().r });
    const { call, hello, ws } = await connect(host.port);
    const enable = async (enabled: boolean) => {
      expect(await call("settings.updateV4", { namespace: "tools", expectedRevision: (await call("settings.getV4")).revision,
        patch: { plugins: { "computer-use": enabled } } })).toMatchObject({ ok: true });
    };
    return { call, hello, enable, close: async () => { ws.close(); await host.stop(); } };
  };
  const setup = await start();
  try {
    expect(setup.hello.capabilities).toMatchObject({ "computerUse.permissions": 1, "computerUse.resetApplications": 1 });
    expect(setup.hello.capabilities["computerUse.select"]).toBeUndefined();
    expect(setup.hello.capabilities["computerUse.applicationRequest"]).toBeUndefined();
    expect(setup.hello.capabilities["computerUse.decideApplication"]).toBeUndefined();
    await setup.call("auth.local", { token: localToken });
    await expect(setup.call("computerUse.permissions")).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(await setup.call("computerUse.resetApplications")).toEqual({ ok: true });
    await setup.enable(true);
    expect(createComputerUseProvider).not.toHaveBeenCalled();
    expect(await setup.call("computerUse.permissions")).toEqual({ accessibility: false, screenRecording: false });
    expect(await setup.call("computerUse.permissions", { request: "accessibility" })).toEqual({ accessibility: true, screenRecording: false });
    expect(await setup.call("computerUse.permissions", { request: "screenRecording" })).toEqual({ accessibility: true, screenRecording: true });
    expect(createComputerUseProvider).toHaveBeenCalledOnce();
    await expect(setup.call("computerUse.getState", { sessionId: "s" })).rejects.toMatchObject({ kind: "MISSING_CAPABILITY" });
    await expect(setup.call("computerUse.permissions", { request: "both" })).rejects.toThrow("Invalid permission request");
    await expect(setup.call("computerUse.resetApplications", { application: id })).rejects.toThrow("Invalid reset request");
  } finally { await setup.close(); }
  await new ApplicationGrants(cfg.dataRoot).remember(id);
  const active = await start();
  try {
    expect(active.hello.capabilities["computerUse.select"]).toBe(1);
    await active.call("auth.local", { token: localToken });
    expect(await active.call("computerUse.getState", { sessionId: "s" })).toMatchObject({ status: "idle" });
    expect(await active.call("computerUse.permissions")).toEqual({ accessibility: true, screenRecording: true });
    const stale = { sessionId: "s", requestId: "expired" };
    expect(await active.call("computerUse.applicationRequest", stale)).toBeNull();
    await expect(active.call("computerUse.decideApplication", { ...stale, decision: "always" })).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(await saved()).toEqual([id]);
    expect(await active.call("computerUse.resetApplications")).toEqual({ ok: true });
    expect(await saved()).toEqual([]);
    await active.enable(false);
    await expect(active.call("computerUse.permissions", { request: "accessibility" })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(permissions).toHaveBeenCalledTimes(4);
    expect(await active.call("computerUse.getState", { sessionId: "s" })).toEqual({ status: "unavailable", reason: "disabled" });
    expect(await active.call("computerUse.resetApplications")).toEqual({ ok: true });
    expect(await saved()).toEqual([]);
  } finally { await active.close(); }
}, 60_000);

it("lets only the local desktop change cursor feedback, without restarting the provider or changing plugin activation", async () => {
  const cfg = await config(), { r } = runtime();
  const { ServiceSettings } = await import("@actspace/settings");
  const seed = await ServiceSettings.open(await realpath(cfg.dataRoot), async () => {});
  try {
    await seed.update({ namespace: "tools", patch: { plugins: { "computer-use": true } }, expectedRevision: seed.revision });
  } finally { await seed.dispose(); }
  const createProvider = vi.fn(async (_visualCursor: () => boolean) => ({ select: vi.fn() }));
  const host = await bootstrapHost(cfg, { launch: "desktop", localToken, mock: true, log() {},
    createComputerUseProvider: createProvider, bootRuntime: async () => r });
  const desktop = await connect(host.port);
  try {
    await desktop.call("auth.local", { token: localToken });
    const [visible] = createProvider.mock.calls[0]!;
    expect(visible()).toBe(true);
    expect(await desktop.call("settings.updateV4", {
      namespace: "tools", expectedRevision: (await desktop.call("settings.getV4")).revision, patch: { computerUseVisualCursor: false },
    })).toMatchObject({ ok: true });
    expect(visible()).toBe(false);
    expect((await desktop.call("settings.getV4")).settings.tools.plugins).toEqual({ "computer-use": true });
    expect(createProvider).toHaveBeenCalledOnce();
    expect(r.shutdown).not.toHaveBeenCalled();
  } finally { desktop.ws.close(); await host.stop(); }
});

it("allows paired clients to echo cursor feedback in tools snapshots but never change it", async () => {
  const cfg = await config(), { r } = runtime();
  const host = await bootstrapHost(cfg, { log() {}, bootRuntime: async () => r });
  const { call, ws } = await connect(host.port);
  try {
    await call("auth.pair", { code: (await host.auth.createPairCode()).code, name: "web" });
    const change = async (patch: object) => call("settings.updateV4", {
      namespace: "tools", expectedRevision: (await call("settings.getV4")).revision, patch,
    });
    await expect(change({ computerUseVisualCursor: false })).rejects.toThrow("Invalid settings change");
    expect(await change({ computerUseVisualCursor: true, bash: { alwaysAsk: true } })).toMatchObject({ ok: true });
    expect((await call("settings.getV4")).settings.tools).toMatchObject({ computerUseVisualCursor: true, bash: { alwaysAsk: true } });
  } finally { ws.close(); await host.stop(); }
});

it("starts catalog sync on desktop and releases outstanding downloads on stop", async () => {
  const cfg = await config(), { r } = runtime();
  const signals: AbortSignal[] = [];
  const download = vi.spyOn(globalThis, "fetch").mockImplementation((_, options) => new Promise((_, reject) => {
    const signal = options!.signal!;
    signals.push(signal);
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const host = await bootstrapHost(cfg, { launch: "desktop", localToken, log() {}, bootRuntime: async () => r });
  try {
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(2));
    expect(signals.every(signal => !signal.aborted)).toBe(true);
  } finally { await host.stop(); }
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

it("keeps a recovery-only gateway after unloading business resources, supports disabling, rollback and restart", async () => {
  const cfg = await config(), { r } = runtime();
  const good = await bootstrapHost(cfg, { log() {}, bootRuntime: async () => r });
  await good.stop();
  const stopped = vi.fn();
  const log = vi.fn();
  const host = await bootstrapHost(cfg, { launch: "desktop", mock: true, localToken, log, onStopped: stopped, programVersion: "fixture-server-73",
    plugins: store => [{ id: "fixture", scope: "global", directory: "test", loaded: false, enabled: store.current.tools.plugins?.fixture !== false,
      title: "fixture", description: "test", canDisable: true }],
    bootRuntime: async () => { throw Object.assign(new Error("sensitive"), { pluginId: "fixture" }); } });
  const { call, hello, ws } = await connect(host.port);
  try {
    expect(hello).toMatchObject({ programVersion: "fixture-server-73", state: "blocked", capabilities: { "recovery.status": 1, "auth.local": 1 } });
    expect(hello.capabilities).not.toHaveProperty("tasks.submit");
    await expect(call("auth.local", { token: "wrong" })).rejects.toMatchObject({ kind: "UNAUTHENTICATED" });
    await call("auth.local", { token: localToken });
    expect(await call("devices.list")).toEqual([]);
    const status = await call("recovery.status");
    expect(status.failure.pluginId).toBe("fixture");
    expect(JSON.stringify([status, log.mock.calls])).not.toContain("sensitive");
    const off = await call("recovery.disable", { expectedRevision: status.revision, pluginId: "fixture" });
    expect(off.plugins[0].enabled).toBe(false);
    let restored = await call("recovery.rollback", { expectedRevision: off.revision });
    expect(restored.plugins[0].enabled).toBe(true);
    for (let i = 0; i < 2; i++) {
      const disabled = await call("recovery.disable", { expectedRevision: restored.revision, pluginId: "fixture" });
      const bundle = await call("recovery.disable", { expectedRevision: disabled.revision, bundle: "texts" });
      restored = await call("recovery.rollback", { expectedRevision: bundle.revision });
      expect(restored.plugins[0].enabled).toBe(true);
      const { ServiceSettings } = await import("@actspace/settings");
      const disk = await ServiceSettings.readOnly(host.owner.dataRoot);
      try { expect(disk.disabledBundles).toEqual([]); } finally { await disk.dispose(); }
    }
    await expect(call("host.restart", { epoch: good.epoch })).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(await call("host.restart", { epoch: host.epoch })).toEqual({ accepted: true, restart: "desktop" });
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith(true));
  } finally { ws.close(); await host.stop(); }
});
it("updates live models through the admin channel and preserves simultaneous settings, without restarting", async () => {
  const cfg = await config(), { r } = runtime();
  const host = await bootstrapHost(cfg, { log() {}, bootRuntime: async () => r });
  const { call, hello, ws } = await connect(host.port);
  try {
    expect(hello.capabilities).not.toHaveProperty("host.setModel");
    await expect(call("auth.local", { token: localToken })).rejects.toMatchObject({ kind: "UNAUTHENTICATED" });
    await call("auth.pair", { code: (await host.auth.createPairCode()).code, name: "web" });
    const { configureModels } = await import("../model-command.js");
    const update = configureModels(cfg.dataRoot, { id: "fixture", type: "openai-completions", baseUrl: "https://example.test", models: ["m"], key: "dummy-key" });
    const snapshot = await call("settings.getV4");
    const saved = await call("settings.updateV4", { expectedRevision: snapshot.revision, namespace: "tools", patch: { bash: { alwaysAsk: true } } });
    await update;
    expect(saved.ok).toBe(true);
    expect((await call("host.describe")).defaultModel).toBe("fixture/m");
    const latest = await call("settings.getV4");
    expect(latest.settings.tools.bash.alwaysAsk).toBe(true);
    expect(JSON.stringify(latest)).not.toContain("dummy-key");
    expect(await call("settings.updateV4", { expectedRevision: latest.revision, namespace: "models",
      patch: { taskBindings: { ...latest.settings.models.taskBindings, defaultChat: null } } })).toMatchObject({ ok: true });
    expect(await requestHostAdmin(cfg.dataRoot, "status")).toMatchObject({ role: "hand", models: 1 });
    expect(await call("host.describe")).toMatchObject({ role: "hand", models: [{ id: "fixture/m" }] });
    expect(await call("settings.updateV4", { expectedRevision: snapshot.revision, namespace: "skills", patch: { disabled: [] } })).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(r.shutdown).not.toHaveBeenCalled();
  } finally { ws.close(); await host.stop(); }
});
it("allows authenticated direct control but rejects forwarding that same authority before the remote handler runs", async () => {
  const cfg = await config(), { r } = runtime();
  const forwarded = vi.fn(async () => ({ forwarded: true }));
  const host = await bootstrapHost(cfg, { log() {}, bootRuntime: async ({ registry }) => {
    registry.forward = forwarded;
    return r;
  } });
  const { call, ws } = await connect(host.port);
  try {
    const { code } = await host.auth.createPairCode();
    const device = await call("auth.pair", { code, name: "authorized" });
    expect((await call("devices.list"))[0].id).toBe(device.deviceId);
    const status = await call("recovery.status");
    expect(status.state).toBe("ready");
    const send = (method: string) => call(method, {}, { targetHostId: "remote" });
    await expect(call("sessions.list", {}, { targetHostId: "remote", forwarded: true })).rejects.toThrow();
    await expect(call("sessions.list", {}, { forwarded: true })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(call("hosts.call", { method: "sessions.list", hostId: "remote", params: {} })).rejects.toThrow();
    for (const method of ["devices.list", "recovery.status", "recovery.disable", "host.restart", "host.shutdown"]) {
      await expect(send(method)).rejects.toThrow("Invalid forwarding target");
    }
    expect(forwarded).not.toHaveBeenCalled();
    expect(await send("sessions.list")).toEqual({ forwarded: true });
    expect(forwarded).toHaveBeenCalledTimes(1);
    expect(await call("host.shutdown", { epoch: host.epoch, reason: "quit" })).toEqual({ accepted: true });
  } finally { ws.close(); await host.stop(); }
});
it("shares one identity across listeners and keeps the startup credential out of devices", async () => {
  const cfg = await config(), { r } = runtime();
  const { ServiceSettings } = await import("@actspace/settings");
  const seed = await ServiceSettings.open(await realpath(cfg.dataRoot), async () => {});
  try {
    await seed.update({ namespace: "tools", patch: { plugins: { "computer-use": true } }, expectedRevision: seed.revision });
  } finally { await seed.dispose(); }
  const host = await bootstrapHost(cfg, { launch: "desktop", mock: true, localToken, log() {}, bootRuntime: async () => r,
    createComputerUseProvider: async () => ({ select: vi.fn() }) });
  const { call, ws } = await connect(host.port);
  try {
    await expect(call("auth.pair", { code: "invalid", name: "x" })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await call("auth.local", { token: localToken });
    const { createServer } = await import("node:net");
    const probe = createServer();
    const port = await new Promise<number>(resolve => probe.listen(0, "127.0.0.1", () => {
      const address = probe.address(); if (address && typeof address !== "string") probe.close(() => resolve(address.port));
    }));
    const before = await call("settings.getListener");
    expect(before.enabled).toBe(false);
    expect(await requestHostAdmin(cfg.dataRoot, "pair")).not.toHaveProperty("endpoint");
    const enabled = await call("settings.updateListener", { expectedRevision: before.revision, address: "127.0.0.1", enabled: true, port });
    expect(await requestHostAdmin(cfg.dataRoot, "pair")).toMatchObject({ launch: "desktop", endpoint: { address: "127.0.0.1", port } });
    const issue = vi.spyOn(host.auth, "createPairCode");
    const endpoint = {address: "127.0.0.1", port};
    expect(await requestHostAdmin(cfg.dataRoot, "pair-endpoint")).toEqual({endpoint});
    await expect(requestHostAdmin(cfg.dataRoot, "pair", {endpoint: {...endpoint, port: port + 1}})).rejects.toThrow();
    expect(issue).not.toHaveBeenCalled();
    await requestHostAdmin(cfg.dataRoot, "pair", {endpoint});
    expect(issue).toHaveBeenCalledTimes(1);
    const other = await connect(port);
    expect(other.hello).toMatchObject({ hostId: host.hostId, epoch: host.epoch });
    expect(other.hello.capabilities).not.toHaveProperty("auth.local");
    const device = await other.call("auth.pair", { code: (await call("devices.pairCode")).code, name: "fixture" });
    await expect(other.call("computerUse.permissions")).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(other.call("computerUse.resetApplications")).rejects.toMatchObject({ kind: "FORBIDDEN" });
    const question = { sessionId: "s", requestId: "request" };
    await expect(other.call("computerUse.applicationRequest", question)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(other.call("computerUse.decideApplication", { ...question, decision: "always" })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    const devices = await call("devices.list");
    expect(devices).toHaveLength(1);
    expect(devices[0]).not.toHaveProperty("tokenHash");
    await call("devices.revoke", { deviceId: device.deviceId });
    expect((await call("devices.list"))[0].revoked).toBe(true);
    expect(await call("settings.updateListener", { expectedRevision: enabled.revision, enabled: false })).toMatchObject({ enabled: false });
    const count = issue.mock.calls.length;
    await expect(requestHostAdmin(cfg.dataRoot, "pair", {endpoint})).rejects.toThrow();
    expect(issue).toHaveBeenCalledTimes(count);
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(cfg.dataRoot, "host-auth/devices.json"), "utf8")).not.toContain(localToken);
    expect(await call("host.shutdown", { epoch: host.epoch, reason: "quit" })).toEqual({ accepted: true });
    await vi.waitFor(() => expect(r.shutdown).toHaveBeenCalledTimes(1));
  } finally { ws.close(); await host.stop(); }
});
it("unwinds exactly once if the parent disappears during boot", async () => {
  const cfg = await config(), { r } = runtime(), abort = new AbortController();
  await expect(bootstrapHost(cfg, { log() {}, signal: abort.signal, launch: "desktop", mock: true, localToken,
    bootRuntime: async () => { abort.abort(); return r; } })).rejects.toMatchObject({ name: "AbortError" });
  expect(r.shutdown).toHaveBeenCalledTimes(1);
  const lock = new HostAdmin(cfg.dataRoot, async () => null);
  await lock.open(); await lock.close();
});
