import type { DatabaseSync } from "node:sqlite";
import { BUILTIN_ENGINE_AGENT_IDS } from "@actspace/shared";
import type { SpaceSessionStats, SpaceStatsModel, SpaceStatsUsage, SpaceUsageStats } from "@actspace/shared";
import { prepare } from "./usage-sql.js";
import { boundedRows } from "./usage-activity-query.js";

/**
 * Space 统计标签的统计库部分（`spaces.stats` 的一半，另一半在桌面主进程：消息记录条数、看板、成员名单）。
 * 全部是统计库里的 SQL，不读会话日志。口径见 docs/design-docs/多智能体协作/front-space-统计.md §3：
 * 「Space 里的会话」= `session_catalog.space_id` 是这个 Space 的会话（协调 Agent、成员，含已移出的和已归档 Space 的），
 * 再加上这些会话经 `harness_delegation` 派出的子智能体会话（子会话自己不打 space_id）。
 *
 * 工作量：和这个 Space 的会话数、模型请求数、工具种类数成正比，与全应用的数据量无关
 * （`session_catalog_space_idx`、`usage_activity_session_idx`、两张 harness 表的 `(session_id, …)` 主键前缀都走索引）。
 */
type Row = Record<string, unknown>;
const n = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : Number(value ?? 0) || 0;

/** 取这个 Space 的会话（root），再给每个 root 配上它的子智能体会话（link，root 自己也在里面）。 */
const LINKS = `WITH root(session_id,owner) AS (SELECT session_id,COALESCE(owner_agent_id,'agt_main') FROM session_catalog WHERE space_id=?1),
  link(session_id,root_id) AS (
    SELECT session_id,session_id FROM root
    UNION
    SELECT d.child_session_id,r.session_id FROM harness_delegation d JOIN root r ON r.session_id=d.session_id WHERE d.child_session_id IS NOT NULL)`;

/** 和「设置 › 使用统计」同一个口径：只有 USD 且有金额的请求计花费；有 token 用量却没有定价的请求算「未知」。 */
const USAGE_COLUMNS = `COUNT(a.activity_id) AS requests,
  COALESCE(SUM(CASE WHEN a.cost_amount IS NOT NULL AND a.cost_currency='USD' THEN a.cost_amount ELSE 0 END),0) AS cost,
  COALESCE(SUM(CASE WHEN a.status!='running' AND (a.cost_amount IS NULL OR COALESCE(a.cost_currency,'')!='USD') AND a.total_tokens_unknown=0 THEN 1 ELSE 0 END),0) AS unknown_cost,
  COALESCE(SUM(a.input_tokens),0) AS input_tokens, COALESCE(SUM(a.output_tokens),0) AS output_tokens,
  COALESCE(SUM(a.cache_read_tokens),0) AS cache_read_tokens, COALESCE(SUM(a.cache_write_tokens),0) AS cache_write_tokens,
  COALESCE(SUM(a.total_tokens),0) AS total_tokens`;

const usageOf = (row: Row): SpaceStatsUsage => ({
  requestCount: n(row.requests), costUsd: n(row.cost), unknownCostRequestCount: n(row.unknown_cost),
  inputTokens: n(row.input_tokens), outputTokens: n(row.output_tokens), cacheReadTokens: n(row.cache_read_tokens), cacheWriteTokens: n(row.cache_write_tokens), totalTokens: n(row.total_tokens),
});

/**
 * 还没结束的一轮最多算到「会话最后更新」之后多久。正常在跑的会话一直有事件，更新时间贴近现在；
 * 崩溃后没人收拾的轮（归档 Space 的会话不会再被加载，没有「中断」事件）更新时间停在崩溃时，不能一直往上算。
 */
const LIVE_RUN_GRACE_MS = 3_600_000;

