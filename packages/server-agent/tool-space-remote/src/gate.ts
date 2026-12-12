import type { SessionSpaceRef } from "@actspace/shared";
import { SERVER_WORKER_TOOL_DEFINITIONS } from "@actspace/tool-space/definitions";

export const SPACE_REMOTE_TOOL_NAMES: ReadonlySet<string> = new Set(SERVER_WORKER_TOOL_DEFINITIONS.map(definition => definition.name));
/** 只有文件头带 `space`（`sessions.create` 的 `spaceMember` 写进去的，角色 `worker`）的会话才有这四个工具。 */
export function isSpaceMemberSession(space: SessionSpaceRef | undefined): boolean {
  return space !== undefined && space.role === "worker";
}
