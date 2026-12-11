import type { SessionHandle } from "@actspace/session-persistence";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { AgentModelRef, SessionOwnershipInput, SessionWorktreeContext } from "@actspace/shared";
import type { HostConnectionState } from "@actspace/shared/host-protocol";
import type { WakeSessionOptions } from "@actspace/agent-service";

/** Host operations are resolved lazily: space.service is itself shared into agent.runtime. */
export interface SpaceRuntimePort {
  create(workDir: string | undefined, ownership: SessionOwnershipInput, worktree?: SessionWorktreeContext): Promise<string>;
  open(sessionId: string): Promise<SessionHandle>;
  prepare(session: SessionHandle, model: AgentModelRef | null): Promise<void> | void;
  wakeSession(sessionId: string, options: WakeSessionOptions): Promise<void>;
  wakePendingSessions(ids: Iterable<string>, options: WakeSessionOptions): Promise<void>;
  hold(sessionId: string): () => void;
  stop(sessionId: string): Promise<void>;
  archive(sessionId: string): Promise<void>;
  workspace(sessionId: string, workDir: string | undefined): Promise<void>;
  /** Switch one session's permission mode. Same mode returns at once; a held session (archived Space) rejects with SESSION_BUSY. */
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>;
  transcriptPath?(sessionId: string): string | undefined;
}

/** 一台服务器现在的样子，桌面主进程从连接和最近一次 `host.describe` 里取。 */
export type SpaceServerStatus = {
  readonly state: HostConnectionState;
  /** `host.describe` 的 `capabilities.spaceMember`；旧服务器（没有这个能力）是 false。 */
  readonly spaceMember: boolean;
};

/** 电脑上的文件发到服务器成员那边：桌面主进程用 `uploads.begin/write/finish` 上传，再调 `files.place`。 */
export type SpaceServerFileSend = {
  readonly hostId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  /** 收件成员在电脑上的那条成员会话；主进程据此找到它的远程会话（没有就建）。 */
  readonly memberSessionId: string;
  /** 已经检查过的电脑上的文件：真实路径、普通文件、不超过 20 MiB。 */
  readonly filePath: string;
  /** 落到服务器上用的文件名（不含目录）。 */
  readonly name: string;
  readonly description?: string;
};

/**
 * 桌面主进程给 Space 服务的两个端口（Host 服务 `space.server-port`，D 实现）。
 * 每次用的时候才取，没有这个服务的应用（命令行）里服务器 Agent 加不进 Space。
 */
export interface SpaceServerPort {
  /** 查服务器；设置里没有这台服务器返回 undefined。读内存，不发请求。 */
  status(hostId: string): SpaceServerStatus | undefined;
  /** 返回文件在服务器工作区里的路径（`files.place` 的结果）。 */
  sendFile(input: SpaceServerFileSend): Promise<{ readonly path: string }>;
}

/** 收到服务器发来的文件：分块读出来，这里校验大小和 sha256 后写进库。 */
export type SpaceReceiveFileInput = {
  /** 发件成员在电脑上的那条成员会话。名字、Space、服务器都从它认出来，不信任参数。 */
  readonly sessionId: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly description?: string;
  readonly chunks: AsyncIterable<Uint8Array>;
};
export type SpaceSendFileToServerInput = {
  /** 协调 Agent 的会话。 */
  readonly sessionId: string;
  /** 绝对路径，或相对 Space 工作目录。 */
  readonly path: string;
  /** 服务器成员的 id 或名字。 */
  readonly to: string;
  readonly description?: string;
};
