import { type CordisContext, provideService, requireService } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { createWebhookSource } from "./service.js";
import { IM_WEBHOOK_SERVICE } from "./service-keys.js";

export const inject = Object.freeze(["im.subscription"]);

export function apply(ctx: CordisContext): void {
  const subscriptions = requireService(ctx, SUBSCRIPTION_SERVICE, "im-webhook");
  const source = createWebhookSource();
  const unregister = subscriptions.registerSource({
    definition: { kind: source.kind, displayName: "Webhook", configSchema: source.configSchema, supportsReply: false },
    plugin: source,
  });
  provideService(ctx, IM_WEBHOOK_SERVICE, source);
  ctx.effect?.(() => unregister, "im.webhook");
}
