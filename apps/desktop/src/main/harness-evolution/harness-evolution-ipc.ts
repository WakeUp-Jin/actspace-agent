import type { BrowserWindow } from "electron";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import type { EvolutionAgentFilter, HarnessEvolutionChange, HarnessEvolutionService } from "@actspace/shared";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { createIpcRegistrar } from "../ipc/registry";

export type HarnessEvolutionIpcOptions = {
  readonly getMainWindow: () => BrowserWindow | undefined;
  /** 运行中 Host 的 `harness.evolution` 服务；Host 没起来、或没有加载调度插件时是 `undefined`，所有调用 reject。 */
  readonly resolveEvolution: () => Promise<HarnessEvolutionService | undefined>;
};

/**
 * 「Harness 自进化」页的 IPC：每个桥接成员转到 `harness.evolution` 服务的同名方法（V2-03 第 4 节）。
 * `notify` 把服务的状态变化发给 renderer（`events.harnessEvolutionChanged`）；谁订阅服务、什么时候订阅，由接线方决定。
 */
export function registerHarnessEvolutionIpc(options: HarnessEvolutionIpcOptions): { readonly notify: (change: HarnessEvolutionChange) => void; readonly dispose: () => void } {
  const ipc = createIpcRegistrar({ getWindow: () => options.getMainWindow() ?? null, untrustedMessage: "无效的 Harness 自进化请求来源。" });
  const service = async (): Promise<HarnessEvolutionService> => {
    const current = await options.resolveEvolution();
    if (!current) throw new Error("Harness 还没有启动，现在不能使用自进化。");
    return current;
  };
  // 页面不带筛选时是 `{}`：不传给服务，保持「全部」的老调用形状。
  const filterOf = (input: EvolutionAgentFilter | undefined): EvolutionAgentFilter | undefined => input?.agentId ? { agentId: input.agentId } : undefined;
  ipc.handle(contract.harnessEvolution.overview, async (input) => (await service()).overview(filterOf(input)));
  ipc.handle(contract.harnessEvolution.listEdits, async (input) => [...(await (await service()).listEdits(filterOf(input)))]);
  ipc.handle(contract.harnessEvolution.getEdit, async (id) => (await (await service()).getEdit(id)) ?? null);
  ipc.handle(contract.harnessEvolution.decide, async (input) => {
    const evolution = await service();
    return input.agentName === undefined ? evolution.decide(input.id, input.decision, input.reason) : evolution.decide(input.id, input.decision, input.reason, input.agentName);
  });
  ipc.handle(contract.harnessEvolution.retry, async (id) => (await service()).retry(id));
  ipc.handle(contract.harnessEvolution.abandon, async (id) => { await (await service()).abandon(id); });
  ipc.handle(contract.harnessEvolution.history, async (input) => [...(await (await service()).history(filterOf(input)))]);
  ipc.handle(contract.harnessEvolution.runNow, async () => (await service()).runNow());
  ipc.handle(contract.harnessEvolution.stop, async () => { await (await service()).stop(); });
  ipc.handle(contract.harnessEvolution.lastRunSession, async () => (await (await service()).lastRunSession()) ?? null);
  ipc.handle(contract.harnessEvolution.getSettings, async () => (await service()).getSettings());
  ipc.handle(contract.harnessEvolution.setSettings, async (patch) => (await service()).setSettings(patch));
  ipc.handle(contract.harnessEvolution.checkEnvironment, async () => (await service()).checkEnvironment());
  return {
    notify: (change) => {
      const window = options.getMainWindow();
      if (window && !window.isDestroyed()) window.webContents.send(RUNTIME_FIXED_RENDERER_CHANNELS.harnessEvolutionChanged, change);
    },
    dispose: () => ipc.dispose(),
  };
}
