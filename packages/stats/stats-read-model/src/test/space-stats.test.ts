// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { UsageActivityRow } from "@actspace/shared";
import { createReadModelSchema } from "../usage-read-model-schema.js";
import { insertUsageActivities } from "../usage-activity-write.js";
import { projectHarnessJournalBatch } from "../harness-stats-projection.js";
import { includeMemberUsage, querySpaceUsage } from "../space-stats-query.js";
import type { CallRecord } from "@actspace/shared/host-protocol";

const BASE = Date.parse("2026-12-06T08:00:00.000Z");
const NOW = new Date(BASE + 7_200_000);
const at = (seconds: number) => new Date(BASE + seconds * 1000).toISOString();

function database(): DatabaseSync { const db = new DatabaseSync(":memory:"); createReadModelSchema(db); return db; }

/** 一串按秒偏移排列的事件；`seq` 自动递增。 */
function events(...items: [number, string, Record<string, unknown>][]): SessionEventEnvelopeV1[] {
  return items.map(([offset, type, data], seq) => ({ recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: at(offset), source: { ownerPluginId: "@actspace/core" }, data, surface: null }) as unknown as SessionEventEnvelopeV1);
}
const START = (runId: string) => ({ op: "start", runId, taskId: `task-${runId}`, harness: { harnessId: "main", generationId: "g", revision: 1 }, configuration: { model: "m1" } });
const FINISH = (runId: string, outcome: string) => ({ op: "finish", runId, outcome, result: null });
const RUN = "plugin/actspace.agent-service/run";
const QUEUE = "plugin/actspace.agent-service/queue";

function runRows(db: DatabaseSync, sessionId: string) {
  return db.prepare("SELECT run_id,time,duration_ms,outcome,model FROM harness_run WHERE session_id=? ORDER BY run_id").all(sessionId) as { run_id: string; time: string; duration_ms: number | null; outcome: string | null; model: string | null }[];
}

describe("每一轮的时长记录（harness_run）", () => {
  it("开始写一行，结束补时长和结局；失败、取消各记结局", () => {
    const db = database();
    projectHarnessJournalBatch(db, "s1", events(
      [0, RUN, START("r1")], [30, RUN, FINISH("r1", "completed")],
      [40, RUN, START("r2")], [100, RUN, FINISH("r2", "failed")],
      [110, RUN, START("r3")], [115, RUN, FINISH("r3", "cancelled")],
    ));
    expect(runRows(db, "s1")).toEqual([
      { run_id: "r1", time: at(0), duration_ms: 30_000, outcome: "completed", model: "m1" },
      { run_id: "r2", time: at(40), duration_ms: 60_000, outcome: "failed", model: "m1" },
      { run_id: "r3", time: at(110), duration_ms: 5_000, outcome: "cancelled", model: "m1" },
    ]);
  });

  it("跨批次：开始在前一批，结束在后一批也能结算", () => {
    const db = database();
    const all = events([0, RUN, START("r1")], [20, "step/start", {}], [50, RUN, FINISH("r1", "completed")]);
    projectHarnessJournalBatch(db, "s1", all.slice(0, 2));
    expect(runRows(db, "s1")[0]).toMatchObject({ duration_ms: null, outcome: null });
    projectHarnessJournalBatch(db, "s1", all.slice(2));
    expect(runRows(db, "s1")[0]).toMatchObject({ duration_ms: 50_000, outcome: "completed" });
  });

  it("重启后的 recover 把没结束的轮标成中断，结束时间取重启前最后一条事件", () => {
    const db = database();
    projectHarnessJournalBatch(db, "s1", events(
      [0, RUN, START("r1")], [90, "step/start", {}],
      // 停机一小时后重启：recover 事件在 3600 秒。
      [3600, QUEUE, { op: "recover", sessionId: "s1" }],
    ));
    expect(runRows(db, "s1")[0]).toMatchObject({ duration_ms: 90_000, outcome: "interrupted" });
  });

  it("重放同一批不会重复记，分叉继承的前缀不产生轮", () => {
    const db = database();
    const batch = events([0, RUN, START("r1")], [10, RUN, FINISH("r1", "completed")], [20, RUN, START("r2")], [25, RUN, FINISH("r2", "completed")]);
    projectHarnessJournalBatch(db, "fork", batch, 1);
    projectHarnessJournalBatch(db, "fork", batch, 1);
    expect(runRows(db, "fork").map(row => row.run_id)).toEqual(["r2"]);
  });
});

