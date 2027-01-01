import { describe, expect, it } from "vitest";
import type { BoardTask } from "../space/board";
import type { SpaceDetail, SpaceMemberView } from "../space/space";
import { SpaceMessageCounter, assembleSpaceStats } from "../space/stats-fold";
import type { SpaceStatsUsage, SpaceUsageStats } from "../space/stats";

const usage = (requestCount: number, costUsd = 0, unknown = 0): SpaceStatsUsage => ({
  requestCount, costUsd, unknownCostRequestCount: unknown, inputTokens: requestCount * 10, outputTokens: requestCount, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: requestCount * 11,
});
const session = (sessionId: string, requestCount: number, extra: { ownerAgentId?: string; busyMs?: number; runs?: number; failedRuns?: number; subagents?: number; costUsd?: number } = {}) => ({
  sessionId, ...(extra.ownerAgentId ? { ownerAgentId: extra.ownerAgentId } : {}), usage: usage(requestCount, extra.costUsd ?? requestCount),
  runs: extra.runs ?? 1, failedRuns: extra.failedRuns ?? 0, busyMs: extra.busyMs ?? 1000, subagents: extra.subagents ?? 0,
});
const member = (agentId: string, sessionId: string, name: string): SpaceMemberView => ({
  agentId, sessionId, addedBy: "user", location: "local", joinedAt: "2026-12-01T00:00:00.000Z", status: "idle", name, description: "", avatar: 3, local: false,
});
const detail = (members: SpaceMemberView[], removedMembers: SpaceDetail["space"]["removedMembers"] = []): SpaceDetail => ({
  space: {
    schemaVersion: 1, id: "spc_1", name: "S", instructions: "", avatar: 0, coordinator: { sessionId: "s_c", model: null }, members, removedMembers,
    state: "active", createdAt: "2026-12-01T00:00:00.000Z",
  },
  coordinator: { sessionId: "s_c", model: null, status: "idle" },
  members,
});
const task = (id: string, assignee: string, status: BoardTask["status"], extra: Partial<BoardTask> = {}): BoardTask => ({
  id, title: id, detail: "", assignee, status, createdAt: "2026-12-06T08:00:00.000Z", updatedAt: "2026-12-06T08:00:00.000Z", ...extra,
});
const messages = new SpaceMessageCounter().counts();

describe("SpaceMessageCounter", () => {
  it("counts one per message by direction, results inside members -> coordinator, external by source", () => {
    const counter = new SpaceMessageCounter();
    const c = { kind: "coordinator" as const };
    const a = { kind: "agent" as const, agentId: "agt_a", name: "A" };
    const feishu = { kind: "external" as const, source: "feishu", name: "群" };
    counter.add({ kind: "agent", from: c, to: [a, { ...a, agentId: "agt_b" }] });
    counter.add({ kind: "agent", from: a, to: [c] });
    counter.add({ kind: "agent", from: a, to: [{ ...a, agentId: "agt_b" }] });
    counter.add({ kind: "result", from: a, to: [c] });
    counter.add({ kind: "external", from: feishu, to: [c] });
    counter.add({ kind: "external", from: feishu, to: [c] });
    counter.add({ kind: "external", from: { kind: "external", source: "schedule", name: "定时" }, to: [c] });
    counter.add({ kind: "reply", from: c, to: [feishu] });
    expect(counter.counts()).toEqual({
      coordinatorToMembers: 1, membersToCoordinator: 2, membersResults: 1, externalToCoordinator: 3,
      externalBySource: [{ source: "feishu", count: 2 }, { source: "schedule", count: 1 }], coordinatorToExternal: 1,
    });
  });
});

