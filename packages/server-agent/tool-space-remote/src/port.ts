import { ACTSPACE_SERVICE_IDS, serviceKey, serviceView } from "@actspace/cordis-adapter";
import type { SessionSpaceRef } from "@actspace/shared";
import type { DeskCallMethod } from "@actspace/shared/host-protocol";
import { SPACE_REMOTE_HOST_PORT_ID } from "./manifest.js";

export type SpaceRemoteSnapshot = { readonly id: string; readonly name: string; readonly size: number; readonly sha256: string; readonly mediaType: string };
export type SpaceTurnContext = { readonly system: string; readonly notices?: string };

/**
 * 服务器的 Host 给这个插件的端口（`createSpaceRemoteHostPort`，`@actspace/agent-host`）。
 * `call` 失败时抛出带字符串 `code` 的错误：`OFFLINE`（没有电脑在线）、`TIMEOUT`、`ABORTED`，或电脑回的错误码。
 */
export type SpaceRemoteHostPort = {
  /** 现在有没有电脑在线。 */
  online(): boolean;
  /** 发起一次电脑调用并等回答。 */
  call(input: { readonly sessionId: string; readonly method: DeskCallMethod; readonly params: Readonly<Record<string, unknown>>; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<unknown>;
  /** 把会话工作区里的一个文件做成快照（在工作区里、真实路径、不跟符号链接、普通文件、不超过 20 MiB）。 */
  snapshot(input: { readonly sessionId: string; readonly workspaceRoot: string; readonly path: string }): Promise<SpaceRemoteSnapshot>;
  /** 这个会话最近一次 `tasks.submit` 带来的 Space 上下文。 */
  turnContext(sessionId: string): SpaceTurnContext | undefined;
};
export const SPACE_REMOTE_HOST_PORT = serviceKey<SpaceRemoteHostPort>(SPACE_REMOTE_HOST_PORT_ID);

/** 会话服务只用文件头里的 `space`（创建时写入，不可变）；真实服务是否满足由 `@actspace/runtime` 的 `service-views.ts` 核对。 */
export const SPACE_REMOTE_SESSIONS_VIEW = serviceView<{
  getOpen(sessionId: string): { readonly header: { readonly space?: SessionSpaceRef } } | undefined;
}>(ACTSPACE_SERVICE_IDS.sessionRuntime);