function row(sessionId: string, id: string, extra: { model?: string; tokens?: number; cost?: number; status?: UsageActivityRow["status"] } = {}): UsageActivityRow {
  const total = extra.tokens ?? 100;
  return {
    activityId: `${sessionId}:${id}`, kind: "llm_request", sessionId, agentRunId: "run", requestId: id, startedAt: at(10), endedAt: at(11),
    model: extra.model ?? "m1", providerId: "p1", status: extra.status ?? "success", durationMs: 1000,
    tokens: { inputTokens: total - 10, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 5, reasoningTokens: 0, totalTokens: total },
    costUsd: extra.cost ?? null, costBasis: extra.cost === undefined ? "unavailable" : "priced", costAmount: extra.cost ?? null, costCurrency: extra.cost === undefined ? null : "USD",
    sourceEventSeq: 0, relatedEventSeqs: [],
  };
}

function seed(): DatabaseSync {
  const db = database();
  const session = (id: string, spaceId: string | null, owner: string | null, updated = at(0)) => db.prepare("INSERT INTO session_catalog(session_id,title,revision,space_id,owner_agent_id,updated_at) VALUES(?,?,?,?,?,?)").run(id, id, 1, spaceId, owner, updated);
  session("coord", "spc_a", null, NOW.toISOString()); session("alice", "spc_a", "agt_alice", NOW.toISOString()); session("bob", "spc_a", "agt_bob", at(60));
  session("child1", null, null); session("child2", null, null);
  session("other", "spc_b", null); session("plain", null, null);
  const usage = (sessionId: string, rows: UsageActivityRow[]) => insertUsageActivities(db, { sessionId, title: sessionId, throughJournalSeq: 1, rows });
  usage("coord", [row("coord", "q1", { cost: 0.5, tokens: 1000 })]);
  usage("alice", [row("alice", "q1", { cost: 0.25, tokens: 400, model: "m2" }), row("alice", "q2", { tokens: 200, model: "m2" })]);
  usage("bob", [row("bob", "q1", { cost: 1, tokens: 100 })]);
  usage("child1", [row("child1", "q1", { cost: 0.125, tokens: 50, model: "m2" })]);
  usage("child2", [row("child2", "q1", { cost: 4, tokens: 70 })]);
  usage("other", [row("other", "q1", { cost: 99, tokens: 9999 })]);
  usage("plain", [row("plain", "q1", { cost: 99, tokens: 9999 })]);
  // alice 派出 child1；别的 Space 的 other 派出 child2（不能算进来）。
  db.prepare("INSERT INTO harness_delegation(session_id,invocation_id,child_session_id) VALUES(?,?,?)").run("alice", "i1", "child1");
  db.prepare("INSERT INTO harness_delegation(session_id,invocation_id,child_session_id) VALUES(?,?,?)").run("alice", "i2", "child1");
  db.prepare("INSERT INTO harness_delegation(session_id,invocation_id,child_session_id) VALUES(?,?,?)").run("other", "i1", "child2");
  // 子会话那一侧同一次调用的行：不能重复算子智能体。
  db.prepare("INSERT INTO harness_delegation(session_id,invocation_id,child_session_id) VALUES(?,?,?)").run("child1", "i1", "child1");
  const tool = db.prepare("INSERT INTO harness_tool_rollup(session_id,hour,revision,mode,model,tool,calls,failed,approval_wait_ms) VALUES(?,?,?,?,?,?,?,?,?)");
  tool.run("coord", "2026-12-06T08", "main@1", "agent", "m1", "message", 3, 0, 0);
  tool.run("alice", "2026-12-06T08", "main@1", "agent", "m1", "bash", 10, 2, 4000);
  tool.run("child1", "2026-12-06T08", "main@1", "agent", "m1", "bash", 5, 1, 1000);
  tool.run("child1", "2026-12-06T08", "main@1", "agent", "m1", "read_file", 7, 0, 0);
  tool.run("other", "2026-12-06T08", "main@1", "agent", "m1", "bash", 500, 0, 0);
  const run = db.prepare("INSERT INTO harness_run(session_id,run_id,time,duration_ms,outcome) VALUES(?,?,?,?,?)");
  run.run("coord", "r1", at(0), 120_000, "completed");
  run.run("alice", "r1", at(0), 60_000, "completed");
  run.run("alice", "r2", at(100), 30_000, "failed");
  run.run("alice", "r3", at(200), null, null);
  run.run("bob", "r1", at(0), 10_000, "cancelled");
  run.run("bob", "r2", at(20), null, null);
  run.run("other", "r1", at(0), 999_000, "failed");
  return db;
}

