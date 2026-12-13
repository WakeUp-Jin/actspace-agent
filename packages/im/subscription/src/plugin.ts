import { getService as optionalService, serviceKey as methodKey } from "@actspace/cordis-adapter";
import { METHODS, type Registry as MethodRegistry } from "@actspace/host-methods";
import { registerSubscriptionMethods } from "./host-methods.js";
import { provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService } from "@actspace/shared";
import { SPACE_SERVICE } from "@actspace/space";
import { SUBSCRIPTION_HOST_PORT, SUBSCRIPTION_SERVICE } from "./service-keys.js";
import { createSubscriptionService } from "./service.js";
import { TEXTS } from "./texts.js";

export const inject = Object.freeze([
  "space.service",
  "actspace.host.subscription",
  "context.texts",
] as readonly string[]);

export async function apply(ctx: CordisContext): Promise<void> {
  const space = requireService(ctx, SPACE_SERVICE, "Subscription plugin");
  const host = requireService(ctx, SUBSCRIPTION_HOST_PORT, "Subscription plugin");
  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), "Subscription plugin");
  for (const entry of TEXTS) ctx.effect?.(() => texts.register(entry), "subscription.text");
  const service = createSubscriptionService({
    dataRoot: host.dataRoot,
    secrets: host.secrets,
    onError: message => ctx.logger?.error(message),
    space,
    getText: (id, variables) => texts.get(id, variables),
  });
  provideService(ctx, SUBSCRIPTION_SERVICE, service);
  const methods = optionalService(ctx,methodKey<MethodRegistry>(METHODS));
  if(methods) ctx.effect?.(()=>registerSubscriptionMethods(methods,service),"host.methods");
  ctx.effect?.(() => () => service.dispose());
  await service.open();
}
