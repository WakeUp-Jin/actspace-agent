import { DEFAULT_AGENT_ID } from "@actspace/shared";
import { join } from "node:path";
import { serviceKey } from "@actspace/cordis-adapter";
import { BUILTIN_ENGINE_AGENT_IDS, HARNESS_STATS_BASE_AGENT, type HarnessStatsQueryResult, type HarnessRevisionMetrics, type HarnessStatsRange } from "@actspace/shared";
import type { EvolutionHistoryEntry, EvolutionEditDetail } from "@actspace/shared";
import type { RuntimeSessionListItem } from "@actspace/shared/runtime-v2";

/**
 * 输入源（V2-01 §7）：Harness 工程师能读的一类数据。每个输入源登记三样东西：
 * 名字和一句说明、运行开始时生成的概览、读取方式。新增一种输入就是新写一个输入源插件，向 `harness.input-sources` 登记。
 */
export type InputSource = {
  /** 文件名里用的短名：概览写到 `<运行目录>/<id>.md`。 */
  readonly id: string;
  readonly name: string;
  /** 一句说明，放进第一条任务和 `overview.md`。 */
  readonly description: string;
  /** 往深处读的方式：工具名或路径，Harness 工程师和它派的子 Agent 用。 */
  readonly access: string;
  /** 生成概览（Markdown 正文）。允许在运行目录里另写文件（比如会话清单）。 */
  overview(context: InputSourceContext): Promise<string>;
};

export type InputSourceContext = {
  readonly runId: string;
  /** `<dataRoot>/harness/evolution/runs/<运行编号>/`，已经建好。 */
  readonly runDir: string;
  readonly dataRoot: string;
  /** 这一次处理的是哪个 Agent；没有就是底座（普通会话）。 */
  readonly agentId?: string;
  /** 这个目标上一次处理的开始时间；没有上一次就没有。 */
  readonly previousRunStartedAt?: string;
  readonly signal: AbortSignal;
};

export const HARNESS_INPUT_SOURCES_SERVICE_ID = "harness.input-sources" as const;

