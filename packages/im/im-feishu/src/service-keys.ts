import { serviceKey } from "@actspace/cordis-adapter";
import type { FeishuSourceService } from "./service.js";

/** 这个来源包提供的服务 id；订阅服务不依赖它，只经 `registerSource` 拿到来源。 */
export const IM_FEISHU_SERVICE_ID = "im.feishu";
export const IM_FEISHU_SERVICE = serviceKey<FeishuSourceService>(IM_FEISHU_SERVICE_ID);
