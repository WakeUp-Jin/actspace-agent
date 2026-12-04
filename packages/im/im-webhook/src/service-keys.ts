import { serviceKey } from "@actspace/cordis-adapter";
import type { WebhookSourceService } from "./service.js";

/** 这个来源包提供的服务 id；订阅服务不依赖它，只经 `registerSource` 拿到来源。 */
export const IM_WEBHOOK_SERVICE_ID = "im.webhook";
export const IM_WEBHOOK_SERVICE = serviceKey<WebhookSourceService>(IM_WEBHOOK_SERVICE_ID);
