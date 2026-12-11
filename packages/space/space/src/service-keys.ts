import { serviceKey } from "@actspace/cordis-adapter";
import { SPACE_SERVICE_ID } from "@actspace/shared";

import type { SpaceManager } from "./service.js";
import type { SpaceServerPort } from "./ports.js";

/** 服务 id 和接口在 `@actspace/shared`（Harness 里的 tool-space 也只看接口）；这里声明提供方的取用键。 */
export const SPACE_SERVICE = serviceKey<SpaceManager>(SPACE_SERVICE_ID);

/** 桌面主进程提供的服务器端口（可选的 Host 能力，Space 用的时候才取）。 */
export const SPACE_SERVER_PORT = serviceKey<SpaceServerPort>("space.server-port");
