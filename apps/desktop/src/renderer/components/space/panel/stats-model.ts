// 「统计」标签的纯函数：数字写法、时间行、各块要显示的行。口径和写法见 docs/design-docs/多智能体协作/front-space-统计.md §2–§3。
// 金额、Token、时长的格式化复用「设置 › 使用统计」的一套（stats-format），这里只管 Space 统计自己的组合。
import type { AgentModelRef, BoardTaskStatus, SpaceStats, SpaceStatsAgent, SpaceStatsBoard, SpaceStatsBoardMember, SpaceStatsMessages, SpaceStatsModel, SpaceStatsTools, SpaceStatsUsage } from "@actspace/shared";
import { fmtDuration, fmtInt, fmtTokens, fmtUsd } from "../../stats/stats-format";
import { billedInputTokens, formatCacheHitPercent } from "../../composer/composer-stats";
import type { UsableModelView } from "@actspace/shared";
import type { SpaceModel } from "../model/space-store";
import { toolLabelOf } from "../../settings/tool-catalog";
import { modelLabelOf } from "../roster/agent-model-options";

const DAY_MS = 86_400_000;
const REMOVED_FALLBACK_NAME = "已移出的成员";
/** 有请求缺定价时的写法（文案规范 §5）：不给偏小的数。 */
export const PARTIAL_UNKNOWN = "部分未知";

// ---------- 数字 ----------

/** 花费：有请求缺定价时写「部分未知」；否则和设置页一样的美元写法。 */
export function costText(usage: Pick<SpaceStatsUsage, "costUsd" | "unknownCostRequestCount">): string {
  return usage.unknownCostRequestCount > 0 ? PARTIAL_UNKNOWN : fmtUsd(usage.costUsd);
}

export const tokenText = (usage: Pick<SpaceStatsUsage, "totalTokens">): string => fmtTokens(usage.totalTokens);

/** 缓存命中（和设置页同一个算法）；没有计费输入时没有这个数。 */
export function cacheHitText(usage: Pick<SpaceStatsUsage, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens">): string | null {
  const percent = formatCacheHitPercent(usage.cacheReadTokens, billedInputTokens(usage));
  return percent === null ? null : `${percent}%`;
}

/** 干活时长；真实的零写 0，不写「0ms」。 */
export const busyText = (ms: number): string => (ms > 0 ? fmtDuration(ms) : "0");

// ---------- 时间行 ----------

