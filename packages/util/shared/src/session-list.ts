// 会话列表的条目和分页类型。桌面端 IPC 和 Host 端统计读取服务（`@actspace/stats-read-model`）都用，
// 所以放在 `ipc/` 之外。

import type { HostConnectionState } from "./host-protocol";
import type { MainAgentForm } from "./runtime-v2/runtime";
import type { SessionWorktreeContext } from "./session";
import type { UsageReadModelInfo } from "./usage-statistics";

/** 仅供缺少标题时展示，不写入会话元数据，也不据此判断标题是否手动设置。 */
export const SESSION_TITLE_PLACEHOLDER = "新会话";

export type ComposerMode = "chat" | "plan" | "agent";

export type SessionListItem = {
  ownerAgentId?: string;
  space?: import("./space/common").SessionSpaceRef;
  hostId?: string;
  hostName?: string;
  connectionState?: HostConnectionState;
  /** Runtime session admission facts used by optional session capabilities. */
  accessState?: "read-write" | "degraded" | "browse-only" | "corrupt";
  isChildSession?: boolean;
  /** Query-only hint. False avoids recovering inactive background history for badges. */
  hasPendingTasks?: boolean;
  id: string;
  title: string;
  updatedAt: string;
  agentRunCount: number;
  agentForm?: MainAgentForm;
  agentMode?: ComposerMode;
  agentModeRevision?: number;
  /** workspace registry 的稳定 id；旧 session 可能缺失。 */
  workspaceId?: string;
  /** 创建会话时的工作区根目录；旧 session 缺这个字段时由前端视作 default workspace。 */
  workspaceRoot?: string;
  /** Worktree 会话的隔离执行上下文；普通会话缺省。 */
  worktree?: SessionWorktreeContext;
  /** 用户是否把该会话钉到 Pinned 分区。 */
  pinned?: boolean;
  /** 用户是否把该会话归档。 */
  archived?: boolean;
  /** 侧边对话所属的主会话；左侧会话栏不单独列出这类会话。 */
  sideChatParentId?: string;
  /** 主会话下未归档的侧边对话数量；0 时省略。 */
  sideChatCount?: number;
};

export type SessionListPageInput = { hostId?: string; workspaceRoot?: string; pinned?: boolean; after?: string; search?: string; limit?: number };
export type SessionListPage = { nextCursor?: string; items: SessionListItem[]; groups: { hostId?: string; workspaceRoot: string; pinned: boolean; hasMore: boolean }[]; indexing: boolean; failed: number; readModel?: UsageReadModelInfo };
