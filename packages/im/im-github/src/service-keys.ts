import { serviceKey } from "@actspace/cordis-adapter";
import type { GitHubSourceService } from "./service.js";

/** 这个来源包提供的服务 id；订阅服务不依赖它，只经 `registerSource` 拿到来源。 */
export const IM_GITHUB_SERVICE_ID = "im.github";
export const IM_GITHUB_SERVICE = serviceKey<GitHubSourceService>(IM_GITHUB_SERVICE_ID);
