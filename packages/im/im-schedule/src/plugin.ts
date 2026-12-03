import { type CordisContext, provideService, requireService } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { createScheduleSource } from "./service.js";
import { IM_SCHEDULE_SERVICE } from "./service-keys.js";

export const inject = Object.freeze(["im.subscription"]);

export function apply(ctx: CordisContext): void {
  const subscriptions = requireService(ctx, SUBSCRIPTION_SERVICE, "im-schedule");
  const source = createScheduleSource();
  const unregister = subscriptions.registerSource({
    definition: { kind: source.kind, displayName: "定时", configSchema: source.configSchema, supportsReply: false },
    plugin: source,
  });
  provideService(ctx, IM_SCHEDULE_SERVICE, source);
  ctx.effect?.(() => unregister, "im.schedule");
}
