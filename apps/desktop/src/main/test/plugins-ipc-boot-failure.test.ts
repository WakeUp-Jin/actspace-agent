// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { trustedWindow } from "./ipc-sender-fixture";

const { handlers, ipcMain, bootDesktopRuntime } = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipcMain = {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
    on: vi.fn(), removeListener: vi.fn(),
  };
  return { handlers, ipcMain, bootDesktopRuntime: vi.fn() };
});
vi.mock("electron", () => ({ ipcMain }));
vi.mock("../runtime-v2/desktop-host-adapter", () => ({ bootDesktopRuntime }));
import { registerPluginsIpc } from "../plugins/plugins-ipc";
import { DesktopRuntimeRegistry, type DesktopRuntimeRegistryOptions } from "../runtime-v2/runtime-registry";
import { builtinLaunchModule } from "./fixtures/launch-module";

afterEach(() => { handlers.clear(); vi.clearAllMocks(); });

const CATALOG = [
  { id: "side-chat", loaders: ["host"] as const, directory: "packages/side-chat/side-chat", manifest: { display: { title: "侧边对话", description: "在侧边问一句", scope: "global" as const, defaultEnabled: true, canDisable: false } } },
];

describe("plugin page when the runtime did not start", () => {
  it("plugins.list returns the built-in list and app.relaunch works although boot threw", async () => {
    // index.ts registers these before `runtimeRegistry.boot()`; here the runtime fails to start at every level.
    const { window, event } = trustedWindow();
    const relaunch = vi.fn();
    const dispose = registerPluginsIpc({ getMainWindow: () => window as never, catalog: CATALOG as never, startupSwitches: new Map(), settings: { getV4: () => ({ settings: { tools: {} } as never }) }, resolveCommand: async () => undefined, relaunch });
    bootDesktopRuntime.mockRejectedValue(new Error("Host did not start"));
    const registry = new DesktopRuntimeRegistry({ roots: { dataRoot: "/tmp/actspace-unused", workspaceRoot: "/tmp/actspace-unused", defaultWorkspaceRoot: "/tmp/actspace-unused" }, loadModule: async () => builtinLaunchModule() } as unknown as DesktopRuntimeRegistryOptions);
    await expect(registry.boot()).rejects.toThrow("Host did not start");
    expect(registry.status()).toMatchObject({ ready: false, error: "Host did not start" });
    try {
      const items = await handlers.get(contract.plugins.list.channel)!(event, undefined);
      expect(items).toEqual([expect.objectContaining({ id: "side-chat", title: "侧边对话", loaded: true, enabled: true })]);
      await handlers.get(contract.app.relaunch.channel)!(event, undefined);
      expect(relaunch).toHaveBeenCalledTimes(1);
    } finally { dispose(); }
  });
});

describe("plugin page scope of rows loaded on both sides", () => {
  it("lists a per-Harness row as a session plugin and a one-copy row as global (V1-02 §5)", async () => {
    const display = (title: string, scope: "global" | "session") => ({ display: { title, description: `${title} 说明`, scope, defaultEnabled: true, canDisable: false } });
    const catalog = [
      { id: "context-texts", loaders: ["host", "harness"] as const, instances: "per-harness" as const, directory: "packages/context/context-texts", manifest: display("上下文文本", "global") },
      { id: "llm-service", loaders: ["host", "harness"] as const, directory: "packages/core/llm-service", manifest: display("模型服务", "global") },
      { id: "todo-projection", loaders: ["harness"] as const, directory: "packages/todo/tool-todo", manifest: display("待办投影", "session") },
    ];
    const { window, event } = trustedWindow();
    const dispose = registerPluginsIpc({ getMainWindow: () => window as never, catalog: catalog as never, startupSwitches: new Map(), settings: { getV4: () => ({ settings: { tools: {} } as never }) }, resolveCommand: async () => undefined, relaunch: vi.fn() });
    try {
      const items = await handlers.get(contract.plugins.list.channel)!(event, undefined) as Array<{ id: string; scope: string }>;
      expect(Object.fromEntries(items.map(item => [item.id, item.scope]))).toEqual({ "context-texts": "session", "llm-service": "global", "todo-projection": "session" });
    } finally { dispose(); }
  });
});
