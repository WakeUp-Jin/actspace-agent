import type { ApprovalRequest, RuntimeSessionListItem } from "@actspace/shared/runtime-v2";
import type { HostView } from "../../connection/hosts-store";
import { approvalSummary, rowStatus, sessionTitle, workspaceOf, type RowStatus } from "../../sessions/session-row-model";
import { isUnread } from "../../sessions/unread-store";

const pad = (value: number) => String(value).padStart(2, "0");
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** 列表右侧的时间：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 / M/D（前端规范 §6.1）。 */
export function formatListTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 1) return "昨天";
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export type ListRow = {
  readonly item: RuntimeSessionListItem;
  readonly title: string;
  readonly status: RowStatus;
  readonly snippet: string;
  readonly time: string;
};

export const STATUS_WORD: Readonly<Record<RowStatus, string>> = { approval: "等你审批", running: "运行中", unread: "已完成", idle: "空闲" };

/**
 * 当前服务器的列表行：等你审批的在最上面，其余按 updatedAt 倒序。
 * 摘要只用已有数据：审批摘要或工作区名（Host 没有「最后一句回复」）。
 */
export function buildListRows(input: { readonly sessions: readonly RuntimeSessionListItem[]; readonly host: HostView; readonly seen: Readonly<Record<string, string>>; readonly openSessionId?: string | null; readonly now?: Date }): ListRow[] {
  const { sessions, host, seen, openSessionId = null, now = new Date() } = input;
  const workspaces = host.description?.workspaces ?? [];
  const rows = sessions.map<ListRow>(item => {
    const requests: readonly ApprovalRequest[] = host.approvals.get(item.sessionId) ?? [];
    const status = rowStatus({ approvals: requests.length, running: host.running.has(item.sessionId), unread: isUnread(host.hostId, item.sessionId, item.updatedAt, openSessionId, seen) });
    const snippet = status === "approval" && requests[0] ? approvalSummary(requests[0]) : workspaceOf(item.workspaceRoot, workspaces).name;
    return { item, title: sessionTitle(item), status, snippet, time: formatListTime(item.updatedAt, now) };
  });
  const rank = (row: ListRow) => (row.status === "approval" ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.item.updatedAt < b.item.updatedAt ? 1 : a.item.updatedAt > b.item.updatedAt ? -1 : 0));
}

/** 汇总行：「1 个等你 · 3 个运行中 · 2 个完成」，没有的项不显示。 */
export function summarize(rows: readonly ListRow[]): { readonly waiting: number; readonly running: number; readonly done: number } {
  return {
    waiting: rows.filter(row => row.status === "approval").length,
    running: rows.filter(row => row.status === "running").length,
    done: rows.filter(row => row.status === "unread").length,
  };
}
