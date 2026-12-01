import { provideService, type CordisContext } from "@actspace/cordis-adapter";
import type { HarnessEvaluationService } from "@actspace/shared";
import { HARNESS_EVALUATION_SERVICE } from "./types.js";

const notImplemented = (method: string): never => {
  throw new Error(`harness.evaluation: ${method} is not implemented yet.`);
};

/** 骨架：服务占位，每个方法都抛「未实现」。P4 换成 Harbor 评估。 */
export function createPlaceholderHarnessEvaluation(): HarnessEvaluationService {
  return {
    evaluate: async () => notImplemented("evaluate"),
    checkEnvironment: async () => notImplemented("checkEnvironment"),
    adoptBaseline: async () => notImplemented("adoptBaseline"),
  };
}

export function apply(ctx: CordisContext): void {
  provideService(ctx, HARNESS_EVALUATION_SERVICE, createPlaceholderHarnessEvaluation());
}
