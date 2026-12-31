import type { SessionHandle } from "@actspace/session-persistence";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { AgentModelRef, SessionOwnershipInput, SessionWorktreeContext } from "@actspace/shared";
import type { MemberBinding } from "@actspace/shared/host-protocol";
import type { WakeSessionOptions } from "@actspace/agent-service";

/** Host operations are resolved lazily: space.service is itself shared into agent.runtime. */
export interface SpaceRuntimePort {
  create(workDir: string, ownership: SessionOwnershipInput, worktree?: SessionWorktreeContext): Promise<string>;
  open(sessionId: string): Promise<SessionHandle>;
  prepare(session: SessionHandle, model: AgentModelRef | null): Promise<void> | void;
  clearModelOverride(session: SessionHandle): Promise<(() => Promise<void>) | undefined>;
  wakeSession(sessionId: string, options: WakeSessionOptions): Promise<void>;
  wakePendingSessions(ids: Iterable<string>, options: WakeSessionOptions): Promise<void>;
  hold(sessionId: string): () => void;
  stopRun(sessionId: string, runId: string): Promise<boolean>;
  stop(sessionId: string): Promise<void>;
  archive(sessionId: string): Promise<void>;
  workspace(sessionId: string, workDir: string): Promise<void>;
  /** Switch one session's permission mode. Same mode returns at once; a held session (archived Space) rejects with SESSION_BUSY. */
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>;
  transcriptPath?(sessionId: string): string | undefined;
}

/** 收到服务器发来的文件：分块读出来，这里校验大小和 sha256 后写进库。 */
export type SpaceReceiveFileInput = {
  readonly binding: MemberBinding;
  readonly callId?: string;
  readonly deliveryId: string;
  readonly sessionId: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly description?: string;
  readonly chunks: AsyncIterable<Uint8Array>;
};
export type SpaceSendFileToServerInput = {
  readonly deliveryId?: string;
  /** 协调 Agent 的会话。 */
  readonly sessionId: string;
  /** 绝对路径，或相对 Space 工作目录。 */
  readonly path: string;
  /** 服务器成员的 id 或名字。 */
  readonly to: string;
  readonly description?: string;
};
