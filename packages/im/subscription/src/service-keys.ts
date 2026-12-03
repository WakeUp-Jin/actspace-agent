import { serviceKey } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE_ID, type SubscriptionService } from "@actspace/shared";

/** 服务 id 和接口在 `@actspace/shared`（Harness 里的 tool-space 也只看接口）；这里声明提供方的取用键。 */
export const SUBSCRIPTION_SERVICE = serviceKey<SubscriptionService>(SUBSCRIPTION_SERVICE_ID);
