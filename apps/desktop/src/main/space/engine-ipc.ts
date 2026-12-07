import type { BrowserWindow } from "electron";
import { detectEngine, listModels } from "@actspace/engine-driver";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import { createIpcRegistrar } from "../ipc/registry";

export type EngineIpcOptions = {
  readonly getMainWindow: () => BrowserWindow | undefined;
};

/**
 * 外部引擎（Claude Code、Codex）的本机状态：名册详情和卡片用来标「不可用」、填模型和推理强度下拉。
 * 直接调驱动的 `detectEngine`、`listModels`，不经过 Host；读不到模型列表时返回空数组，由界面给「重试」。
 */
export function registerEngineIpc(options: EngineIpcOptions): { readonly dispose: () => void } {
  const ipc = createIpcRegistrar({ getWindow: () => options.getMainWindow() ?? null, untrustedMessage: "无效的引擎请求来源。" });
  ipc.handle(contract.engines.detect, async ({ engine }) => {
    const availability = await detectEngine(engine);
    return { available: availability.available, ...(availability.reason ? { reason: availability.reason } : {}) };
  });
  ipc.handle(contract.engines.models, async ({ engine }) => {
    try {
      return (await listModels(engine)).map((model) => ({
        id: model.id,
        label: model.label,
        efforts: [...model.efforts],
        ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
      }));
    } catch {
      return [];
    }
  });
  return { dispose: () => ipc.dispose() };
}
