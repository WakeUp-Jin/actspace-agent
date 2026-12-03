// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { trustedWindow } from "./ipc-sender-fixture";

const { handlers, ipcMain } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
    on: vi.fn(), removeListener: vi.fn(),
  };
  return { handlers, ipcMain };
});
vi.mock("electron", () => ({ ipcMain }));
import { contextCounts, mapBundlesState, mapSetBundleResult } from "../plugins/plugin-bundles";
import { registerPluginsIpc } from "../plugins/plugins-ipc";

afterEach(() => { handlers.clear(); vi.clearAllMocks(); });

const PLUGINS_VIEW = {
  groups: [
    { name: "内置", enabled: true, plugins: [
      { id: "filesystem-read", side: "harness", state: "被替换", replacedBy: "read-file-logging/read-file", effective: "next-step", tools: [] },
      { id: "bash", side: "harness", state: "运行中", effective: "next-step", tools: ["bash"] },
      { id: "auto-review", side: "harness", state: "未启用", disabledBy: "weather-tool", effective: "next-step", tools: [] },
      { id: "auto-review", side: "host", state: "未启用", disabledBy: "weather-tool", effective: "restart", tools: [] },
      { id: "sandbox", side: "harness", state: "未启用", effective: "next-step", tools: [] },
      { id: "tools-approval", side: "harness", state: "运行中", disabledBy: "stale", effective: "next-step", tools: [] },
    ] },
    { name: "weather-tool", enabled: true, plugins: [{ id: "weather", side: "harness", folder: "weather", state: "运行中", effective: "next-step", tools: ["weather_lookup"] }] },
    { name: "read-file-logging", enabled: true, plugins: [
      { id: "filesystem-read", side: "harness", folder: "read-file", state: "运行中", effective: "idle", tools: ["read_file"] },
      { id: "extra", side: "harness", folder: "extra", state: "运行中", effective: "next-step", tools: [] },
    ] },
    { name: "side-chat-tweak", enabled: true, plugins: [{ id: "side-chat", side: "host", folder: "side-chat", state: "加载失败", failure: { message: "boom\nstack" }, effective: "restart", tools: [] }] },
    { name: "old-bundle", enabled: false, plugins: [{ id: "old", side: "harness", folder: "old", state: "未启用", effective: "next-step", tools: [] }] },
    { name: "later-bundle", enabled: true, plugins: [{ id: "later", side: "harness", folder: "later", state: "本次未加载", effective: "next-step", tools: [] }] },
  ],
} as never;
const NO_EDITS = { edits: [] } as never;
const RUNTIME_VIEW = { level: "approved", lastFallback: null, pending: { edit: "weather-tool", commit: "abc" } } as never;

// E5 复验的数据：回到 approved，lastFallback 指向失败的那次，修改 w5r-host-throws 是 restart-failed，main 没有前进。
const FALLBACK = { at: "2026-11-29T13:30:21.965Z", scope: "host", commit: "f1b3a1b2", failure: { message: "W5R_BOOM", pluginId: "custom.w5r-side-chat" } };
const APPROVED_RUNTIME = { level: "approved", lastFallback: FALLBACK, pending: null } as never;
const FAILED_EDIT = { name: "w5r-host-throws", status: "restart-failed", behindMain: 0, failure: { stage: "restart-load", pluginId: "custom.w5r-side-chat", message: "W5R_BOOM" } };
const input = { hostRunning: true, customDisabled: false, customDisabledAtStart: false };
const editsView = (...edits: object[]) => ({ query: "edits", edits }) as never;

