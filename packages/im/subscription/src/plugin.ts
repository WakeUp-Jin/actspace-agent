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
    space,
    getText: (id, variables) => texts.get(id, variables),
  });
  provideService(ctx, SUBSCRIPTION_SERVICE, service);
  ctx.effect?.(() => () => service.dispose());
  await service.open();
}
