import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { getService, provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { LLM_AUXILIARY_REQUESTS_SERVICE, LLM_SERVICE } from "@actspace/llm-service";
import { AUTO_REVIEW_SERVICE, createAutoReviewer } from "./review.js";
import { AUTO_REVIEW_TEXTS } from "./texts.js";
export function apply(ctx: CordisContext): void {
  const llm = getService(ctx, LLM_SERVICE);
  if (!llm) throw new Error("Auto review requires llm.service");
  const recorder = getService(ctx, LLM_AUXILIARY_REQUESTS_SERVICE);
  if (!recorder) throw new Error("Auto review requires llm.auxiliary-requests");
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "Auto review");
  if (!ctx.effect) throw new Error("Auto review requires effect.");
  for (const entry of AUTO_REVIEW_TEXTS) ctx.effect(() => texts.register(entry));
  provideService(ctx, AUTO_REVIEW_SERVICE, createAutoReviewer(llm, recorder, (id, variables) => texts.get(id, variables)));
}