describe("mapBundlesState", () => {
  const state = mapBundlesState(PLUGINS_VIEW, RUNTIME_VIEW, NO_EDITS, { hostRunning: true, customDisabled: false, customDisabledAtStart: false });

  it("keeps the built-in group out of the bundle list and records what it replaced", () => {
    expect(state.bundles.map((bundle) => bundle.name)).toEqual(["weather-tool", "read-file-logging", "side-chat-tweak", "old-bundle", "later-bundle"]);
    // 停用只在「未启用」时记，Harness 和 Host 两侧合成一条；没有人停用的未启用行不记。
    expect(state.builtinMarks).toEqual([{ id: "filesystem-read", replacedBy: "read-file-logging" }, { id: "auto-review", disabledBy: "weather-tool" }]);
  });

  it("maps each bundle to a status", () => {
    expect(state.bundles.map((bundle) => bundle.status)).toEqual(["running", "running", "failed", "disabled", "not-loaded"]);
    expect(state.bundles[2]!.failure).toEqual({ message: "boom\nstack" });
    expect(state.bundles[0]!.failure).toBeUndefined();
  });

  it("takes the latest timing among a bundle's plugins and lists their tools", () => {
    expect(state.bundles[1]!.effective).toBe("idle");
    expect(state.bundles[2]!.effective).toBe("restart");
    expect(state.bundles[0]!.plugins[0]).toMatchObject({ folder: "weather", tools: ["weather_lookup"] });
    expect(state.pendingRestart).toEqual({ edit: "weather-tool", commit: "abc" });
  });

  it("splits the one approved pending into waiting for idle or for a restart by the edit's status, and passes the lease count", () => {
    const idle = mapBundlesState(PLUGINS_VIEW, RUNTIME_VIEW, { harnessUsers: 2, edits: [{ name: "weather-tool", status: "pending-idle" }] } as never, input);
    expect(idle).toMatchObject({ pendingIdle: { edit: "weather-tool", commit: "abc" }, pendingRestart: null, harnessUsers: 2 });
    const restart = mapBundlesState(PLUGINS_VIEW, RUNTIME_VIEW, { harnessUsers: 0, edits: [{ name: "weather-tool", status: "pending-restart" }] } as never, input);
    expect(restart).toMatchObject({ pendingIdle: null, pendingRestart: { edit: "weather-tool", commit: "abc" }, harnessUsers: 0 });
    // 修改列表读不到时按等重启算（和以前一样），也没有数量。
    const unknown = mapBundlesState(PLUGINS_VIEW, RUNTIME_VIEW, NO_EDITS, input);
    expect(unknown.pendingRestart).toEqual({ edit: "weather-tool", commit: "abc" });
    expect(unknown.pendingIdle).toBeNull();
    expect(unknown).not.toHaveProperty("harnessUsers");
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, NO_EDITS, input)).toMatchObject({ pendingIdle: null, pendingRestart: null });
  });

  it("orders timings next-step, idle, restart", () => {
    const view = { groups: [{ name: "b", enabled: true, plugins: [
      { id: "x", side: "harness", folder: "x", state: "运行中", effective: "restart", tools: [] },
      { id: "y", side: "harness", folder: "y", state: "运行中", effective: "idle", tools: [] },
    ] }] } as never;
    expect(mapBundlesState(view, APPROVED_RUNTIME, NO_EDITS, input).bundles[0]!.effective).toBe("restart");
    const idleOnly = { groups: [{ name: "b", enabled: true, plugins: [
      { id: "x", side: "harness", folder: "x", state: "运行中", effective: "next-step", tools: [] },
      { id: "y", side: "harness", folder: "y", state: "运行中", effective: "idle", tools: [] },
    ] }] } as never;
    expect(mapBundlesState(idleOnly, APPROVED_RUNTIME, NO_EDITS, input).bundles[0]!.effective).toBe("idle");
  });

  it("names the unresolved restart-failed edit behind a fallback to the approved level", () => {
    const state = mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView({ name: "w5r-host-inverse", status: "editing", behindMain: 0 }, FAILED_EDIT), input);
    expect(state).toMatchObject({ level: "approved", fallback: FALLBACK, fallbackEdit: "w5r-host-throws" });
  });

  it("clears it once the edit is discarded, fixed and resubmitted, or main moved on", () => {
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView(), input).fallbackEdit).toBeNull();
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView({ ...FAILED_EDIT, status: "editing" }), input).fallbackEdit).toBeNull();
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView({ ...FAILED_EDIT, behindMain: 2 }), input).fallbackEdit).toBeNull();
  });

  it("matches the failed edit by plugin id, and falls back to any failed edit when an id is missing", () => {
    const other = { ...FAILED_EDIT, name: "other-edit", failure: { stage: "restart-load", pluginId: "custom.other", message: "x" } };
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView(other, FAILED_EDIT), input).fallbackEdit).toBe("w5r-host-throws");
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView(other), input).fallbackEdit).toBeNull();
    const noId = { ...FAILED_EDIT, failure: { stage: "restart-load", message: "x" } };
    expect(mapBundlesState(PLUGINS_VIEW, APPROVED_RUNTIME, editsView(noId), input).fallbackEdit).toBe("w5r-host-throws");
    expect(mapBundlesState(PLUGINS_VIEW, { level: "approved", lastFallback: null, pending: null } as never, editsView(FAILED_EDIT), input).fallbackEdit).toBeNull();
  });

  it("maps submit results and drops empty fields", () => {
    expect(mapSetBundleResult({ application: "applied", effective: "next-step", nextStep: "" })).toEqual({ application: "applied", effective: "next-step", nextStep: "" });
    expect(mapSetBundleResult({ application: "load-failed", failures: [{ message: "x", judgement: "y" }, { message: "z" }], nextStep: "n" })).toEqual({ application: "load-failed", failures: [{ message: "x", judgement: "y" }, { message: "z" }], nextStep: "n" });
  });
});

