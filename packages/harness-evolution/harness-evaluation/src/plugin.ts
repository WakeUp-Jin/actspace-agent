import { ACTSPACE_SERVICE_IDS, getService, provideService, requireService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_SERVICE } from "@actspace/context-texts/types";
import { HARNESS_EVOLUTION_SERVICE_ID, ROSTER_SERVICE_ID, type HarnessEvolutionService, type RosterService } from "@actspace/shared";
import { LLM_SERVICE } from "@actspace/llm-service";
import { REPLAY_JUDGE_TEXT } from "./replay-judge.js";
import type { ReplayStorage } from "./replay-session.js";
import { createHarnessEvaluation } from "./service.js";
import { EVALUATION_CREDENTIALS_PORT, HARNESS_EVALUATION_SERVICE, MODEL_CONNECTION_PORT } from "./types.js";

// 和 Agent factory 一样，只读取现有 Session Host 端口的数据目录。
export const EVALUATION_HOST_VIEW = serviceView<{ readonly dataRoot: string }>(ACTSPACE_SERVICE_IDS.hostSession);
export const EVALUATION_STORAGE_VIEW = serviceView<ReplayStorage>(ACTSPACE_SERVICE_IDS.sessionStorage);
export const EVALUATION_ROSTER_VIEW = serviceView<Pick<RosterService, "get">>(ROSTER_SERVICE_ID);
export const EVALUATION_EVOLUTION_VIEW = serviceView<Pick<HarnessEvolutionService, "getSettings">>(HARNESS_EVOLUTION_SERVICE_ID);
export const inject = ["context.texts", "llm.service", "actspace.host.session"];

export function apply(ctx: CordisContext): void {
  const host = getService(ctx, EVALUATION_HOST_VIEW);
  if (!host) throw new Error("Harness 评估需要 Session Host 的数据目录");
  const lifetime = new AbortController();
  const texts = requireService(ctx, CONTEXT_TEXTS_SERVICE, "Harness evaluation");
  const llm = requireService(ctx, LLM_SERVICE, "Harness evaluation");
  const unregister = texts.register(REPLAY_JUDGE_TEXT);
  ctx.effect?.(() => unregister, "harness.evaluation.texts");
  provideService(ctx, HARNESS_EVALUATION_SERVICE, createHarnessEvaluation({ dataRoot: host.dataRoot, lifetime: lifetime.signal,
    getSettings: () => getService(ctx, EVALUATION_EVOLUTION_VIEW)?.getSettings(),
    credentials: () => getService(ctx, EVALUATION_CREDENTIALS_PORT),
    storage: getService(ctx, EVALUATION_STORAGE_VIEW), llm, getText: (id, variables) => texts.get(id, variables),
    getAgentModel: async agentId => (await getService(ctx, EVALUATION_ROSTER_VIEW)?.get(agentId))?.model,
    modelConnection: {
      resolveDefaultModel: async () => getService(ctx, MODEL_CONNECTION_PORT)?.resolveDefaultModel(),
      resolveModel: async (model, connectionId) => getService(ctx, MODEL_CONNECTION_PORT)?.resolveModel?.(model, connectionId),
    },
  }));
  ctx.effect?.(() => () => lifetime.abort(), "harness.evaluation");
}
