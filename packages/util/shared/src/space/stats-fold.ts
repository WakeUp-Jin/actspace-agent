import { BOARD_TASK_STATUSES, buildBoardTree, summarizeBoardTasks, type BoardTask } from "./board";
import type { SpaceMessageIndexEntry } from "./message";
import type { SpaceDetail } from "./space";
import type {
  SpaceStats,
  SpaceStatsAgent,
  SpaceStatsBoardMember,
  SpaceStatsMessages,
  SpaceStatsUsage,
  SpaceUsageStats,
} from "./stats";

/**
 * 统计的纯函数：消息方向计数、把统计库 / 消息 / 看板 / 成员名单拼成 `SpaceStats`。
 * Space 服务（逐条累加消息计数）、桌面主进程（`spaces.stats`）和界面的 mock 共用，口径只有一份。
 * 口径见 docs/design-docs/多智能体协作/front-space-统计.md §3。
 */

/** 早于「移出时留名字」功能被移出的成员：记录里只剩会话的所属 Agent，名字查不到。 */
const REMOVED_FALLBACK_NAME = "已移出的成员";
const COORDINATOR_NAME = "协调 Agent";

/**
 * 消息往来的方向计数。一条消息记一次，不管有几个收信人；成员之间的信、你直接打的字不在消息记录里，不算。
 * 逐条 `add`，`counts()` 是 O(来源数)。
 */
export class SpaceMessageCounter {
  #coordinatorToMembers = 0;
  #membersToCoordinator = 0;
  #membersResults = 0;
  #externalToCoordinator = 0;
  #coordinatorToExternal = 0;
  readonly #sources = new Map<string, number>();
  add(entry: Pick<SpaceMessageIndexEntry, "kind" | "from" | "to">): void {
    if (entry.kind === "external") {
      this.#externalToCoordinator += 1;
      const source = entry.from.kind === "external" ? entry.from.source : "";
      this.#sources.set(source, (this.#sources.get(source) ?? 0) + 1);
    } else if (entry.kind === "reply") this.#coordinatorToExternal += 1;
    else if (entry.kind === "result") {
      this.#membersToCoordinator += 1;
      this.#membersResults += 1;
    } else if (entry.from.kind === "coordinator") {
      if (entry.to.some((party) => party.kind === "agent")) this.#coordinatorToMembers += 1;
    } else if (entry.from.kind === "agent" && entry.to.some((party) => party.kind === "coordinator"))
      this.#membersToCoordinator += 1;
  }
  /** `externalBySource` 条数从多到少，同数按来源名。 */
  counts(): SpaceStatsMessages {
    return {
      coordinatorToMembers: this.#coordinatorToMembers,
      membersToCoordinator: this.#membersToCoordinator,
      membersResults: this.#membersResults,
      externalToCoordinator: this.#externalToCoordinator,
      externalBySource: [...this.#sources]
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)),
      coordinatorToExternal: this.#coordinatorToExternal,
    };
  }
}

const ZERO_USAGE: SpaceStatsUsage = {
  requestCount: 0,
  costUsd: 0,
  unknownCostRequestCount: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
};

