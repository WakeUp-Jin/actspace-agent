export { manifest, TOOL_SPACE_PLUGIN_ID } from "./manifest.js";
export { apply, inject } from "./plugin.js";
export {
  COORDINATOR_ONLY_TOOLS,
  HISTORY_TOOL_NAME,
  NO_SPACE_TOOLS,
  SPACE_TOOL_NAMES,
  spaceToolPlan,
  type SpaceToolPlan,
} from "./gate.js";
export {
  TOOL_SPACE_BOARD_VIEW,
  TOOL_SPACE_DELIVERY_VIEW,
  TOOL_SPACE_ENGINE_AVAILABILITY,
  TOOL_SPACE_REMOTE_PORT,
  VISITOR_EXECUTORS,
  TOOL_SPACE_REMOTE_PORT_ID,
  type EngineAvailabilityService,
  TOOL_SPACE_ROSTER_VIEW,
  TOOL_SPACE_SERVICE,
  TOOL_SPACE_SESSIONS_VIEW,
  TOOL_SPACE_SPACE_VIEW,
  TOOL_SPACE_SUBSCRIPTION_VIEW,
  TOOL_SPACE_TRANSCRIPT_VIEW,
  type ToolSpaceService,
} from "./service-keys.js";
export {
  TEXTS,
  actspaceCommandManual,
  renderBoardNotices,
  renderRosterSummary,
  renderSpaceContext,
  workerRoleTextForCommands,
} from "./texts.js";
export * from "./definitions.js";
export { createSpaceOperations } from "./tools.js";
