import { upsertStreamingTool, type StreamingState } from "@actspace/client/live";
import type { PendingApprovalInfo } from "@actspace/shared";

// 恢复出来的待答审批挂回 live run（刷新、切回、同轮重订阅重置之后）。
// 借手审批的 `origin`（服务、实际工具）是请求顶层的事实：批准后不能再靠待答查询取，所以随工具条目一起保留，
// 运行行才认得出在哪台服务上执行什么工具。Bash 行的标题和预览已经写了「服务名 · 实际工具」，不再带，避免重复；本机审批没有 origin。

type Carried = { origin?: PendingApprovalInfo["origin"] };

/** 把一条待答审批挂到 run 状态里（同一个请求重复挂回是幂等的）。 */
export function attachRestoredApproval(state: StreamingState, pending: PendingApprovalInfo): void {
  const recovery = pending.recovery;
  if (!recovery) return;
  upsertStreamingTool(state, recovery.toolCallId, pending.toolName, recovery.preview);
  Object.assign(state.activeTools.get(recovery.toolCallId)!, {
    approvalPending: true, approvalRequestId: pending.requestId, approvalReason: pending.reason,
    approvalSummary: pending.summary, approvalScope: recovery.approvalScope,
    ...(pending.origin && recovery.preview.kind !== "bash" ? { origin: pending.origin } : {}),
  });
}

/** 同轮重置：旧状态里仍待答（未终态、请求号没被答掉）的审批工具带到新状态，保留原有的字段和来源。 */
export function carryPendingApprovals(from: StreamingState, to: StreamingState, settled: ReadonlySet<string>): void {
  for (const [toolCallId, tool] of from.activeTools) {
    if (!tool.approvalPending || tool.terminalStatus || (tool.approvalRequestId && settled.has(tool.approvalRequestId))) continue;
    upsertStreamingTool(to, toolCallId, tool.toolName, tool.preview);
    const { origin } = tool as typeof tool & Carried;
    Object.assign(to.activeTools.get(toolCallId)!, {
      approvalPending: true, approvalRequestId: tool.approvalRequestId, approvalReason: tool.approvalReason,
      approvalSummary: tool.approvalSummary, approvalScope: tool.approvalScope,
      ...(origin ? { origin } : {}),
    });
  }
}
