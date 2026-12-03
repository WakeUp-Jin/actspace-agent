import { serviceKey } from "@actspace/cordis-adapter";
import { SPACE_SERVICE_ID, type SpaceService } from "@actspace/shared";

/** 服务 id 和接口在 `@actspace/shared`（Harness 里的 tool-space 也只看接口）；这里声明提供方的取用键。 */
export const SPACE_SERVICE = serviceKey<SpaceService>(SPACE_SERVICE_ID);
