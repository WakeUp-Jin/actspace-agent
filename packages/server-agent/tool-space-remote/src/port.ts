import { ACTSPACE_SERVICE_IDS, serviceKey, serviceView } from "@actspace/cordis-adapter";
import type { SessionSpaceRef } from "@actspace/shared";
import type { MemberOperation, PeerResponse } from "@actspace/shared/host-protocol";
import { SPACE_REMOTE_HOST_PORT_ID } from "./manifest.js";

export type SpaceRemoteSnapshot = { readonly id: string; readonly name: string; readonly size: number; readonly sha256: string; readonly mediaType: string };
export type SpaceRemoteHostPort = {
  online(pairingId: string): boolean;
  call(input: MemberOperation): Promise<PeerResponse>;
  snapshot(input: { readonly sessionId: string; readonly workspaceRoot: string; readonly path: string }): Promise<SpaceRemoteSnapshot>;
};
export const SPACE_REMOTE_HOST_PORT = serviceKey<SpaceRemoteHostPort>(SPACE_REMOTE_HOST_PORT_ID);

/** 会话服务只用文件头里的 `space`（创建时写入，不可变）；真实服务是否满足由 `@actspace/runtime` 的 `service-views.ts` 核对。 */
export const SPACE_REMOTE_SESSIONS_VIEW = serviceView<{
  activeMemberCall(sessionId: string): { context?: import("@actspace/shared/runtime-v2").RuntimeJsonValue } | undefined;
  memberCall(sessionId: string, runId: string): Pick<import("@actspace/shared/host-protocol").ServiceCall, "binding" | "callId"> | undefined;
  getOpen(sessionId: string): { readonly header: { readonly space?: SessionSpaceRef } } | undefined;
}>(ACTSPACE_SERVICE_IDS.sessionRuntime);
