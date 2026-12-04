import { serviceKey } from "@actspace/cordis-adapter";
import type { ScheduleSourceService } from "./service.js";

/** 这个来源包提供的服务 id；订阅服务不依赖它，只经 `registerSource` 拿到来源。 */
export const IM_SCHEDULE_SERVICE_ID = "im.schedule";
export const IM_SCHEDULE_SERVICE = serviceKey<ScheduleSourceService>(IM_SCHEDULE_SERVICE_ID);
