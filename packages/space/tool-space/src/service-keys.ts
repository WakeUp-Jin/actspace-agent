import { serviceKey, serviceView, ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import {
  ROSTER_SERVICE_ID,
  SPACE_BOARD_SERVICE_ID,
  SPACE_SERVICE_ID,
  SUBSCRIPTION_SERVICE_ID,
  TOOL_SPACE_SERVICE_ID,
  type RosterService,
  type SessionSpaceRef,
  type SpaceBoardService,
  type SpaceService,
  type SubscriptionService,
} from "@actspace/shared";
import type { AgentHistoryPage, AgentHistoryQuery } from "@actspace/session-transcript/query";
import type { SpaceToolPlan } from "./gate.js";

/**
 * 这个插件在 Harness 里运行，Space 的三个服务住在 Host。Harness 的产物里不能带它们的实现，所以不依赖
 * `@actspace/roster` 等包：服务 id 和接口在 `@actspace/shared`，这里只声明用到的那几个成员（`serviceView`），
 * 真实服务是否满足由 `@actspace/runtime` 的 `service-views.ts` 逐个核对。E、F 用到新成员时在这里加，并同步那个文件。
 */
export const TOOL_SPACE_SESSIONS_VIEW = serviceView<{
  getOpen(sessionId: string): { readonly header: { readonly space?: SessionSpaceRef } } | undefined;
}>(ACTSPACE_SERVICE_IDS.sessionRuntime);
export const TOOL_SPACE_SPACE_VIEW =
  serviceView<
    Pick<SpaceService, "sessionContext" | "syncInstructions" | "deliver" | "addMember" | "updateMember" | "suggestKeep"> & {
      workerGuidance(sessionId: string): Promise<string | undefined>;
      /** 成员是手时抛 `SERVER_IS_HAND`（派活前检查）。 */
      assertCanReceive(spaceId: string, agentId: string): void;
      /** 这个 Space 里开着的服务器成员（读内存）；执行 `send_file` 时检查。 */
      openServerMembers(spaceId: string): ReadonlyArray<{ readonly agentId: string; readonly name: string }>;
      /** 协调 Agent 把电脑上的文件发给服务器成员，返回服务器上的路径。 */
      sendFileToServer(input: {
        readonly sessionId: string;
        readonly deliveryId?: string;
        readonly path: string;
        readonly to: string;
        readonly description?: string;
      }): Promise<{ readonly path: string }>;
    }
  >(SPACE_SERVICE_ID);
/** 命令入口（`actspace space present`）登记交付：和 `present` 工具走同一份交付清单。 */
export const TOOL_SPACE_DELIVERY_VIEW = serviceView<{
  recordDelivery(input: { sessionId: string; path: string; description?: string }): Promise<{ deliveryId: string; path: string }>;
}>(SPACE_SERVICE_ID);
export const TOOL_SPACE_BOARD_VIEW =
  serviceView<
    Pick<
      SpaceBoardService,
      | "read"
      | "query"
      | "notices"
      | "openWorkOf"
      | "noticeDigest"
      | "addTask"
      | "planTasks"
      | "assignTask"
      | "updateTask"
      | "postNotice"
      | "withdrawNotice"
    >
  >(SPACE_BOARD_SERVICE_ID);
/**
 * `ownerOf` 只查内存里的对照表：每次请求前判断要不要给 `session_history` 都会用到。
 * `list` 和 `observe` 给协调 Agent 的名册摘要用：`observe` 维护一个内存版本号，名册没变就不再 `list`。
 */
export const TOOL_SPACE_ROSTER_VIEW =
  serviceView<Pick<RosterService, "get" | "agentOfSession" | "ownerOf" | "list" | "observe">>(ROSTER_SERVICE_ID);
/** 订阅模块是 Host 的可选能力：调用时 `getService`，没有就给写明原因的错误，不加进 `injects`。 */
export const TOOL_SPACE_SUBSCRIPTION_VIEW =
  serviceView<Pick<SubscriptionService, "replyExternal" | "propose">>(SUBSCRIPTION_SERVICE_ID);
/** 会话记录服务同样可选，提供本轮归属和只限调用会话所属 Agent 的历史查询。 */
export const TOOL_SPACE_TRANSCRIPT_VIEW = serviceView<{
  turnOwner(sessionId: string): string | undefined;
  queryOwnSessions(sessionId: string, query?: AgentHistoryQuery): Promise<AgentHistoryPage>;
}>("session.transcript");

/** 本插件提供的服务：给装配层和测试看一条会话能用什么。 */
export type ToolSpaceService = { planFor(sessionId: string): SpaceToolPlan };
export const TOOL_SPACE_SERVICE = serviceKey<ToolSpaceService>(TOOL_SPACE_SERVICE_ID);

/**
 * 外部引擎能不能用：可选的 Host 能力，调用时才读，没有就不检查。
 * 提供方是 agent-factory 插件（它能用驱动的 `detectEngine`）；这里只写 id 和成员，不依赖驱动包。
 */
export type EngineAvailabilityService = {
  availability(engine: string): Promise<{ readonly available: boolean; readonly reason?: string }>;
};
export const TOOL_SPACE_ENGINE_AVAILABILITY = serviceKey<EngineAvailabilityService>("external-engine.availability");

export const TOOL_SPACE_REMOTE_PORT_ID = "actspace.host.space-remote" as const;
export const TOOL_SPACE_REMOTE_PORT = serviceKey<{
  online(pairingId: string): boolean;
}>(TOOL_SPACE_REMOTE_PORT_ID);
export const VISITOR_EXECUTORS = serviceKey<{ get(name: string): import("@actspace/tool-runtime").ToolExecutor | undefined }>("tools.space.visitors");
