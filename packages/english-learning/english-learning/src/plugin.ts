import { requireService, serviceKey } from "@actspace/cordis-adapter";
import type { ContextTextsService } from "@actspace/shared";
import { ENGLISH_LEARNING_PROMPT, PLUGIN_ID, PROMPT_ID } from "./prompt.js";
import { getService, provideService, type CordisContext } from "@actspace/cordis-adapter";
import { ENGLISH_LEARNING_SERVICE, EnglishLearningService } from "./service.js";
import { METHODS, type Registry } from "@actspace/host-methods";
import { SpeechDelivery, registerSpeechMethods, type SpeechSettingsPort } from "./speech.js";
export const SPEECH_SETTINGS = serviceKey<SpeechSettingsPort>("actspace.host.speechSettings");
export const inject = Object.freeze(["context.texts", "session.runtime"]);
export function apply(ctx: CordisContext): void {
  const config = getService(ctx,SPEECH_SETTINGS);
  const methods = getService(ctx,serviceKey<Registry>(METHODS));
  if (!config || !methods) return;
  const host = new SpeechDelivery(methods,config);
  const texts = requireService(ctx, serviceKey<ContextTextsService>("context.texts"), "Session prompt");
  const removeText = texts.register({ id: `system/${PROMPT_ID}`, text: ENGLISH_LEARNING_PROMPT, variables: [], resident: false, owner: { kind: "builtin", pluginId: PLUGIN_ID } });
  ctx.effect?.(() => removeText, "session-prompt.text");
  const service = new EnglishLearningService(ctx, host);
  provideService(ctx, ENGLISH_LEARNING_SERVICE, service);
  ctx.effect?.(()=>registerSpeechMethods(methods,service,host),"english-learning.methods");
  ctx.effect?.(() => () => service.dispose(), "english-learning");
}
