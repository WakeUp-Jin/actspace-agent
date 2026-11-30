import { ACTSPACE_SERVICE_DEFINITIONS, bindServiceType, serviceKey } from "@actspace/cordis-adapter";
import type { SessionForkArtifactPort } from "./session-persistence.js";
import type { SessionStoreService } from "./session-store.js";

// 这个文件只放服务定义，对实现只做类型引用：别的包引这里的定义时，不会把 SessionStore 一起带进产物。

/** Host 提供的产物存储里，fork 会话时要用到的那部分；Host 不提供时 fork 不复制产物。 */
export const SESSION_FORK_ARTIFACTS_HOST_PORT = serviceKey<SessionForkArtifactPort>("host.artifacts");

export const SESSION_STORE_SERVICE = bindServiceType<SessionStoreService>(ACTSPACE_SERVICE_DEFINITIONS.sessionStore);
