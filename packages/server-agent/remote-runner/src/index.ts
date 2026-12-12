import { serviceKey } from "@actspace/cordis-adapter";
import type { RemoteServerPort } from "./types.js";

export { abandonInterruptedRemoteTurn, runRemoteTurn, OFFLINE_MESSAGE } from "./turn.js";
export { reconcileRemoteStops } from "./stop.js";
export { ApprovalMirror, type ApprovalMirrorOptions } from "./approval.js";
export { buildRemotePrompt, createRemotePromptState, SERVER_MEMBER_FALLBACK, SERVER_MEMBER_TEXT_ID, type RemotePromptPorts, type RemotePromptState } from "./prompt.js";
export { interruptedRemoteTurnOf, isMemberRemoteSessionId, mirroredIdsOf, remoteSessionIdFor, remoteSessionOf, type InterruptedRemoteTurn, type MirroredIds, type RemoteSessionRef } from "./state.js";
export type {
  RemoteApprovalPort,
  RemoteLiveEvent,
  RemotePermissionMode,
  RemotePrompt,
  RemoteRunReason,
  RemoteServerPort,
  RemoteSession,
  RemoteSupplementPort,
  RemoteTurnInput,
  RemoteTurnResult,
} from "./types.js";

/** Host 服务 id：桌面主进程提供 `RemoteServerPort`（服务器连接、调用、事件）。 */
export const REMOTE_SERVER_PORT_ID = "remote-runner.server-port";
export const REMOTE_SERVER_PORT = serviceKey<RemoteServerPort>(REMOTE_SERVER_PORT_ID);
