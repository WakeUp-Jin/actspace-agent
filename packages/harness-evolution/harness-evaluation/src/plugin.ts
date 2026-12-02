import { ACTSPACE_SERVICE_IDS, getService, provideService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { createHarnessEvaluation } from "./service.js";
import { HARNESS_EVALUATION_SERVICE, MODEL_CONNECTION_PORT } from "./types.js";

// 和 Agent factory 一样，只读取现有 Session Host 端口的数据目录。
export const EVALUATION_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);
export const inject = ["context.texts", "llm.service", "actspace.host.session"];

export function apply(ctx: CordisContext): void {
  const host = getService(ctx, EVALUATION_HOST_VIEW);
  if (!host) throw new Error("Harness 评估需要 Session Host 的数据目录");
  const lifetime = new AbortController();
  provideService(ctx, HARNESS_EVALUATION_SERVICE, createHarnessEvaluation({ dataRoot: host.dataRoot, lifetime: lifetime.signal, modelConnection: { resolveDefaultModel: async () => getService(ctx, MODEL_CONNECTION_PORT)?.resolveDefaultModel() } }));
  ctx.effect?.(() => () => lifetime.abort(), "harness.evaluation");
}