describe("plugins.getBundles / plugins.setBundleEnabled", () => {
  function register(options: Partial<Parameters<typeof registerPluginsIpc>[0]> & { customDisabled?: boolean } = {}) {
    const { window, event } = trustedWindow();
    const { customDisabled, ...rest } = options;
    const dispose = registerPluginsIpc({
      getMainWindow: () => window as never, catalog: [], startupSwitches: new Map(),
      settings: { getV4: () => ({ settings: { tools: { customPluginsDisabled: customDisabled === true } } as never }) },
      resolveCommand: async () => undefined, relaunch: vi.fn(), startupCustomDisabled: false, ...rest,
    });
    return { event, dispose };
  }

  it("reads the bundles from disk when no Host runs", async () => {
    const inspect = vi.fn(async ({ query }: { query: string }) => (query === "plugins" ? PLUGINS_VIEW : RUNTIME_VIEW));
    const offlineInspector = vi.fn(() => ({ inspect }));
    const { event, dispose } = register({ getPluginEdits: async () => undefined, offlineInspector, customDisabled: true });
    try {
      const state = await handlers.get(contract.plugins.getBundles.channel)!(event, undefined);
      expect(state).toMatchObject({ hostRunning: false, customDisabled: true, customDisabledAtStart: false, level: "approved" });
      expect(state.bundles).toHaveLength(5);
      expect(offlineInspector).toHaveBeenCalledWith({ customDisabled: false });
    } finally { dispose(); }
  });

  it("returns the failed edit through plugins.getBundles even though the fallback is older than this application start", async () => {
    // 复验里失败那次是应用内「立即重启」拉起的进程，之后 dev 手动重开：记录比这次启动早，修改还在 restart-failed。
    const inspect = vi.fn(async ({ query }: { query: string }) => (query === "plugins" ? PLUGINS_VIEW : query === "runtime" ? APPROVED_RUNTIME : editsView(FAILED_EDIT)));
    const { event, dispose } = register({ getPluginEdits: async () => ({ inspect, setBundleEnabled: vi.fn() }) });
    try {
      expect(await handlers.get(contract.plugins.getBundles.channel)!(event, undefined)).toMatchObject({ level: "approved", fallbackEdit: "w5r-host-throws", fallback: { at: "2026-11-29T13:30:21.965Z", failure: { pluginId: "custom.w5r-side-chat" } } });
    } finally { dispose(); }
  });

  it("still returns the page when the edits query fails", async () => {
    const inspect = vi.fn(async ({ query }: { query: string }) => { if (query === "edits") throw new Error("boom"); return query === "plugins" ? PLUGINS_VIEW : APPROVED_RUNTIME; });
    const { event, dispose } = register({ getPluginEdits: async () => ({ inspect, setBundleEnabled: vi.fn() }) });
    try {
      expect(await handlers.get(contract.plugins.getBundles.channel)!(event, undefined)).toMatchObject({ level: "approved", fallbackEdit: null, bundles: expect.any(Array) });
    } finally { dispose(); }
  });

  it("prefers the running Host's inspector", async () => {
    const inspect = vi.fn(async ({ query }: { query: string }) => (query === "plugins" ? PLUGINS_VIEW : RUNTIME_VIEW));
    const offlineInspector = vi.fn();
    const { event, dispose } = register({ getPluginEdits: async () => ({ inspect, setBundleEnabled: vi.fn() }), offlineInspector });
    try {
      const state = await handlers.get(contract.plugins.getBundles.channel)!(event, undefined);
      expect(state.hostRunning).toBe(true);
      expect(state.fallbackEdit).toBeNull();
      expect(offlineInspector).not.toHaveBeenCalled();
    } finally { dispose(); }
  });

  it("returns an empty state when there is nothing to inspect", async () => {
    const { event, dispose } = register();
    try {
      expect(await handlers.get(contract.plugins.getBundles.channel)!(event, undefined)).toMatchObject({ hostRunning: false, level: null, bundles: [], fallback: null });
    } finally { dispose(); }
  });

  it("says unavailable when no Host runs, and passes the Host's result through when it does", async () => {
    const setBundleEnabled = vi.fn(async () => ({ application: "applied" as const, effective: "next-step" as const, nextStep: "" }));
    const down = register({ getPluginEdits: async () => undefined });
    try {
      expect(await handlers.get(contract.plugins.setBundleEnabled.channel)!(down.event, { bundle: "a", enabled: true })).toMatchObject({ application: "unavailable" });
    } finally { down.dispose(); }
    handlers.clear();
    const up = register({ getPluginEdits: async () => ({ inspect: vi.fn(), setBundleEnabled }) });
    try {
      expect(await handlers.get(contract.plugins.setBundleEnabled.channel)!(up.event, { bundle: "a", enabled: false })).toEqual({ application: "applied", effective: "next-step", nextStep: "" });
      expect(setBundleEnabled).toHaveBeenCalledWith("a", false);
    } finally { up.dispose(); }
  });

  it("turns a thrown error into an unavailable result", async () => {
    const { event, dispose } = register({ getPluginEdits: async () => ({ inspect: vi.fn(), setBundleEnabled: vi.fn(async () => { throw new Error("write lock lost"); }) }) });
    try {
      expect(await handlers.get(contract.plugins.setBundleEnabled.channel)!(event, { bundle: "a", enabled: true })).toMatchObject({ application: "unavailable", failures: [{ message: "write lock lost" }] });
    } finally { dispose(); }
  });
});

