import type { SessionSpaceRef } from "@actspace/shared";
import { SERVER_WORKER_TOOL_DEFINITIONS } from "@actspace/tool-space/definitions";

export const SPACE_REMOTE_TOOL_NAMES: ReadonlySet<string> = new Set(SERVER_WORKER_TOOL_DEFINITIONS.map(definition => definition.name));
export function isSpaceMemberSession(space: SessionSpaceRef | undefined): boolean {
  return !!space?.binding && space.role === "worker" && space.spaceId === space.binding.spaceId;
}