describe("querySpaceUsage", () => {
  it("按成员编号合并在册和已移出实例的用量，重送、未结束和其他 Space 不计入", () => {
    const db = seed();
    const local = querySpaceUsage(db, "spc_a", NOW);
    db.close();
    function completed(memberId: string, callId: string, spaceId = "spc_a"): CallRecord {
      const binding = { pairingId: "pair", ownerHostId: "local", hostId: "peer", agentId: "agt_main", spaceId, memberId };
      const ref = { binding, callId, digest: callId };
      return { ...ref, pending: null, cancelled: false, deliveries: [], receipt: { ...ref, version: 3, state: "done",
        result: { outcome: "completed", reply: "ok", usage: { requests: 2, costUsd: 1.5, unpricedRequests: 1,
          inputTokens: 12, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 6, totalTokens: 15,
          durationMs: 20, approvalMs: 10, subagents: 1, models: { m3: 2 }, tools: { read_file: { calls: 6, failures: 1 } } } } } };
    }
    const engine = completed("engine", "external");
    const remote = includeMemberUsage(local, [{ ...engine, binding: { ...engine.binding, agentId: "agt_codex" } }]);
    expect(remote.tools).toEqual({ ...local.tools, calls: 31, failed: 4, approvalWaitMs: 5010 });
    expect(remote.sessions.at(-1)?.usage.totalTokens).toBe(15);
    const old = completed("removed", "one");
    const usage = includeMemberUsage(local, [old, old, completed("new", "two"),
      { ...completed("new", "three"), receipt: undefined }, completed("other", "four", "spc_b")]);
    expect(usage.sessions.slice(3).map(row => row.sessionId)).toEqual(["removed", "new"]);
    for (const row of usage.sessions.slice(3)) expect(row).toMatchObject({
      usage: { requestCount: 2, totalTokens: 15, costUsd: 1.5, unknownCostRequestCount: 1, cacheWriteTokens: 6 },
      runs: 1, failedRuns: 0, busyMs: 20, subagents: 1,
    });
    expect(usage.models.find(m => m.model === "m3")).toEqual({ model: "m3", requestCount: 4, costUsd: 3, unknownCostRequestCount: 2 });
    expect(usage.tools).toMatchObject({ calls: 37, failed: 5, approvalWaitMs: 5020 });
    expect(usage.tools.top[0]).toEqual({ name: "read_file", calls: 19 });
    expect(local.tools.calls).toBe(25);
  });
  it("只算这个 Space 的会话加它们派出的子智能体会话，别的 Space 和无关会话不算", () => {
    const stats = querySpaceUsage(seed(), "spc_a", NOW);
    expect(stats.sessions.map(item => item.sessionId)).toEqual(["alice", "bob", "coord"]);
    const byId = Object.fromEntries(stats.sessions.map(item => [item.sessionId, item]));
    expect(byId.coord).toMatchObject({ usage: { requestCount: 1, costUsd: 0.5, totalTokens: 1000, inputTokens: 990, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 5, unknownCostRequestCount: 0 } });
    expect(byId.coord?.ownerAgentId).toBe("agt_main");
    // alice 的用量含 child1；有 token 却没定价的请求算「未知」。
    expect(byId.alice).toMatchObject({ ownerAgentId: "agt_alice", usage: { requestCount: 3, costUsd: 0.375, totalTokens: 650, unknownCostRequestCount: 1 } });
    expect(byId.bob).toMatchObject({ ownerAgentId: "agt_bob", usage: { requestCount: 1, costUsd: 1 } });
  });

  it("轮数、失败轮数、干活时长只算会话自己；没结束的轮算到现在，会话很久没动静就只算到它最后动的时候", () => {
    const byId = Object.fromEntries(querySpaceUsage(seed(), "spc_a", NOW).sessions.map(item => [item.sessionId, item]));
    expect(byId.coord).toMatchObject({ runs: 1, failedRuns: 0, busyMs: 120_000 });
    // alice：60s + 30s + 还在跑的 r3（会话刚更新过，算到 NOW：7200-200 秒）。
    expect(byId.alice).toMatchObject({ runs: 3, failedRuns: 1, busyMs: 60_000 + 30_000 + (7200 - 200) * 1000 });
    // bob：10s + r2 停在 bob 最后更新（at(60)）之后一个多小时都没动，只算到 at(60)：40 秒。
    expect(byId.bob).toMatchObject({ runs: 2, failedRuns: 0, busyMs: 10_000 + 40_000 });
  });

  it("子智能体数 = 这个会话派出过几个不同的子会话", () => {
    const byId = Object.fromEntries(querySpaceUsage(seed(), "spc_a", NOW).sessions.map(item => [item.sessionId, item]));
    expect(byId.alice?.subagents).toBe(1);
    expect(byId.coord?.subagents).toBe(0);
  });

  it("模型按花费从多到少；工具合计含子智能体会话，前几名按调用次数", () => {
    const stats = querySpaceUsage(seed(), "spc_a", NOW);
    expect(stats.models).toEqual([
      { model: "m1", requestCount: 2, costUsd: 1.5, unknownCostRequestCount: 0 },
      { model: "m2", requestCount: 3, costUsd: 0.375, unknownCostRequestCount: 1 },
    ]);
    expect(stats.tools).toEqual({ calls: 25, failed: 3, approvalWaitMs: 5000, top: [{ name: "bash", calls: 15 }, { name: "read_file", calls: 7 }, { name: "message", calls: 3 }] });
  });

  it("工具排名排除成员和子会话的引擎工具，保留同名原生调用和全部合计", () => {
    const db = seed();
    const insert = db.prepare("INSERT INTO harness_tool_rollup(session_id,hour,revision,mode,model,tool,plugin_id,calls,failed,approval_wait_ms) VALUES(?, '2026-12-06T09','main@1','agent','m1',?,?,?,1,500)");
    insert.run("alice", "commandExecution", "external-engine", 35);
    insert.run("child1", "bash", "external-engine", 16);
    insert.run("coord", "commandExecution", "actspace.plugin", 1);
    const stats = querySpaceUsage(db, "spc_a", NOW);
    expect(stats.tools).toEqual({
      calls: 77, failed: 6, approvalWaitMs: 6500,
      top: [{ name: "bash", calls: 15 }, { name: "read_file", calls: 7 }, { name: "message", calls: 3 }, { name: "commandExecution", calls: 1 }],
    });
    db.close();
  });

  it("没有会话的 Space 全是 0 和空列表", () => {
    expect(querySpaceUsage(seed(), "spc_none", NOW)).toEqual({ spaceId: "spc_none", sessions: [], models: [], tools: { calls: 0, failed: 0, approvalWaitMs: 0, top: [] } });
  });
});
