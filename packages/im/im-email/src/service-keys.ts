import { serviceKey } from "@actspace/cordis-adapter";
import type { EmailSourceService } from "./service.js";

/** 这个来源包提供的服务 id；订阅服务不依赖它，只经 `registerSource` 拿到来源。 */
export const IM_EMAIL_SERVICE_ID = "im.email";
export const IM_EMAIL_SERVICE = serviceKey<EmailSourceService>(IM_EMAIL_SERVICE_ID);
