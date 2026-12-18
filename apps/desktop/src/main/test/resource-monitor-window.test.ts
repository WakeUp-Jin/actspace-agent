import { EventEmitter } from "node:events";
import { RESOURCE_MONITOR_CHANNELS, type ResourceFloatLayout } from "@actspace/shared";
import { afterEach, expect, it, vi } from "vitest";
import { ResourceMonitorController } from "../resource-monitor/monitor-controller";

const fixture = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
  save: vi.fn(),
  handlers: new Map<string, (input: ResourceFloatLayout) => void>(),
  load: vi.fn(async () => {}),
  read: vi.fn(async () => ({ x: 345, y: 56, expanded: false })),
}));

class FakeWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  readonly setAlwaysOnTop = vi.fn();
  readonly setVisibleOnAllWorkspaces = vi.fn();
  readonly showInactive = vi.fn();
  destroyed = false;
  constructor(public bounds: { x: number; y: number; width: number; height: number }) {
    super();
    fixture.windows.push(this);
  }
  getBounds() { return this.bounds; }
  setBounds(next: typeof this.bounds) { this.bounds = { ...next, width: next.width + 1 }; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return false; }
  async loadFile() {
    await fixture.load();
    if (!this.destroyed) this.webContents.emit("did-finish-load");
  }
  destroy() { this.destroyed = true; this.emit("closed"); }
}

vi.mock("electron", () => ({
  get BrowserWindow() { return FakeWindow; },
  screen: {
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 850 } }],
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 850 } }),
  },
  nativeTheme: { shouldUseDarkColors: false },
}));
vi.mock("../ipc/registry", () => ({
  createIpcRegistrar: () => ({
    handle() {}, dispose() {},
    on(spec: { channel: string }, handler: (input: ResourceFloatLayout) => void) { fixture.handlers.set(spec.channel, handler); },
  }),
}));
vi.mock("../window-security", () => ({ attachNavigationGuards() {}, createAppUrlMatcher() {} }));
vi.mock("../resource-monitor/resource-collector", () => ({
  ResourceCollector: class {
    state() { return { history: [], latest: null }; }
    subscribe() { return () => {}; }
    dispose() {}
  },
}));
vi.mock("../resource-monitor/float-bounds", async importOriginal => ({
  ...await importOriginal<typeof import("../resource-monitor/float-bounds")>(),
  readFloatWindowState: fixture.read,
  writeFloatWindowState: fixture.save.mockResolvedValue(undefined),
}));

let monitor: ResourceMonitorController;
afterEach(() => {
  monitor?.dispose();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fixture.handlers.clear();
  fixture.windows.length = 0;
});

async function open(platform: NodeJS.Platform = "win32") {
  vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
  let sync: () => void = () => {};
  const general = { performanceMonitoring: true };
  const changeLocal = vi.fn(async (patch: typeof general) => { Object.assign(general, patch); sync(); });
  const log = vi.fn();
  monitor = new ResourceMonitorController({
    settings: {
      client: { revision: "1", settings: { general } },
      subscribeV4Changes(listener) { sync = listener; return () => {}; },
      changeLocal,
    },
    getMainWindow: () => ({} as Electron.BrowserWindow),
    distRoot: "dist", desktopRoot: "desktop", preloadPath: "preload", devServerUrl: undefined, log,
  });
  await vi.waitFor(() => expect(fixture.windows).toHaveLength(1));
  return { window: fixture.windows[0]!, changeLocal, log, layout: fixture.handlers.get(RESOURCE_MONITOR_CHANNELS.setFloatLayout)! };
}

it.each([["win32", "normal"], ["darwin", "floating"]] as const)("shows the monitor without activation on %s", async (platform, level) => {
  const { window } = await open(platform);
  expect(window.setAlwaysOnTop).toHaveBeenCalledWith(true, level);
  expect(window.showInactive).toHaveBeenCalledOnce();
});

it("Windows Alt+F4 disables monitoring once instead of recreating the window", async () => {
  const { window, changeLocal } = await open();
  const preventDefault = vi.fn();
  window.emit("close", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(changeLocal).toHaveBeenCalledWith({ performanceMonitoring: false });
  expect(window.destroyed).toBe(true);
  expect(fixture.windows).toHaveLength(1);
});

it("closing the main window stops the monitor without changing the saved preference", async () => {
  const { window, changeLocal } = await open();
  const main = Object.assign(new EventEmitter(), { webContents: new EventEmitter() });
  monitor.attachMainWindow(main as unknown as Electron.BrowserWindow);
  main.emit("closed");
  await Promise.resolve();
  expect(window.destroyed).toBe(true);
  expect(changeLocal).not.toHaveBeenCalled();
  expect(fixture.read).toHaveBeenCalledTimes(1);
});

it("reopens once when enabled between destroy and the delayed closed event", async () => {
  const { window, changeLocal } = await open();
  window.destroy = () => { window.destroyed = true; };
  await changeLocal({ performanceMonitoring: false });
  await changeLocal({ performanceMonitoring: true });
  expect(window.destroyed).toBe(true);
  expect(fixture.windows).toHaveLength(1);
  window.emit("closed");
  await vi.waitFor(() => expect(fixture.windows[1]?.showInactive).toHaveBeenCalledOnce());
  expect(fixture.windows).toHaveLength(2);
});

it("does not retry a failed load after a delayed closed event", async () => {
  let reject!: (reason: Error) => void;
  fixture.load.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
  const { window, log } = await open();
  window.destroy = () => { window.destroyed = true; };
  reject(new Error("load failed"));
  await vi.waitFor(() => expect(window.destroyed).toBe(true));
  window.emit("closed");
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledOnce();
});

it("restores one visible monitor when re-enabled before a cancelled load settles", async () => {
  let reject!: (reason: Error) => void;
  const first = new Promise<void>((_resolve, fail) => { reject = fail; });
  fixture.load.mockReturnValueOnce(first);
  const { window, changeLocal, log } = await open();
  await changeLocal({ performanceMonitoring: false });
  await changeLocal({ performanceMonitoring: true });
  expect(window.destroyed).toBe(true);
  reject(new Error("load cancelled"));
  await vi.waitFor(() => expect(fixture.windows[1]?.showInactive).toHaveBeenCalledOnce());
  expect(fixture.windows).toHaveLength(2);
  expect(log).not.toHaveBeenCalled();
});

it("does not recreate a failed window when the preference write fails", async () => {
  const { window, changeLocal, log } = await open();
  changeLocal.mockRejectedValueOnce(new Error("read-only profile"));
  window.emit("close", { preventDefault: vi.fn() });
  await vi.waitFor(() => expect(window.destroyed).toBe(true));
  expect(fixture.windows).toHaveLength(1);
  expect(log).toHaveBeenCalledOnce();
});

it("layout rounding at fractional scale does not shift the right edge on every toggle", async () => {
  const { window, layout } = await open();
  for (let i = 0; i < 5; i++) {
    layout({ expanded: true, height: 400 });
    layout({ expanded: false, height: 34 });
  }
  expect(window.getBounds().x).toBe(345);
  window.bounds.x = 100;
  window.emit("moved");
  layout({ expanded: true, height: 400 });
  expect(window.getBounds().x).toBe(80);
  window.bounds.y = 799;
  layout({ expanded: true, height: 402 });
  expect(window.getBounds().y).toBe(432);
});