export function querySpaceUsage(database: DatabaseSync, spaceId: string, now = new Date()): SpaceUsageStats {
  const all = (sql: string): Row[] => boundedRows(prepare(database, sql).iterate(spaceId)) as Row[];

  const roots = all(`${LINKS} SELECT l.root_id AS session_id, r.owner AS owner, ${USAGE_COLUMNS}
    FROM link l JOIN root r ON r.session_id=l.root_id LEFT JOIN usage_activity a ON a.session_id=l.session_id AND a.kind='llm_request'
    GROUP BY l.root_id ORDER BY l.root_id`);

  const runs = new Map<string, { runs: number; failed: number; busyMs: number }>();
  for (const row of all(`${LINKS} SELECT t.session_id AS session_id, COUNT(*) AS runs, COALESCE(SUM(t.outcome='failed'),0) AS failed, COALESCE(SUM(t.duration_ms),0) AS busy
      FROM harness_run t WHERE t.session_id IN (SELECT session_id FROM root) GROUP BY t.session_id`)) {
    runs.set(String(row.session_id), { runs: n(row.runs), failed: n(row.failed), busyMs: n(row.busy) });
  }
  // 没结束的轮：算到现在（会话已经很久没动静就只算到它最后动的时候）。
  for (const row of all(`${LINKS} SELECT t.session_id AS session_id, t.time AS started, c.updated_at AS updated
      FROM harness_run t JOIN root r ON r.session_id=t.session_id LEFT JOIN session_catalog c ON c.session_id=t.session_id WHERE t.outcome IS NULL`)) {
    const started = Date.parse(String(row.started));
    if (!Number.isFinite(started)) continue;
    const updated = Date.parse(String(row.updated ?? ""));
    const end = Number.isFinite(updated) && now.getTime() - updated > LIVE_RUN_GRACE_MS ? Math.max(started, updated) : now.getTime();
    const entry = runs.get(String(row.session_id)) ?? { runs: 0, failed: 0, busyMs: 0 };
    entry.busyMs += Math.max(0, end - started);
    runs.set(String(row.session_id), entry);
  }

  const subagents = new Map<string, number>();
  for (const row of all(`${LINKS} SELECT d.session_id AS session_id, COUNT(DISTINCT COALESCE(d.child_session_id,d.invocation_id)) AS spawned
      FROM harness_delegation d WHERE d.session_id IN (SELECT session_id FROM root) GROUP BY d.session_id`)) subagents.set(String(row.session_id), n(row.spawned));

  const sessions: SpaceSessionStats[] = roots.map(row => {
    const id = String(row.session_id);
    const run = runs.get(id);
    return {
      sessionId: id, ...(row.owner ? { ownerAgentId: String(row.owner) } : {}), usage: usageOf(row),
      runs: run?.runs ?? 0, failedRuns: run?.failed ?? 0, busyMs: run?.busyMs ?? 0, subagents: subagents.get(id) ?? 0,
    };
  });

  const models: SpaceStatsModel[] = all(`${LINKS} SELECT COALESCE(NULLIF(a.model,''),'未知模型') AS model, ${USAGE_COLUMNS}
    FROM link l JOIN usage_activity a ON a.session_id=l.session_id AND a.kind='llm_request' GROUP BY 1 ORDER BY cost DESC, requests DESC, model`)
    .map(row => ({ model: String(row.model), requestCount: n(row.requests), costUsd: n(row.cost), unknownCostRequestCount: n(row.unknown_cost) }));

  // 仅排名排除引擎内部工具。按来源先筛再合并，保留其他会话里的同名工具和原有合计。
  const tools = all(`${LINKS} SELECT t.tool AS tool, SUM(t.calls) AS calls, SUM(t.failed) AS failed, SUM(t.approval_wait_ms) AS wait_ms,
      SUM(CASE WHEN t.plugin_id='external-engine' THEN 0 ELSE t.calls END) AS ranked_calls
    FROM harness_tool_rollup t WHERE t.session_id IN (SELECT session_id FROM link) GROUP BY t.tool ORDER BY ranked_calls DESC, tool`);
  const toolTotals = tools.reduce<{ calls: number; failed: number; approvalWaitMs: number }>((sum, row) => ({ calls: sum.calls + n(row.calls), failed: sum.failed + n(row.failed), approvalWaitMs: sum.approvalWaitMs + n(row.wait_ms) }), { calls: 0, failed: 0, approvalWaitMs: 0 });

  return {
    spaceId, sessions, models,
    tools: { ...toolTotals, top: tools.filter(row => n(row.ranked_calls) > 0).map(row => ({ name: String(row.tool), calls: n(row.ranked_calls) })) },
  };
}