export function addUsage(a: SpaceStatsUsage, b: SpaceStatsUsage): SpaceStatsUsage {
  return {
    requestCount: a.requestCount + b.requestCount,
    costUsd: a.costUsd + b.costUsd,
    unknownCostRequestCount: a.unknownCostRequestCount + b.unknownCostRequestCount,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

type Row = Omit<SpaceStatsAgent, "role" | "agentId" | "name" | "avatar" | "removed">;
const EMPTY_ROW: Row = { usage: ZERO_USAGE, busyMs: 0, runs: 0, failedRuns: 0, subagents: 0 };
function addRow(a: Row, b: Row): Row {
  return {
    usage: addUsage(a.usage, b.usage),
    busyMs: a.busyMs + b.busyMs,
    runs: a.runs + b.runs,
    failedRuns: a.failedRuns + b.failedRuns,
    subagents: a.subagents + b.subagents,
  };
}

/**
 * 把统计库、消息记录、看板和成员名单拼成界面用的 `SpaceStats`。纯函数，和会话数、任务数成正比，不读任何文件。
 * 口径见 docs/design-docs/多智能体协作/front-space-统计.md §3。
 */
export function assembleSpaceStats(input: {
  readonly detail: SpaceDetail;
  readonly usage: SpaceUsageStats;
  readonly messages: SpaceStatsMessages;
  readonly tasks: readonly BoardTask[];
  readonly now?: Date;
}): SpaceStats {
  const { detail, usage, messages, tasks } = input;
  const record = detail.space;
  const bySession = new Map(usage.sessions.map((s) => [s.sessionId, s]));
  const claimed = new Set<string>();
  const rowOf = (sessionId: string): Row => {
    claimed.add(sessionId);
    const s = bySession.get(sessionId);
    return s ? { usage: s.usage, busyMs: s.busyMs, runs: s.runs, failedRuns: s.failedRuns, subagents: s.subagents } : EMPTY_ROW;
  };

  const agents: SpaceStatsAgent[] = [
    { role: "coordinator", name: COORDINATOR_NAME, removed: false, ...rowOf(record.coordinator.sessionId) },
    ...detail.members.map((m): SpaceStatsAgent => ({ role: "member", agentId: m.agentId, name: m.name, avatar: m.avatar, removed: false, ...rowOf(m.binding?.memberId ?? m.sessionId) })),
  ];
  const removed = record.removedMembers ?? [];
  for (const r of removed)
    agents.push({ role: "member", agentId: r.agentId, name: r.name, avatar: r.avatar, removed: true, ...rowOf(r.binding?.memberId ?? r.sessionId) });
  // Sessions that belong to the Space but are nobody we know (members removed before names were kept): one summed row.
  let rest: Row | undefined;
  for (const s of usage.sessions)
    if (!claimed.has(s.sessionId))
      rest = addRow(rest ?? EMPTY_ROW, { usage: s.usage, busyMs: s.busyMs, runs: s.runs, failedRuns: s.failedRuns, subagents: s.subagents });
  if (rest) agents.push({ role: "member", name: REMOVED_FALLBACK_NAME, removed: true, ...rest });

  const totals = usage.sessions.reduce(
    (sum, s) => ({
      usage: addUsage(sum.usage, s.usage),
      busyMs: sum.busyMs + s.busyMs,
      runs: sum.runs + s.runs,
      failedRuns: sum.failedRuns + s.failedRuns,
    }),
    { usage: ZERO_USAGE, busyMs: 0, runs: 0, failedRuns: 0 },
  );

  // 只数叶子：分组的状态是从子任务算的，再数一遍就重了。
  const tree = buildBoardTree(tasks);
  const summary = summarizeBoardTasks(tasks, tree);
  const names = new Map<string, { name: string; avatar?: number; removed: boolean }>();
  for (const m of detail.members) names.set(m.agentId, { name: m.name, avatar: m.avatar, removed: false });
  for (const r of removed) if (!names.has(r.agentId)) names.set(r.agentId, { name: r.name, avatar: r.avatar, removed: true });
  const perAssignee = new Map<string, { done: number; inProgress: number }>();
  for (const task of tasks) {
    if (task.assignee === undefined || !tree.counted(task.id)) continue;
    const entry = perAssignee.get(task.assignee) ?? { done: 0, inProgress: 0 };
    if (task.status === "done") entry.done += 1;
    else if (task.status === "in-progress") entry.inProgress += 1;
    perAssignee.set(task.assignee, entry);
  }
  // Current members first (in Space order), then removed ones; only members with tasks.
  const order = [...detail.members.map((m) => m.agentId), ...removed.map((r) => r.agentId), ...perAssignee.keys()];
  const boardMembers: SpaceStatsBoardMember[] = [];
  for (const agentId of new Set(order)) {
    const counts = perAssignee.get(agentId);
    if (!counts) continue;
    const who = names.get(agentId) ?? { name: REMOVED_FALLBACK_NAME, removed: true };
    boardMembers.push({ agentId, name: who.name, ...(who.avatar !== undefined ? { avatar: who.avatar } : {}), removed: who.removed, ...counts });
  }

  return {
    spaceId: record.id,
    generatedAt: (input.now ?? new Date()).toISOString(),
    createdAt: record.createdAt,
    ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
    totals,
    agents,
    messages,
    board: {
      total: summary.total,
      byStatus: Object.fromEntries(BOARD_TASK_STATUSES.map((s) => [s, summary.byStatus[s]])) as SpaceStats["board"]["byStatus"],
      ...(summary.averageDoneMs !== undefined ? { averageDoneMs: summary.averageDoneMs } : {}),
      members: boardMembers,
    },
    tools: { calls: usage.tools.calls, failed: usage.tools.failed, approvalWaitMs: usage.tools.approvalWaitMs, top: usage.tools.top.slice(0, 4) },
    models: usage.models,
  };
}
