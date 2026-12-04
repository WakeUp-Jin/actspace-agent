// 会话管理 IPC（`sessions.*`、`sideChat.*`）：列表、读取、创建、分叉、改名、钉住、归档、模式切换。
// 会话事件与投影类型本身在 `../session`。

import type { ModelKey } from "../model-config";
import type { RuntimeDesktopSessionProjection } from "../runtime-v2";
import type { PermissionMode } from "../runtime-v2/permission";
import type { MainAgentForm } from "../runtime-v2/runtime";
import type {
  ContextState,
  ContextUsageSnapshot,
  MessageBlock,
  SessionDiffSummary,
  SessionEvent,
  SessionMeta,
  SubAgentTranscriptRef,
} from "../session";
import type { ComposerMode } from "../session-list";

export type { MainAgentForm } from "../runtime-v2/runtime";

export type SessionRunLocation = "this_mac" | "worktree";

export type TurnExecutionContextInput = {
  runLocation: SessionRunLocation;
  workspaceId?: string;
  sourceWorkspaceRoot: string;
  /** This Mac 下是目标 checkout；Worktree 下是 base branch。 */
  branch?: string;
};



export type SessionListInput = {
  /** 缺省为 false：普通会话列表只返回未归档会话。 */
  archived?: boolean;
};

export type SessionRecord = {
  meta: SessionMeta;
  events: SessionEvent[];
  messageBlocks?: MessageBlock[];
  contextSnapshot?: ContextUsageSnapshot | null;
  contextState?: ContextState | null;
  diffSummary?: SessionDiffSummary;
};

export type SessionGetInput = {
  sessionId: string;
};

export type SessionPreviewInput = {
  sessionId: string;
};

export type SessionPreviewResult = {
  sessionId: string;
  workspaceId?: string;
  workspaceRoot?: string;
  model?: string;
  /** 旧 session / renderer 兼容字段。 */
  modelId?: string;
  /** 新写入的 provider-qualified 模型身份。 */
  modelKey?: ModelKey;
  contextSnapshot?: ContextUsageSnapshot | null;
};

export type SubAgentTranscriptGetInput = {
  transcriptRef: SubAgentTranscriptRef;
};

export type SessionCreateInput = {
  runLocation?: SessionRunLocation;
  /** Local checkout target, or the base branch of a new worktree. */
  branch?: string;
  /** Remote ownership is fixed when the Session is created. */
  hostId?: string;
  title?: string;
  agentForm?: MainAgentForm;
  agentMode?: ComposerMode;
  /** workspace registry 的稳定 id；与 workspaceRoot 一起写入 session meta。 */
  workspaceId?: string;
  /** 创建时指定 workspace 根目录；不传由主进程从 BootstrapState 自动注入。 */
  workspaceRoot?: string;
  /** 这条会话属于哪个 Agent（写成第一条 `session/agent-set`）；不传是底座。主进程按名册检查：只收全局 Agent，局部的要先「留下」。 */
  agentId?: string;
};

export type SessionForkInput = {
  sessionId: string;
  /** 从这一轮的助手回复分叉：保留到该轮结束；不传则整个会话分叉。 */
  turnId?: string;
};

/** 从主会话分出侧边对话：截到上一轮结束，默认 Plan 模式。 */
export type SideChatOpenInput = { parentSessionId: string };
export type SideChatOpenResult = {
  /** 原始投影；`apps/desktop/src/renderer/api/sessions.ts` 负责 `projectChatWindow`。 */
  session: RuntimeDesktopSessionProjection;
  inheritedTurnCount: number;
  /** 分出时主会话正在运行，那一轮没有带过来。 */
  runningTurnExcluded: boolean;
};
export type SideChatListInput = { parentSessionId: string };

export type SessionPinInput = {
  sessionId: string;
  pinned: boolean;
};

export type SessionPinResult = {
  ok: boolean;
  error?: string;
};

export type SessionRenameInput = {
  sessionId: string;
  title: string;
};

export type SessionRenameResult = {
  ok: boolean;
  error?: string;
};

export type SessionWorkspaceInput = {
  sessionId: string;
  workspaceId?: string;
  workspaceRoot?: string;
};

export type SessionWorkspaceResult = {
  ok: boolean;
  error?: string;
};

export type SessionPermissionModeInput = {
  sessionId: string;
  mode: PermissionMode;
};

export type SessionAgentModeInput = {
  sessionId: string;
  mode: ComposerMode;
  expectedRevision?: number;
};

export type SessionAgentModeResult = {
  ok: boolean;
  mode?: ComposerMode;
  revision?: number;
  error?: string;
};

export type SessionPermissionModeResult = {
  ok: boolean;
  mode?: PermissionMode;
  error?: string;
};

export type SessionArchiveInput = {
  sessionId: string;
  archived: boolean;
};

export type SessionArchiveResult = {
  ok: boolean;
  error?: string;
};

export type SessionArchiveManyInput = {
  sessionIds: string[];
};

export type SessionArchiveManyResult = {
  ok: boolean;
  archivedSessionIds: string[];
  failedSessionIds: string[];
};
