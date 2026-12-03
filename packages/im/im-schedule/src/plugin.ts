import { provideService, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE } from "@actspace/subscription";
import { IM_SCHEDULE_SERVICE } from "./service-keys.js";
import { createScheduleSourceSkeleton } from "./service.js";

export const inject = Object.freeze(["im.subscription"]);

/** 骨架：只确认订阅服务在，再提供自己的状态服务。H 在这里经 `registerSource` 把来源登记进订阅服务。 */
export function apply(ctx: CordisContext): void {
  requireService(ctx, SUBSCRIPTION_SERVICE, "im-schedule");
  provideService(ctx, IM_SCHEDULE_SERVICE, createScheduleSourceSkeleton());
}
