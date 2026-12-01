import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import { STATS_READ_MODEL_SERVICE, type StatsReadModelService } from "./types.js";

const notImplemented = (method: string): never => {
  throw new Error(`stats.read-model: ${method} is not implemented yet.`);
};

/** 骨架：服务占位，每个方法都抛「未实现」。P1 把桌面端的统计读取搬进来，换成真实实现。 */
export function createPlaceholderStatsReadModel(): StatsReadModelService {
  return {
    contextHistory: () => notImplemented("contextHistory"),
    releaseContext: () => notImplemented("releaseContext"),
    invalidate: () => notImplemented("invalidate"),
    getActivity: async () => notImplemented("getActivity"),
    getStatus: () => notImplemented("getStatus"),
    cancel: () => notImplemented("cancel"),
    queryHarnessStats: async () => notImplemented("queryHarnessStats"),
    getHarnessStatus: () => notImplemented("getHarnessStatus"),
    cancelHarnessStats: () => notImplemented("cancelHarnessStats"),
    getSessionPage: async () => notImplemented("getSessionPage"),
    dispose: async () => undefined,
  };
}

export function apply(ctx: CordisContext): void {
  provideService(ctx, STATS_READ_MODEL_SERVICE, createPlaceholderStatsReadModel());
}