describe("context text counts", () => {
  const CONTEXT_VIEW = {
    groups: {
      tools: [
        { id: "tool/read_file/description", appendedBy: ["read-hints", "weather-tool"] },
        { id: "tool/grep/description", appendedBy: ["read-hints"] },
      ],
      system: [{ id: "system/core/identity", replacedBy: "read-hints" }],
      skills: [
        { id: "skills/review", owner: { kind: "bundle", bundle: "review-kit" } },
        { id: "skills/pdf", replacedBy: "review-kit" },
      ],
    },
  };

  it("counts text entries and Skills per bundle", () => {
    const counts = contextCounts(CONTEXT_VIEW);
    expect(counts.get("read-hints")).toEqual({ textEntries: 3, skills: 0 });
    expect(counts.get("weather-tool")).toEqual({ textEntries: 1, skills: 0 });
    expect(counts.get("review-kit")).toEqual({ textEntries: 0, skills: 2 });
    expect(contextCounts(undefined).size).toBe(0);
  });

  it("puts the counts on the bundle row and omits them when zero", () => {
    const state = mapBundlesState(PLUGINS_VIEW, RUNTIME_VIEW, NO_EDITS, input, CONTEXT_VIEW as never);
    const weather = state.bundles.find((bundle) => bundle.name === "weather-tool")!;
    expect(weather).toMatchObject({ textEntries: 1 });
    expect(weather.skills).toBeUndefined();
    expect(state.bundles.find((bundle) => bundle.name === "read-file-logging")!.textEntries).toBeUndefined();
  });

  it("shows a bundle that only carries context files, with no plugins, as running", () => {
    const view = { groups: [...(PLUGINS_VIEW as { groups: object[] }).groups, { name: "review-kit", enabled: true, plugins: [] }, { name: "empty-bundle", enabled: true, plugins: [] }] } as never;
    const state = mapBundlesState(view, RUNTIME_VIEW, NO_EDITS, input, CONTEXT_VIEW as never);
    const kit = state.bundles.find((bundle) => bundle.name === "review-kit")!;
    expect(kit).toMatchObject({ status: "running", skills: 2, plugins: [] });
    expect(kit.textEntries).toBeUndefined();
    // 没有任何上下文改动的空包仍然是「本次未加载」，不当成在运行。
    expect(state.bundles.find((bundle) => bundle.name === "empty-bundle")!.status).not.toBe("running");
  });
});
