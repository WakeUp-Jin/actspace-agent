import type { SpaceStats, SpaceStatsUsage } from "@actspace/shared";

export const usage = (over: Partial<SpaceStatsUsage> = {}): SpaceStatsUsage => ({
  requestCount: 10, costUsd: 1, unknownCostRequestCount: 0, inputTokens: 100_000, outputTokens: 20_000, cacheReadTokens: 900_000, cacheWriteTokens: 0, totalTokens: 1_020_000, ...over,
});

/** 一份有代表性的统计：协调 Agent + 两个成员 + 一个已移出的成员，看板、消息、工具、模型都有数。 */
export function makeStats(over: Partial<SpaceStats> = {}): SpaceStats {
  return {
    spaceId: "spc_test",
    generatedAt: "2026-12-06T10:00:00.000Z",
    createdAt: "2026-12-04T08:00:00.000Z",
    totals: { usage: usage({ costUsd: 18.42, totalTokens: 2_310_000, cacheReadTokens: 900_000, inputTokens: 300_000 }), busyMs: 3 * 3_600_000 + 12 * 60_000, runs: 46, failedRuns: 3 },
    agents: [
      { role: "coordinator", name: "协调 Agent", removed: false, usage: usage({ costUsd: 4.1 }), busyMs: 38 * 60_000, runs: 12, failedRuns: 0, subagents: 0 },
      { role: "member", agentId: "fe", name: "前端", avatar: 1, removed: false, usage: usage({ costUsd: 7.85 }), busyMs: 81 * 60_000, runs: 15, failedRuns: 2, subagents: 4 },
      { role: "member", agentId: "te", name: "测试员", avatar: 2, removed: false, usage: usage({ costUsd: 2.51 }), busyMs: 21 * 60_000, runs: 8, failedRuns: 1, subagents: 0 },
      { role: "member", agentId: "gone", name: "已走的人", avatar: 3, removed: true, usage: usage({ costUsd: 3.96 }), busyMs: 52 * 60_000, runs: 11, failedRuns: 0, subagents: 1 },
    ],
    messages: {
      coordinatorToMembers: 24, membersToCoordinator: 31, membersResults: 18, externalToCoordinator: 6,
      externalBySource: [{ source: "feishu", count: 4 }, { source: "schedule", count: 2 }], coordinatorToExternal: 4,
    },
    board: {
      total: 12,
      byStatus: { planned: 0, assigned: 0, "in-progress": 2, done: 8, blocked: 1, cancelled: 1 },
      averageDoneMs: 42 * 60_000,
      members: [
        { agentId: "fe", name: "前端", avatar: 1, removed: false, done: 5, inProgress: 1 },
        { agentId: "te", name: "测试员", avatar: 2, removed: false, done: 1, inProgress: 0 },
        { agentId: "old1", name: "已移出的成员", removed: true, done: 1, inProgress: 0 },
        { agentId: "old2", name: "已移出的成员", removed: true, done: 1, inProgress: 1 },
      ],
    },
    tools: { calls: 612, failed: 9, approvalWaitMs: 14 * 60_000, top: [{ name: "bash", calls: 240 }, { name: "read_file", calls: 180 }, { name: "edit_file_diff", calls: 96 }, { name: "task_list", calls: 54 }] },
    models: [
      { model: "Claude Opus 5.5", requestCount: 30, costUsd: 15.1, unknownCostRequestCount: 0 },
      { model: "Claude Sonnet 5.5", requestCount: 12, costUsd: 3.32, unknownCostRequestCount: 0 },
    ],
    ...over,
  };
}

/** 刚建的 Space：什么都没有。 */
export function makeEmptyStats(): SpaceStats {
  const zero = usage({ requestCount: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 });
  return makeStats({
    createdAt: new Date().toISOString(),
    totals: { usage: zero, busyMs: 0, runs: 0, failedRuns: 0 },
    agents: [{ role: "coordinator", name: "协调 Agent", removed: false, usage: zero, busyMs: 0, runs: 0, failedRuns: 0, subagents: 0 }],
    messages: { coordinatorToMembers: 0, membersToCoordinator: 0, membersResults: 0, externalToCoordinator: 0, externalBySource: [], coordinatorToExternal: 0 },
    board: { total: 0, byStatus: { planned: 0, assigned: 0, "in-progress": 0, done: 0, blocked: 0, cancelled: 0 }, members: [] },
    tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] },
    models: [],
  });
}