describe("assembleSpaceStats", () => {
  it("coordinator first, members in order, removed last; totals sum every Space session; unknown sessions fold into one row", () => {
    const stats = assembleSpaceStats({
      detail: detail([member("agt_a", "s_a", "前端")], [{ agentId: "agt_old", sessionId: "s_old", name: "旧成员", avatar: 1, removedAt: "2026-12-03T00:00:00.000Z" }]),
      usage: {
        spaceId: "spc_1",
        sessions: [
          session("s_c", 3, { busyMs: 5000, runs: 3, failedRuns: 1, subagents: 2 }),
          session("s_a", 5, { ownerAgentId: "agt_a", busyMs: 7000, runs: 4 }),
          session("s_old", 2, { ownerAgentId: "agt_old", busyMs: 1000 }),
          session("s_x", 1, { ownerAgentId: "agt_x", busyMs: 500 }),
          session("s_y", 1, { ownerAgentId: "agt_y", busyMs: 500 }),
        ],
        models: [{ model: "m", requestCount: 12, costUsd: 12, unknownCostRequestCount: 0 }],
        tools: { calls: 30, failed: 2, approvalWaitMs: 4000, top: [1, 2, 3, 4, 5].map((n) => ({ name: `t${n}`, calls: 10 - n })) },
      } satisfies SpaceUsageStats,
      messages,
      tasks: [],
      now: new Date("2026-12-06T10:00:00.000Z"),
    });
    expect(stats.agents.map((a) => [a.role, a.name, a.removed, a.usage.requestCount])).toEqual([
      ["coordinator", "协调 Agent", false, 3],
      ["member", "前端", false, 5],
      ["member", "旧成员", true, 2],
      ["member", "已移出的成员", true, 2],
    ]);
    expect(stats.agents[0]).toMatchObject({ runs: 3, failedRuns: 1, subagents: 2, busyMs: 5000 });
    expect(stats.totals).toMatchObject({ busyMs: 14000, runs: 3 + 4 + 1 + 1 + 1, failedRuns: 1, usage: { requestCount: 12, costUsd: 12 } });
    expect(stats.tools.top).toHaveLength(4);
    expect(stats.generatedAt).toBe("2026-12-06T10:00:00.000Z");
    expect(stats.archivedAt).toBeUndefined();
  });

  it("an empty Space is all zeros and the coordinator row still exists", () => {
    const stats = assembleSpaceStats({ detail: detail([]), usage: { spaceId: "spc_1", sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } }, messages, tasks: [] });
    expect(stats.totals).toEqual({ usage: expect.objectContaining({ requestCount: 0, costUsd: 0 }), busyMs: 0, runs: 0, failedRuns: 0 });
    expect(stats.agents).toHaveLength(1);
    expect(stats.board).toEqual({ total: 0, byStatus: { planned: 0, assigned: 0, "in-progress": 0, done: 0, blocked: 0, cancelled: 0 }, members: [] });
  });

  it("board: counts by status, average to first done, per-member done / in-progress with removed members last", () => {
    const stats = assembleSpaceStats({
      detail: detail([member("agt_a", "s_a", "前端")], [{ agentId: "agt_old", sessionId: "s_old", name: "旧成员", avatar: 1, removedAt: "2026-12-03T00:00:00.000Z" }]),
      usage: { spaceId: "spc_1", sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } },
      messages,
      tasks: [
        task("T1", "agt_old", "done", { doneAt: "2026-12-06T08:30:00.000Z" }),
        task("T2", "agt_a", "done", { doneAt: "2026-12-06T08:10:00.000Z" }),
        task("T3", "agt_a", "in-progress"),
        task("T4", "agt_a", "blocked"),
      ],
    });
    expect(stats.board.total).toBe(4);
    expect(stats.board.byStatus).toEqual({ planned: 0, assigned: 0, "in-progress": 1, done: 2, blocked: 1, cancelled: 0 });
    expect(stats.board.averageDoneMs).toBe(20 * 60_000);
    expect(stats.board.members).toEqual([
      { agentId: "agt_a", name: "前端", avatar: 3, removed: false, done: 1, inProgress: 1 },
      { agentId: "agt_old", name: "旧成员", avatar: 1, removed: true, done: 1, inProgress: 0 },
    ]);
  });

  it("board on a tree: groups and tasks nobody holds are not counted for any member", () => {
    const at = "2026-12-06T08:00:00.000Z";
    const planned = (id: string, parent?: string): BoardTask => ({ id, title: id, detail: "", status: "planned", createdAt: at, updatedAt: at, ...(parent ? { parent } : {}) });
    const stats = assembleSpaceStats({
      detail: detail([member("agt_a", "s_a", "前端")]),
      usage: { spaceId: "spc_1", sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } },
      messages,
      tasks: [planned("T1"), task("T2", "agt_a", "done", { parent: "T1" }), task("T3", "agt_a", "in-progress", { parent: "T1" }), planned("T4", "T1")],
    });
    expect(stats.board.total).toBe(3);
    expect(stats.board.byStatus).toEqual({ planned: 1, assigned: 0, "in-progress": 1, done: 1, blocked: 0, cancelled: 0 });
    expect(stats.board.members).toEqual([{ agentId: "agt_a", name: "前端", avatar: 3, removed: false, done: 1, inProgress: 1 }]);
  });
});