const monthDay = (date: Date, now: Date): string => `${date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`}${date.getMonth() + 1}月${date.getDate()}日`;
const dayStart = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** 「12月4日建 · 2 天」；当天建的写「今天建」；已归档写「12月4日建 · 12月6日归档」。 */
export function sinceLine(createdAt: string, archivedAt: string | undefined, now: Date = new Date()): string {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return "";
  const archived = archivedAt ? new Date(archivedAt) : null;
  if (archived && !Number.isNaN(archived.getTime())) return `${monthDay(created, now)}建 · ${monthDay(archived, now)}归档`;
  const days = Math.round((dayStart(now) - dayStart(created)) / DAY_MS);
  return days <= 0 ? "今天建" : `${monthDay(created, now)}建 · ${days} 天`;
}

// ---------- 四个总数 ----------

export type StatsTile = { readonly key: "cost" | "tokens" | "busy" | "runs"; readonly label: string; readonly value: string; readonly sub?: string };

export function totalTiles(totals: SpaceStats["totals"]): readonly StatsTile[] {
  const hit = cacheHitText(totals.usage);
  return [
    { key: "cost", label: "花费", value: costText(totals.usage) },
    { key: "tokens", label: "Token", value: tokenText(totals.usage), ...(hit ? { sub: `缓存命中 ${hit}` } : {}) },
    { key: "busy", label: "干活时长", value: busyText(totals.busyMs) },
    { key: "runs", label: "轮次", value: fmtInt(totals.runs), ...(totals.failedRuns > 0 ? { sub: `失败 ${fmtInt(totals.failedRuns)}` } : {}) },
  ];
}

// ---------- 按 Agent ----------

export type AgentRow = {
  readonly key: string;
  readonly agent: SpaceStatsAgent;
  readonly cost: string;
  readonly busy: string;
  readonly runs: string;
  readonly subagents: string;
};

export function agentRows(agents: readonly SpaceStatsAgent[]): readonly AgentRow[] {
  return agents.map((agent, index) => ({
    key: agent.role === "coordinator" ? "coordinator" : `${agent.agentId ?? agent.name}:${index}`,
    agent,
    cost: costText(agent.usage),
    busy: busyText(agent.busyMs),
    runs: fmtInt(agent.runs),
    subagents: fmtInt(agent.subagents),
  }));
}

// ---------- 消息往来 ----------

export type MessageRow = {
  readonly key: "to-members" | "to-coordinator" | "external-in" | "external-out";
  readonly from: string;
  readonly to: string;
  readonly count: string;
  readonly sub?: string;
};

/** 来源标识翻成显示名（没有就原样写）。 */
export type SourceLabel = (source: string) => string | undefined;

export function messageRows(messages: SpaceStatsMessages, sourceLabel: SourceLabel = () => undefined): readonly MessageRow[] {
  const bySource = messages.externalBySource.filter((item) => item.count > 0).map((item) => `${sourceLabel(item.source) ?? item.source} ${fmtInt(item.count)}`).join(" · ");
  return [
    { key: "to-members", from: "协调 Agent", to: "成员", count: fmtInt(messages.coordinatorToMembers) },
    { key: "to-coordinator", from: "成员", to: "协调 Agent", count: fmtInt(messages.membersToCoordinator), ...(messages.membersResults > 0 ? { sub: `其中交结果 ${fmtInt(messages.membersResults)}` } : {}) },
    { key: "external-in", from: "外面", to: "协调 Agent", count: fmtInt(messages.externalToCoordinator), ...(bySource ? { sub: bySource } : {}) },
    { key: "external-out", from: "协调 Agent", to: "外面", count: fmtInt(messages.coordinatorToExternal) },
  ];
}

// ---------- 看板任务 ----------

/** 图例顺序和写法（和看板面板里的「已派 / 做完」不同，这里按统计设计文档）。 */
export const BOARD_LEGEND: readonly { readonly status: BoardTaskStatus; readonly label: string }[] = [
  { status: "done", label: "完成" },
  { status: "in-progress", label: "在做" },
  { status: "assigned", label: "待开始" },
  { status: "blocked", label: "卡住" },
  { status: "cancelled", label: "取消" },
];

/** 横条和图例的分段：件数为 0 的不进。 */
export function boardSegments(board: SpaceStatsBoard): readonly { readonly status: BoardTaskStatus; readonly label: string; readonly count: number }[] {
  return BOARD_LEGEND.map((item) => ({ ...item, count: board.byStatus[item.status] })).filter((item) => item.count > 0);
}

/** 标题右边：「12 件 · 平均 42.0 分做完」；还没有做完的任务就只写「N 件」；没有任务时不写。 */
export function boardHeadRight(board: SpaceStatsBoard): string {
  if (board.total === 0) return "";
  return board.averageDoneMs !== undefined && board.averageDoneMs > 0 ? `${fmtInt(board.total)} 件 · 平均 ${fmtDuration(board.averageDoneMs)}做完` : `${fmtInt(board.total)} 件`;
}

/** 每个成员一行「d 完成 · p 在做」；更早移出、没留名字的几个成员合并成一行。 */
export function mergeBoardMembers(members: readonly SpaceStatsBoardMember[]): readonly SpaceStatsBoardMember[] {
  const merged: SpaceStatsBoardMember[] = [];
  let fallbackAt = -1;
  for (const member of members) {
    if (!(member.removed && member.name === REMOVED_FALLBACK_NAME)) {
      merged.push(member);
      continue;
    }
    if (fallbackAt < 0) {
      fallbackAt = merged.length;
      merged.push(member);
      continue;
    }
    const first = merged[fallbackAt]!;
    merged[fallbackAt] = { ...first, done: first.done + member.done, inProgress: first.inProgress + member.inProgress };
  }
  return merged;
}

export const boardMemberText = (member: Pick<SpaceStatsBoardMember, "done" | "inProgress">): string => `${fmtInt(member.done)} 完成 · ${fmtInt(member.inProgress)} 在做`;

// ---------- 工具、模型 ----------

/** 标题右边：「612 次 · 失败 9 · 等审批 14.0 分」；失败、等审批为 0 时那一段不写。 */
export function toolsHeadRight(tools: Pick<SpaceStatsTools, "calls" | "failed" | "approvalWaitMs">): string {
  return [
    `${fmtInt(tools.calls)} 次`,
    ...(tools.failed > 0 ? [`失败 ${fmtInt(tools.failed)}`] : []),
    ...(tools.approvalWaitMs > 0 ? [`等审批 ${fmtDuration(tools.approvalWaitMs)}`] : []),
  ].join(" · ");
}

/** 灰色横条的宽度（0–100）：按这一组里最大的值定满格。 */
export function barPercents(values: readonly number[]): readonly number[] {
  const max = Math.max(0, ...values);
  return values.map((value) => (max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0));
}

export type BarRow = { readonly key: string; readonly name: string; readonly value: string; readonly percent: number };

export function toolRows(tools: Pick<SpaceStatsTools, "top">): readonly BarRow[] {
  const top = tools.top.slice(0, 4);
  const percents = barPercents(top.map((tool) => tool.calls));
  return top.map((tool, index) => ({ key: tool.name, name: toolLabelOf(tool.name), value: fmtInt(tool.calls), percent: percents[index] ?? 0 }));
}

/** 模型名和 Agent 卡片上的写法一样（`modelLabelOf`）；可用列表里没有的去掉前缀原样写。 */
export function modelRows(models: readonly SpaceStatsModel[], usable: readonly UsableModelView[] | null = null): readonly BarRow[] {
  const percents = barPercents(models.map((model) => model.costUsd));
  return models.map((model, index) => ({ key: `${model.model}:${index}`, name: modelLabelOf({ model: model.model as AgentModelRef["model"], thinking: null }, usable), value: costText(model), percent: percents[index] ?? 0 }));
}

// ---------- 什么时候重读 ----------

/**
 * 「Space 有没有变化」的指纹：最新一条消息的顺序号、看板版本、各成员状态。指纹变了统计就按节流重读；
 * 只看这几个值，不遍历消息和任务，工作量和对话长度无关。
 */
export function statsChangeKey(model: Pick<SpaceModel, "detail" | "messages" | "board">): string {
  const messages = model.messages.status === "ready" ? model.messages.value : [];
  const lastSeq = messages.length > 0 ? messages[messages.length - 1]!.seq : 0;
  const boardVersion = model.board.status === "ready" ? model.board.value.version : -1;
  const detail = model.detail;
  const status = detail ? [detail.coordinator.status, ...detail.members.map((member) => `${member.agentId}:${member.status}`)].join(",") : "";
  return `${lastSeq}|${boardVersion}|${status}`;
}