/** Only completed caller records enter this fold. Keep all tool names until after the merge. */
export function includeMemberUsage(local: SpaceUsageStats, records: Iterable<import("@actspace/shared/host-protocol").CallRecord>): SpaceUsageStats {
  const members = new Map<string, SpaceSessionStats>();
  const seen = new Set<string>();
  const models = new Map(local.models.map(m => [m.model, { ...m }]));
  const names = new Map(local.tools.top.map(t => [t.name, t.calls]));
  let { calls, failed, approvalWaitMs } = local.tools;
  for (const record of records) {
    const { binding, callId, receipt } = record;
    if (binding.spaceId !== local.spaceId || receipt?.state !== "done" || !receipt.result || seen.has(callId)) continue;
    seen.add(callId);
    const { usage: u, outcome } = receipt.result;
    const sessionId = binding.memberId;
    const previous = members.get(sessionId);
    const old = previous?.usage;
    const ran = !!receipt.taskId || !!u.requests || !!u.durationMs;
    members.set(sessionId, {
      sessionId, ownerAgentId: binding.agentId, busyMs: (previous?.busyMs ?? 0) + u.durationMs,
      runs: (previous?.runs ?? 0) + Number(ran), failedRuns: (previous?.failedRuns ?? 0) + Number(ran && outcome === "failed"),
      subagents: (previous?.subagents ?? 0) + u.subagents,
      usage: {
        requestCount: (old?.requestCount ?? 0) + u.requests, costUsd: (old?.costUsd ?? 0) + u.costUsd,
        unknownCostRequestCount: (old?.unknownCostRequestCount ?? 0) + u.unpricedRequests,
        inputTokens: (old?.inputTokens ?? 0) + u.inputTokens, outputTokens: (old?.outputTokens ?? 0) + u.outputTokens,
        cacheReadTokens: (old?.cacheReadTokens ?? 0) + u.cacheReadTokens, cacheWriteTokens: (old?.cacheWriteTokens ?? 0) + u.cacheWriteTokens,
        totalTokens: (old?.totalTokens ?? 0) + u.totalTokens,
      },
    });
    approvalWaitMs += u.approvalMs;
    // 跨服回执只保留工具名和次数，只能识别绑定到内置引擎的成员。
    const engine = binding.agentId === BUILTIN_ENGINE_AGENT_IDS.codex || binding.agentId === BUILTIN_ENGINE_AGENT_IDS["claude-code"];
    for (const [name, counts] of Object.entries(u.tools)) {
      calls += counts.calls;
      failed += counts.failures;
      if (!engine) names.set(name, (names.get(name) ?? 0) + counts.calls);
    }
    const entries = Object.entries(u.models);
    for (const [model, count] of entries) {
      const item = models.get(model) ?? { model, requestCount: 0, costUsd: 0, unknownCostRequestCount: 0 };
      item.requestCount += count;
      // The protocol carries one cost per call. A multi-model split is unknowable.
      if (entries.length === 1) item.costUsd += u.costUsd;
      item.unknownCostRequestCount += entries.length === 1 ? u.unpricedRequests : count;
      models.set(model, item);
    }
  }
  return { spaceId: local.spaceId, sessions: [...local.sessions, ...members.values()],
    models: [...models.values()].sort((a,b) => b.costUsd - a.costUsd || b.requestCount - a.requestCount || a.model.localeCompare(b.model)),
    tools: { calls, failed, approvalWaitMs, top: [...names].sort(([a,x],[b,y]) => y - x || a.localeCompare(b))
      .slice(0,4).map(([name, count]) => ({ name, calls: count })) } };
}
