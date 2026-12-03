import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { SPACE_SERVICE } from "@actspace/space";
import { SUBSCRIPTION_SERVICE } from "./service-keys.js";
import { createSubscriptionSkeleton } from "./service.js";

export const inject = Object.freeze(["space.service"] as readonly string[]);

export function apply(ctx: CordisContext): void {
  // 订阅服务把外部事件交给 Space 服务投递；Space 服务不反过来依赖订阅，两边不成环。
  requireService(ctx, SPACE_SERVICE, "Subscription plugin");
  const service = createSubscriptionSkeleton();
  provideService(ctx, SUBSCRIPTION_SERVICE, service);
}
