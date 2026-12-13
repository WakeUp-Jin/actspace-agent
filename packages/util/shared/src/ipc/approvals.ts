// 审批与中止 IPC（`approvals.*`、`agent.abort`）。

import type { GrantLifetime, GrantSuggestion, PluginEditReview } from "../runtime-v2/permission";
import type { HandOrigin } from "../host-protocol/hand";
import type { ToolUiPreview } from "../session";

export type AbortAgentRunInput = {
  sessionId: string;
  agentRunId: string;
};

/** `hostId`：远端审批所在的 Host，main 按它路由（15 T10）；本机审批不带。 */
export type ApprovalDecideInput =
  | { requestId: string; hostId?: string; decision: "once" }
  | { requestId: string; hostId: string; decision: "full-access" }
  /** `reason`：用户在插件修改审批卡上写的拒绝原因，会回给 Agent。 */
  | { requestId: string; hostId?: string; decision: "deny"; reason?: string }
  | { requestId: string; hostId?: string; decision: "session"; suggestionId: string };

export type ApprovalDecideResult = {
  receipt?: import("../host-protocol/calls").ApprovalReceipt;
  ok: boolean;
  reason?: string;
};

export type ApprovalListPendingInput = {
  sessionId?: string;
};

export type PendingApprovalInfo = {
  requestId: string;
  /** 远端审批所在的 Host；本机审批没有。 */
  hostId?: string;
  /** Live recovery facts; absent on older hosts, never inferred from stale history. */
  recovery?: {
    agentRunId: string;
    toolCallId: string;
    preview: ToolUiPreview;
    approvalScope?: "browser_session";
  };
  toolName: string;
  summary: string;
  reason: string;
  riskLevel?: string;
  command?: string;
  createdAt: number;
  expiresAt: number;
  /** 插件修改审批（`plugin_edit_submit`）带的审阅内容；其他审批没有。 */
  review?: PluginEditReview;
  grantSuggestions?: readonly GrantSuggestion[];
  supportedLifetimes?: readonly GrantLifetime[];
  /** 调用发生在连接的服务器上：`toolName` 是服务器上的原工具名，卡片按它的样子显示，再加服务器标签。 */
  origin?: HandOrigin;
};
