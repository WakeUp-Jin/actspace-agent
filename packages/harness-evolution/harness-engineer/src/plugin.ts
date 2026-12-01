import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import type { HarnessEvolutionService } from "@actspace/shared";
import { HARNESS_EVOLUTION_SERVICE } from "./types.js";

const notImplemented = (method: string): never => {
  throw new Error(`harness.evolution: ${method} is not implemented yet.`);
};

/** 骨架：服务占位，每个方法都抛「未实现」（`subscribe` 同步抛）。P5 换成真实实现。 */
export function createPlaceholderHarnessEvolution(): HarnessEvolutionService {
  return {
    overview: async () => notImplemented("overview"),
    listEdits: async () => notImplemented("listEdits"),
    getEdit: async () => notImplemented("getEdit"),
    decide: async () => notImplemented("decide"),
    retry: async () => notImplemented("retry"),
    abandon: async () => notImplemented("abandon"),
    history: async () => notImplemented("history"),
    runNow: async () => notImplemented("runNow"),
    stop: async () => notImplemented("stop"),
    lastRunSession: async () => notImplemented("lastRunSession"),
    getSettings: async () => notImplemented("getSettings"),
    setSettings: async () => notImplemented("setSettings"),
    checkEnvironment: async () => notImplemented("checkEnvironment"),
    subscribe: () => notImplemented("subscribe"),
  };
}

export function apply(ctx: CordisContext): void {
  provideService(ctx, HARNESS_EVOLUTION_SERVICE, createPlaceholderHarnessEvolution());
}
