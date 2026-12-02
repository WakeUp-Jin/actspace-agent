import type { ApprovalRequest, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import type { HostWorkspace } from "../connection/hosts-store";

// 列表行的纯函数模型（front-web-pwa客户端规范 §8.1）。
export type RowStatus = "approval" | "running" | "unread" | "idle";

export const UNTITLED = "新会话";

export function sessionTitle(item: Pick<RuntimeSessionListItem, "metadata">): string {
  return item.metadata.title?.trim() || UNTITLED;
}

/** 状态优先级：等待审批 > 运行中 > 未读 > 空闲。 */
export function rowStatus(input: { readonly approvals: number; readonly running: boolean; readonly unread: boolean }): RowStatus {
  return input.approvals > 0 ? "approval" : input.running ? "running" : input.unread ? "unread" : "idle";
}

/** 按 workspaceRoot 匹配 Host 发布的工作区；匹配不到取路径最后一段。 */
export function workspaceOf(root: string | null, workspaces: readonly HostWorkspace[]): { readonly id: string; readonly name: string } {
  const trimmed = (root ?? "").replace(/[\\/]+$/, "");
  const match = workspaces.find(item => item.path.replace(/[\\/]+$/, "") === trimmed);
  if (match) return { id: match.id, name: match.name };
  const name = trimmed.split(/[\\/]/).pop() || "未知工作区";
  return { id: trimmed || name, name };
}

/** 审批的一行摘要：命令类显示工具名，文件类显示动作和路径。 */
export function approvalSummary(request: ApprovalRequest): string {
  const resource = request.resources[0];
  if (resource?.kind === "file") {
    const verb = resource.access === "read" ? "读取" : resource.access === "delete" ? "删除" : "修改";
    return `${verb} ${resource.path.split(/[\\/]/).slice(-2).join("/")}`;
  }
  if (resource?.kind === "process") return `${request.toolName} · ${resource.dynamic ? "动态命令" : "执行命令"}`;
  return request.toolName;
}