/** 输入源的登记处：一个 Host 服务，调度插件创建，输入源插件登记。 */
export class InputSourceRegistry {
  readonly #sources = new Map<string, InputSource>();
  /** 返回取消登记的函数。同名登记覆盖前一个。 */
  register(source: InputSource): () => void {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(source.id)) throw new Error(`输入源 id "${source.id}" 不合法：只能用小写字母、数字和连字符。`);
    this.#sources.set(source.id, source);
    return () => { if (this.#sources.get(source.id) === source) this.#sources.delete(source.id); };
  }
  list(): readonly InputSource[] { return [...this.#sources.values()]; }
}
export const HARNESS_INPUT_SOURCES_SERVICE = serviceKey<InputSourceRegistry>(HARNESS_INPUT_SOURCES_SERVICE_ID);

// ── 三个内置输入源 ──

/**
 * 一个目标（Agent 或底座）名下的会话：按 `ownerAgentId` 筛，只排除工程师自己的会话。底座包含默认实例的普通会话；
 * 协调 Agent 的会话（Space 里 `role` 是 coordinator）第一版不自进化，也不当普通会话用；外部引擎 Agent（Claude Code、Codex）名下的会话同样不看。
 */
const ENGINE_AGENT_IDS: ReadonlySet<string> = new Set(Object.values(BUILTIN_ENGINE_AGENT_IDS));
/** Claude Code 和 Codex 的名册 Agent：它们的提示词和上下文是引擎自己的，ActSpace 的自进化不适用（规范第 14 节）。 */
export const isEngineAgentId = (agentId: string): boolean => ENGINE_AGENT_IDS.has(agentId);

export function sessionsOfTarget(sessions: readonly RuntimeSessionListItem[], agentId: string | undefined): readonly RuntimeSessionListItem[] {
  if (agentId === DEFAULT_AGENT_ID) agentId = undefined;
  if (agentId !== undefined && isEngineAgentId(agentId)) return [];
  return sessions.filter(session => !session.harnessEngineer && (agentId === undefined ? (session.ownerAgentId === undefined || session.ownerAgentId === DEFAULT_AGENT_ID) && session.space?.role !== "coordinator" : session.ownerAgentId === agentId));
}

export type TranscriptsPort = {
  backfill(): Promise<readonly string[]>;
  writeInventory(path: string, sessions: readonly RuntimeSessionListItem[], updatedAfter?: string): Promise<void>;
};

/** 历史会话：先补生成 transcript，再生成会话清单。 */
export function sessionsSource(deps: {
  readonly transcripts: () => TranscriptsPort | undefined;
  readonly listSessions: () => Promise<readonly RuntimeSessionListItem[]> | undefined;
}): InputSource {
  return {
    id: "sessions",
    name: "历史会话",
    description: "每个会话一份可读的 transcript.md，加一份会话清单。",
    access: "读清单里每条的 transcriptPath；用 grep 在会话目录里搜索；读不完就派子 Agent 分头读。",
    async overview(context) {
      const transcripts = deps.transcripts();
      const listing = deps.listSessions();
      if (!transcripts || !listing) throw new Error("会话 transcript 服务或会话列表没有启动，没法生成会话清单。");
      const generated = await transcripts.backfill();
      const sessions = sessionsOfTarget(await listing, context.agentId);
      const inventory = join(context.runDir, "sessions-inventory.jsonl");
      await transcripts.writeInventory(inventory, sessions, context.previousRunStartedAt);
      const since = context.previousRunStartedAt;
      const fresh = since === undefined ? sessions.length : sessions.filter((session) => Date.parse(session.updatedAt) > Date.parse(since)).length;
      return [
        `- 会话数：${sessions.length}`,
        `- 上次运行（${since ?? "没有上一次"}）之后有更新的新会话：${fresh}`,
        `- 这次运行前补生成了 ${generated.length} 份 transcript`,
        `- 会话清单：\`${inventory}\`，每行一个 JSON：id、标题、时间、工作区、类型、轮数、model（使用的模型）、transcriptPath、updatedSinceLastRun`,
        context.agentId === undefined ? "- Harness 工程师自己的会话不在清单里" : `- 这是 Agent ${context.agentId} 名下的会话；Harness 工程师自己的会话不在清单里`,
      ].join("\n");
    },
  };
}

export type StatsPort = { queryHarnessStats(input: { requestId: string; kind: "overview"; filter: { range: HarnessStatsRange; sessionKind: "main"; agentId: string } }): Promise<HarnessStatsQueryResult> };

const METRIC_ROWS: readonly [label: string, pick: (m: HarnessRevisionMetrics) => string][] = [
  ["请求数", (m) => String(m.requests)],
  ["平均上下文 token", (m) => num(m.avgContextTokens)],
  ["固定开销 token（系统提示词、工具定义、规则、Skills 目录）", (m) => num(m.fixedOverheadTokens)],
  ["缓存被打断的比例", (m) => pct(m.cacheBrokenRate)],
  ["工具调用数", (m) => String(m.toolCalls)],
  ["工具失败率", (m) => pct(m.toolFailureRate)],
  ["失败最多的工具", (m) => (m.topFailedTool ? `${m.topFailedTool.name}（${m.topFailedTool.failed} 次）` : "无")],
  ["重复调用率", (m) => pct(m.repeatRate)],
  ["输出被截断的比例", (m) => pct(m.truncateRate)],
  ["压缩次数", (m) => String(m.compactions)],
  ["压缩后重读率", (m) => pct(m.rereadRate)],
];

/** Harness 指标：近 7 天和近 30 天的关键数字；深入读用 `harness_stats` 工具。 */
export function metricsSource(deps: { readonly stats: () => StatsPort | undefined; readonly sleep?: (ms: number) => Promise<void>; readonly syncWaitMs?: number }): InputSource {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return {
    id: "metrics",
    name: "Harness 指标",
    description: "近 7 天和近 30 天的 Harness 指标（上下文、缓存、工具失败、压缩）和系统给出的提示。",
    access: "调用 `harness_stats` 工具：kind 可选 overview、usage-vs、context、disclosure、plugins、versions，按时间范围、会话类型、模型、版本筛选；这一次的概览只算目标 Agent 名下的会话，深入读时在 filter 里带上同一个 agentId（底座填 main）；同一份数字统计页也在用。",
    async overview(context) {
      const stats = deps.stats();
      if (!stats) throw new Error("统计读取服务没有启动，没法生成指标概览。");
      const parts: string[] = [];
      // 等统计补数据的时间是两段加起来的上限，不是每段各等一次。
      const limit = Date.now() + (deps.syncWaitMs ?? 10_000);
      for (const [range, label] of [["week", "近 7 天"], ["month", "近 30 天"]] as const) {
        let result = await query(stats, range, context.agentId);
        while (result.sync.phase === "syncing" && Date.now() < limit && !context.signal.aborted) { await sleep(1000); result = await query(stats, range, context.agentId); }
        parts.push(renderRange(label, result));
      }
      return parts.join("\n\n");
    },
  };
}

/** 指标按会话当前的归属算：Agent 这一次只看它名下的会话，底座这一次只看没有归属的普通会话。 */
function query(stats: StatsPort, range: HarnessStatsRange, agentId: string | undefined): Promise<HarnessStatsQueryResult> {
  return stats.queryHarnessStats({ requestId: `engineer-${range}-${Date.now()}`, kind: "overview", filter: { range, sessionKind: "main", agentId: agentId ?? HARNESS_STATS_BASE_AGENT } });
}

function renderRange(label: string, result: HarnessStatsQueryResult): string {
  const lines = [`## ${label}（只看主会话）`];
  if (result.sync.phase === "syncing") lines.push(`- 统计还在后台补数据（${result.sync.completedSessions}/${result.sync.totalSessions} 个会话），下面的数字可能不全；稍后用 harness_stats 重查。`);
  if (result.data.kind !== "overview") return `${lines.join("\n")}\n- 没有数据。`;
  const { metrics, flags, current } = result.data.value;
  if (!metrics || metrics.requests === 0) return `${lines.join("\n")}\n- 这段时间没有请求。`;
  lines.push(`- 当前版本：${current ?? "未知"}`);
  for (const [name, pick] of METRIC_ROWS) lines.push(`- ${name}：${pick(metrics)}`);
  if (flags.length > 0) {
    lines.push("", "系统提示：");
    for (const flag of flags) lines.push(`- [${flag.level}] ${flag.title}：${flag.detail}`);
  }
  return lines.join("\n");
}

export type EditsHistoryPort = {
  evolutionHistory(filter?: { readonly agentId?: string }): Promise<readonly EvolutionHistoryEntry[]>;
  evolutionEdits(filter?: { readonly agentId?: string }): Promise<readonly EvolutionEditDetail[]>;
};

const HISTORY_SHOWN = 40;
const RESULT_LABEL = { applied: "已生效", rejected: "已拒绝", abandoned: "已放弃" } as const;
const STATUS_LABEL = { evaluating: "评估中", "pending-review": "待审核", approved: "已批准，排队生效", expired: "已过期", failed: "生效失败" } as const;

/** 改进历史：生效、拒绝、放弃的修改，以及处理中和已过期的修改。就是插件仓库，不另存一份。 */
export function historySource(deps: { readonly edits: () => Promise<EditsHistoryPort | undefined> }): InputSource {
  return {
    id: "history",
    name: "改进历史",
    description: "以前的修改：已生效的、被拒绝的（带理由）、自己放弃的，以及现在处理中和已过期的。",
    access: "`harness_inspect`，query 填 `history` 返回全部历史（不限条数），填 `edits` 返回进行中的修改。",
    async overview(context) {
      const edits = await deps.edits();
      if (!edits) throw new Error("修改流程没有启动，没法读改进历史。");
      // Agent 只读自己的历史和进行中的修改；底座（普通会话）读全部：普通会话长出新 Agent 的改进，也要知道，别重复提。
      const filter = context?.agentId === undefined ? undefined : { agentId: context.agentId };
      const [history, open] = await Promise.all([edits.evolutionHistory(filter), edits.evolutionEdits(filter)]);
      const lines = [`- 历史共 ${history.length} 条（已生效 ${count(history, "applied")}，已拒绝 ${count(history, "rejected")}，已放弃 ${count(history, "abandoned")}）`];
      if (history.length > 0) {
        lines.push("", `## 最近 ${Math.min(HISTORY_SHOWN, history.length)} 条（全部用 \`harness_inspect\` history 读）`);
        for (const entry of history.slice(0, HISTORY_SHOWN)) lines.push(`- ${entry.at.slice(0, 10)} ${RESULT_LABEL[entry.result]}：${entry.title}${sourceNote(entry)}${historyFacts(entry)}`);
        lines.push("", "被拒绝的修改不要再提；被放弃的先想清楚为什么放弃。");
      }
      if (open.length > 0) {
        lines.push("", "## 现在处理中的修改");
        for (const edit of open) lines.push(`- ${edit.id}（${STATUS_LABEL[edit.status]}）：${edit.title}${edit.statusNote ? `，${edit.statusNote}` : ""}`);
      }
      const expired = open.filter((edit) => edit.status === "expired");
      if (expired.length > 0) lines.push("", `其中 ${expired.length} 个已过期：改好之后重新提交，或者用 \`plugin_edit_discard\` 放弃。`);
      return lines.join("\n");
    },
  };
}

function count(history: readonly EvolutionHistoryEntry[], result: EvolutionHistoryEntry["result"]): number {
  return history.filter((entry) => entry.result === result).length;
}
function sourceNote(entry: EvolutionHistoryEntry): string {
  if (entry.source.kind === "user") return "（用户在会话里要求的）";
  if (entry.source.userReason) return `（Harness 工程师提出；用户的理由：${entry.source.userReason}）`;
  return entry.source.abandonedBecause === "evaluation-worse" ? "（Harness 工程师提出；评估变差，自己放弃了）" : "（Harness 工程师提出）";
}
function num(value: number | null): string { return value === null ? "无" : String(Math.round(value)); }
function pct(value: number | null): string { return value === null ? "无" : `${(value * 100).toFixed(1)}%`; }

const KIND_NAMES = { context: "上下文", "tool-plugin": "工具插件", "auxiliary-plugin": "辅助插件" } as const;
function historyFacts(entry: EvolutionHistoryEntry): string {
  const cut = (text: string) => text.replace(/\s+/g, " ").slice(0, 220);
  return [entry.kinds?.length ? `种类：${entry.kinds.map(kind => KIND_NAMES[kind]).join("、")}` : "", entry.rationale ? `依据：${cut(entry.rationale)}` : "", entry.evaluation ? `评估：${cut(entry.evaluation)}` : ""].filter(Boolean).map(text => `；${text}`).join("");
}

/** Read the target Harness's view; an unloaded target has no live context to report. */
export function contextSource(deps: { readonly texts: (agentId?: string) => import("@actspace/shared").ContextTextsView | undefined }): InputSource {
  return {
    id: "context", name: "上下文现状",
    description: "常驻文本用量、已被包改过的文本条目，以及需要处理的覆盖提醒。",
    access: "`harness_inspect`，query 填 `context`；entry 填前缀（例如 `tool/`）列出这一类条目，填完整的 id 读默认文本、摘要和最终文本。",
    async overview(context) {
      const texts = deps.texts(context.agentId);
      if (!texts) return "这个 Agent 的 Harness 尚未加载，暂时无法读取它的上下文现状；运行该 Agent 的会话后再查看。";
      const snapshot = texts.snapshot();
      const lines = [snapshot.resident.used < 0 ? `- 包让常驻文本净减少 ${-snapshot.resident.used} 字符；上限 ${snapshot.resident.limit} 字符` : `- 常驻用量：${snapshot.resident.used} / ${snapshot.resident.limit} 字符`];
      const modified = snapshot.entries.filter(entry => entry.owner.kind === "bundle" || entry.appendedBy.length || entry.replacedBy);
      lines.push(`- 改过的文本条目：${modified.length}`);
      for (const entry of modified) lines.push(`- ${entry.id}：${[entry.owner.kind === "bundle" ? `新增 ${entry.owner.bundle}` : "", entry.replacedBy ? `覆盖 ${entry.replacedBy}` : "", entry.appendedBy.length ? `追加 ${entry.appendedBy.join("、")}` : "", entry.residentDelta < 0 ? `常驻文本净减少 ${-entry.residentDelta} 字符` : `常驻长度变化 ${entry.residentDelta} 字符`].filter(Boolean).join("；")}`);
      if (snapshot.bundles.length === 0) lines.push("- 没有启用的上下文文件包，当前使用默认文本。");
      if (snapshot.warnings.length) {
        lines.push("", "需要处理的提醒：");
        for (const warning of snapshot.warnings) { const where = [warning.bundle, warning.entryId ?? warning.path].filter(Boolean).join(" "); lines.push(`- ${where ? `${where}：` : ""}${warning.message}`); }
      }
      return lines.join("\n");
    },
  };
}
