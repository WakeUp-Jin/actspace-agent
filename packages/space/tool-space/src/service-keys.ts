import { serviceKey, serviceView, ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import {
  ROSTER_SERVICE_ID,
  SPACE_BOARD_SERVICE_ID,
  SPACE_SERVICE_ID,
  TOOL_SPACE_SERVICE_ID,
  type RosterService,
  type SessionSpaceRef,
  type SpaceBoardService,
  type SpaceService,
} from "@actspace/shared";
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
  serviceView<Pick<SpaceService, "sessionContext" | "deliver" | "addMember" | "suggestKeep">>(SPACE_SERVICE_ID);
export const TOOL_SPACE_BOARD_VIEW =
  serviceView<
    Pick<SpaceBoardService, "read" | "noticeDigest" | "addTask" | "updateTask" | "postNotice" | "withdrawNotice">
  >(SPACE_BOARD_SERVICE_ID);
export const TOOL_SPACE_ROSTER_VIEW = serviceView<Pick<RosterService, "get" | "agentOfSession">>(ROSTER_SERVICE_ID);

/** 本插件提供的服务：给装配层和测试看一条会话能用什么。 */
export type ToolSpaceService = { planFor(sessionId: string): SpaceToolPlan };
export const TOOL_SPACE_SERVICE = serviceKey<ToolSpaceService>(TOOL_SPACE_SERVICE_ID);
