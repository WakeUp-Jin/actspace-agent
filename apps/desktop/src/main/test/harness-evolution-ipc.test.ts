// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import type { HarnessEvolutionService } from "@actspace/shared";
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
import { registerHarnessEvolutionIpc } from "../harness-evolution/harness-evolution-ipc";

afterEach(() => { handlers.clear(); vi.clearAllMocks(); });

function fakeService(overrides: Partial<HarnessEvolutionService> = {}): HarnessEvolutionService {
  return {
    overview: vi.fn(async () => ({ state: "idle" as const, pendingReviewCount: 2, processingCount: 0 })),
    listEdits: vi.fn(async () => [{ id: "quiet-bash", title: "bash 输出太长时只留头尾", status: "pending-review" as const }]),
    getEdit: vi.fn(async () => undefined),
    decide: vi.fn(async () => ({ outcome: "rejected" as const })),
    retry: vi.fn(async () => ({ outcome: "approved" as const, effective: "next-step" as const, applied: true })),
    abandon: vi.fn(async () => undefined),
    history: vi.fn(async () => []),
    runNow: vi.fn(async () => ({ started: true as const, runId: "r1" })),
    stop: vi.fn(async () => undefined),
    lastRunSession: vi.fn(async () => undefined),
    getSettings: vi.fn(),
    setSettings: vi.fn(),
    checkEnvironment: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    ...overrides,
  } as HarnessEvolutionService;
}

describe("harness evolution IPC", () => {
  it("rejects every call with a clear message while the Host is not running", async () => {
    const { window, event } = trustedWindow();
    registerHarnessEvolutionIpc({ getMainWindow: () => window as never, resolveEvolution: async () => undefined });
    await expect(handlers.get(contract.harnessEvolution.overview.channel)!(event)).rejects.toThrow("Harness 还没有启动");
    await expect(handlers.get(contract.harnessEvolution.decide.channel)!(event, { id: "a", decision: "approve" })).rejects.toThrow("Harness 还没有启动");
  });

  it("forwards to the service, maps an absent edit or run session to null, and drops reasons that are not for a rejection", async () => {
    const { window, event } = trustedWindow();
    const service = fakeService();
    registerHarnessEvolutionIpc({ getMainWindow: () => window as never, resolveEvolution: async () => service });
    const call = (spec: { channel: string }, ...args: unknown[]) => handlers.get(spec.channel)!(event, ...args);
    await expect(call(contract.harnessEvolution.overview)).resolves.toMatchObject({ pendingReviewCount: 2 });
    await expect(call(contract.harnessEvolution.listEdits)).resolves.toHaveLength(1);
    await expect(call(contract.harnessEvolution.getEdit, "gone")).resolves.toBeNull();
    await expect(call(contract.harnessEvolution.lastRunSession)).resolves.toBeNull();
    await call(contract.harnessEvolution.decide, { id: "quiet-bash", decision: "reject", reason: "不要" });
    expect(service.decide).toHaveBeenCalledWith("quiet-bash", "reject", "不要");
    await expect(call(contract.harnessEvolution.decide, { id: "quiet-bash", decision: "approve", reason: "x" })).rejects.toThrow("reason is only for reject");
    await expect(call(contract.harnessEvolution.getEdit, "../x")).rejects.toThrow();
    await call(contract.harnessEvolution.abandon, "old");
    expect(service.abandon).toHaveBeenCalledWith("old");
  });

  it("forwards the Agent filter to overview, listEdits and history, and keeps the unfiltered call shape without one", async () => {
    const { window, event } = trustedWindow();
    const service = fakeService();
    registerHarnessEvolutionIpc({ getMainWindow: () => window as never, resolveEvolution: async () => service });
    const call = (spec: { channel: string }, ...args: unknown[]) => handlers.get(spec.channel)!(event, ...args);
    for (const spec of [contract.harnessEvolution.overview, contract.harnessEvolution.listEdits, contract.harnessEvolution.history]) {
      await call(spec, { agentId: "agt_fe" });
      await call(spec, {});
      await call(spec);
    }
    for (const method of [service.overview, service.listEdits, service.history]) {
      expect(vi.mocked(method).mock.calls).toEqual([[{ agentId: "agt_fe" }], [undefined], [undefined]]);
    }
    await expect(call(contract.harnessEvolution.listEdits, { agentId: 5 })).rejects.toThrow();
  });

  it("pushes a change to the main window on the dedicated channel and releases its handlers on dispose", () => {
    const { window } = trustedWindow();
    const send = vi.fn();
    (window.webContents as { send: unknown }).send = send;
    const ipc = registerHarnessEvolutionIpc({ getMainWindow: () => window as never, resolveEvolution: async () => undefined });
    ipc.notify({ kind: "edit", editId: "quiet-bash" });
    expect(send).toHaveBeenCalledWith(RUNTIME_FIXED_RENDERER_CHANNELS.harnessEvolutionChanged, { kind: "edit", editId: "quiet-bash" });
    expect(handlers.size).toBe(13);
    ipc.dispose();
    expect(handlers.size).toBe(0);
  });
});
