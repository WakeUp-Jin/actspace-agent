import { requireService, serviceKey } from "@actspace/cordis-adapter";
import type { ContextTextsService } from "@actspace/shared";
import { ENGLISH_LEARNING_PROMPT, PLUGIN_ID, PROMPT_ID } from "./prompt.js";
import { getService, provideService, type CordisContext } from "@actspace/cordis-adapter";
import { ENGLISH_LEARNING_SERVICE, EnglishLearningService } from "./service.js";
import { SPEECH_HOST_PORT } from "./host-port.js";
export const inject = Object.freeze(["context.texts", "session.runtime"]);
export function apply(ctx: CordisContext): void {
  const host = getService(ctx, SPEECH_HOST_PORT);
  if (!host) return;
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Session prompt");
  const removeText = texts.register({ id: `system/${PROMPT_ID}`, text: ENGLISH_LEARNING_PROMPT, variables: [], resident: false, owner: { kind: "builtin", pluginId: PLUGIN_ID } });
  ctx.effect?.(() => removeText, "session-prompt.text");
  const service = new EnglishLearningService(ctx, host);
  provideService(ctx, ENGLISH_LEARNING_SERVICE, service);
  ctx.effect?.(() => () => service.dispose(), "english-learning");
}
