/**
 * 「Harness 自进化」页的纯函数：日期写法、运行卡片和处理中状态的文字、评估标签页的结论、历史分组、决定后那一行的文字。
 * 数字和状态都来自 Host 的 `harness.evolution`，这里只把它们写成页面上的话（V2-03 第 3 节）。
 */
import type {
  ContextTextWarning,
  EvaluationOutcome,
  EvaluationReplay,
  EvaluationReplaySession,
  EvaluationReport,
  EvolutionChangeKind,
  EvolutionApplyResult,
  EvolutionEditSummary,
  EvolutionEffectiveTiming,
  EvolutionHistoryEntry,
  EvolutionHistoryResult,
  EvolutionOverview,
} from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";

/** 决定先在页面上停留的时间；过了才发给 Host（V2-03 §3.3）。 */
export const EVOLUTION_UNDO_MS = 5000;

export const EFFECTIVE_TEXT: Record<EvolutionEffectiveTiming, string> = {
  "next-step": "下一步生效",
  idle: "空闲后生效",
  restart: "重启后生效",
};

const pad = (value: number) => String(value).padStart(2, "0");

export function clockText(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 把主进程 IPC 的包装（`Error invoking remote method '…': Error: `）去掉，只留给用户看的那句话。 */
export function friendlyError(error: unknown, fallback = "操作失败，请重试。"): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const text = raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, "").trim();
  return text || fallback;
}

// ── 待审核列表里「已决定」的行 ──

export type DecisionPhase = "waiting" | "sending" | "sent" | "failed";

/** 一次还在页面上的决定：5 秒内可以撤销，过了才发给 Host；发出去以后那一行留在原处，写结果。 */
export type QueuedDecision = {
  readonly id: string;
  readonly title: string;
  readonly decision: "approve" | "reject";
  readonly reason?: string;
  /** 决定时它在列表里的位置；Host 把它从待审核里移走以后，这一行还回到这个位置。 */
  readonly index: number;
  readonly effective?: EvolutionEffectiveTiming;
  readonly agentName?: string;
  readonly phase: DecisionPhase;
  readonly result?: EvolutionApplyResult;
  readonly error?: string;
};

export type PendingRow =
  | { readonly kind: "open"; readonly id: string; readonly edit: EvolutionEditSummary }
  | { readonly kind: "decided"; readonly id: string; readonly entry: QueuedDecision };

/** 待审核的行：Host 还在待审核里的修改，已决定的换成那一行结果；Host 已经移走的决定按原来的位置插回去。 */
export function pendingRows(remote: readonly EvolutionEditSummary[], decisions: ReadonlyMap<string, QueuedDecision>): PendingRow[] {
  const rows: PendingRow[] = remote.map((edit) => {
    const entry = decisions.get(edit.id);
    return entry ? { kind: "decided", id: edit.id, entry } : { kind: "open", id: edit.id, edit };
  });
  const present = new Set(remote.map((edit) => edit.id));
  const gone = [...decisions.values()].filter((entry) => !present.has(entry.id)).sort((left, right) => left.index - right.index);
  for (const entry of gone) rows.splice(Math.min(entry.index, rows.length), 0, { kind: "decided", id: entry.id, entry });
  return rows;
}

/** 「今天」「昨天」「明天」，其余写「11 月 29 日」；不是今年的带年份。 */
export function dayLabel(date: Date, now: Date): string {
  const days = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  if (days === 0) return "今天";
  if (days === -1) return "昨天";
  if (days === 1) return "明天";
  const monthDay = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()} 年 ${monthDay}`;
}

export function whenText(iso: string, now: Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${dayLabel(date, now)} ${clockText(date)}`;
}

// ── 页头和运行卡片 ──

export type RunCardView =
  | { readonly kind: "never"; readonly text: string; readonly action: "run" }
  | { readonly kind: "idle" | "failed"; readonly text: string; readonly action: "run" }
  | { readonly kind: "running"; readonly text: string; readonly action: "stop" };

export function runCardView(overview: EvolutionOverview, now: Date): RunCardView {
  switch (overview.state) {
    case "running": return { kind: "running", text: "正在运行", action: "stop" };
    case "never-run": return { kind: "never", text: "还没有运行过", action: "run" };
    case "last-failed": return { kind: "failed", text: overview.lastRunAt ? `${whenText(overview.lastRunAt, now)} 运行失败` : "上次运行失败", action: "run" };
    case "idle": return { kind: "idle", text: overview.lastRunAt ? `${whenText(overview.lastRunAt, now)} 运行过` : "运行过", action: "run" };
  }
}

/** `⋯` 菜单底部那一行；定时关闭（没有下次时间）时不显示。 */
export function nextRunText(overview: EvolutionOverview, now: Date): string | null {
  return overview.nextRunAt ? `下次自动运行：${whenText(overview.nextRunAt, now)}` : null;
}

export function trajectoryMenuLabel(overview: EvolutionOverview): string {
  return overview.state === "running" ? "查看这次运行的轨迹" : "查看上次运行的轨迹";
}

// ── 列表 ──

export function splitEdits(edits: readonly EvolutionEditSummary[]): { pending: EvolutionEditSummary[]; processing: EvolutionEditSummary[] } {
  return {
    pending: edits.filter((edit) => edit.status === "pending-review"),
    processing: edits.filter((edit) => edit.status !== "pending-review"),
  };
}

export type ProcessingStatusView = { readonly text: string; readonly tone: "running" | "plain" | "warn" | "danger" };

export function processingStatus(edit: EvolutionEditSummary): ProcessingStatusView {
  switch (edit.status) {
    case "evaluating": return { text: "评估中", tone: "running" };
    case "approved": return { text: edit.effective === "idle" ? "已批准，空闲后生效" : edit.effective === "restart" ? "已批准，重启后生效" : "已批准，排队生效", tone: "plain" };
    case "needs-update": return { text: "需要更新", tone: "warn" };
    case "failed": return { text: "生效失败", tone: "danger" };
    case "pending-review": return { text: "待审核", tone: "plain" };
  }
}

const trimEnd = (text: string) => text.trim().replace(/[。.]+$/, "");

/** 处理中那一行的说明：需要更新写合不上的原因，并说明等工程师更新后重新申请；生效失败写原因；评估中和已批准排队不写原因。 */
export function processingNote(edit: EvolutionEditSummary): string | undefined {
  if (edit.status === "needs-update") return `${edit.statusNote ? trimEnd(edit.statusNote) : "和现在的版本合不上"}，等 Harness 工程师更新后重新申请。`;
  if (edit.status === "failed") return edit.statusNote ?? edit.reason;
  return undefined;
}

// ── 决定后那一行 ──

export type DecidedView = {
  readonly tone: "ok" | "plain" | "warn" | "danger";
  /** 结果前面的标记：批准是对勾。 */
  readonly check: boolean;
  /** 行里的前缀文字，写在标题前（拒绝是「已拒绝」）。 */
  readonly prefix?: string;
  /** 标题后面的「· …」。 */
  readonly suffix?: string;
};

/** 下一步生效的修改，只有 Host 回报已经落地才写「已生效」；还没发出去（5 秒内）或还没落地都写「下一步生效」。 */
function effectiveWhen(effective: EvolutionEffectiveTiming | undefined, applied?: boolean): string | undefined {
  if (effective === undefined) return undefined;
  return effective === "next-step" && applied === true ? "已生效" : EFFECTIVE_TEXT[effective];
}

export function decidedView(input: {
  readonly decision: "approve" | "reject";
  readonly effective?: EvolutionEffectiveTiming;
  readonly result?: EvolutionApplyResult;
  readonly error?: string;
}): DecidedView {
  const { decision, effective, result, error } = input;
  if (error) return { tone: "danger", check: false, suffix: `没有发出去：${error}` };
  if (decision === "reject") return { tone: "plain", check: false, prefix: "已拒绝" };
  if (result?.outcome === "needs-update") return { tone: "warn", check: false, suffix: `需要更新：${result.message}` };
  if (result?.outcome === "failed") return { tone: "danger", check: false, suffix: `生效失败：${result.message}` };
  if (result?.outcome === "approved") {
    return { tone: "ok", check: true, suffix: effectiveWhen(result.effective, result.applied) };
  }
  const when = effectiveWhen(effective);
  return { tone: "ok", check: true, suffix: when };
}

// ── 评估标签页 ──

export type EvaluationView =
  | { readonly kind: "none" }
  | { readonly kind: "unsupported"; readonly headline: string; readonly message: string }
  | { readonly kind: "not-evaluated"; readonly headline: string; readonly message: string; readonly logPath?: string }
  | { readonly kind: "report"; readonly tone: "ok" | "plain" | "danger"; readonly headline: string; readonly scope: string; readonly report: EvaluationReport };

const NOT_EVALUATED_FALLBACK: Record<"environment" | "error" | "timeout" | "no-model", string> = {
  environment: "没有装好 Docker 或 Harbor。",
  error: "评估出错了。",
  timeout: "评估超时了。",
  "no-model": "没有可用的默认模型。",
};

export const UNSUPPORTED_TEXT = "评估在容器里跑命令行版本，Host 插件的改动跑不到，所以没有评估结果。你可以照常批准。";

export function evaluationView(outcome: EvaluationOutcome | undefined): EvaluationView {
  if (!outcome) return { kind: "none" };
  if (outcome.status === "unsupported") return { kind: "unsupported", headline: "评估不到", message: UNSUPPORTED_TEXT };
  if (outcome.status === "not-evaluated") {
    return { kind: "not-evaluated", headline: "未评估", message: outcome.message.trim() || NOT_EVALUATED_FALLBACK[outcome.reason], logPath: outcome.logPath };
  }
  const { report } = outcome;
  const delta = report.candidate.correctTrials - report.current.correctTrials;
  const scope = `${report.taskCount} 道题各做 ${report.trialsPerTask} 次`;
  if (outcome.status === "worse") return { kind: "report", tone: "danger", headline: `评估变差，少做对 ${Math.abs(delta)} 次`, scope, report };
  if (delta > 0) return { kind: "report", tone: "ok", headline: `评估通过，多做对 ${delta} 次`, scope, report };
  if (delta === 0) return { kind: "report", tone: "plain", headline: "评估通过，和现在持平", scope, report };
  return { kind: "report", tone: "plain", headline: `评估通过，少做对 ${-delta} 次`, scope, report };
}

/** 进度条宽度，0–100。 */
export function barPercent(correct: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, (correct / total) * 100)) : 0;
}

export function taskTone(current: number, candidate: number): "ok" | "danger" | "plain" {
  return candidate > current ? "ok" : candidate < current ? "danger" : "plain";
}

// ── 历史 ──

export const HISTORY_RESULT_TEXT: Record<EvolutionHistoryResult, string> = { applied: "已生效", rejected: "已拒绝", abandoned: "已放弃" };

/** 来源一行：前半句、可以点开的会话标题（有会话才有）、后半句。 */
export type HistorySourceView = { readonly before: string; readonly link?: { readonly text: string; readonly sessionId?: string }; readonly after: string };

/** 主动修改写「你在「会话标题」里要求的」，被动修改写「Harness 工程师」，后面接用户的理由或工程师放弃的原因。 */
export function historySource(entry: EvolutionHistoryEntry, resolveSessionTitle?: (sessionId: string) => string | undefined): HistorySourceView {
  const { source } = entry;
  if (source.kind === "user") {
    // 历史记录只保证带会话 id；标题 Host 没写时，用页面手上的会话列表补。
    const title = source.sessionTitle || (source.sessionId ? resolveSessionTitle?.(source.sessionId) : undefined);
    return title ? { before: "你在「", link: { text: title, sessionId: source.sessionId }, after: "」里要求的" } : { before: "你要求的", after: "" };
  }
  if (source.userReason) return { before: `Harness 工程师 · 你的理由：${source.userReason}`, after: "" };
  if (source.abandonedReason) return { before: `Harness 工程师 · 放弃原因：${source.abandonedReason}`, after: "" };
  return { before: "Harness 工程师", after: "" };
}

export type HistoryDay = { readonly label: string; readonly entries: readonly EvolutionHistoryEntry[] };

/** 按天分组，最新的在上。 */
export function groupHistory(entries: readonly EvolutionHistoryEntry[], now: Date): HistoryDay[] {
  const sorted = [...entries].filter((entry) => !Number.isNaN(new Date(entry.at).getTime())).sort((left, right) => right.at.localeCompare(left.at));
  const days: { label: string; entries: EvolutionHistoryEntry[] }[] = [];
  for (const entry of sorted) {
    const label = dayLabel(new Date(entry.at), now);
    const last = days.at(-1);
    if (last?.label === label) last.entries.push(entry);
    else days.push({ label, entries: [entry] });
  }
  return days;
}

// ── 改动种类：待审核和历史里的小标签 ──

export const KIND_TEXT: Record<EvolutionChangeKind, string> = { context: "上下文", "tool-plugin": "工具插件", "auxiliary-plugin": "辅助插件" };

/** 一条修改要显示的种类标签；Host 没写 `kinds`（旧数据）就不显示。 */
export function kindLabels(kinds: readonly EvolutionChangeKind[] | undefined): string[] {
  return (kinds ?? []).map((kind) => KIND_TEXT[kind]);
}

/** 列表、处理中和详情页小字里的种类：有多种时用「、」连起来，没有就是空串。 */
export function kindsText(kinds: readonly EvolutionChangeKind[] | undefined): string {
  return kindLabels(kinds).join("、");
}

// ── 运行卡片：常驻用量和提醒 ──

export type ResidentView = { readonly text: string; readonly percent: number; readonly hot: boolean; readonly net: boolean };

const fmt = (value: number) => value.toLocaleString("en-US");

/** 常驻行：`2,140 / 8,000 字符` 和进度条。`used` 是包的有符号净贡献，负数写「净减少 N 字符」，条留空。 */
export function residentView(resident: EvolutionOverview["resident"]): ResidentView | null {
  if (!resident) return null;
  if (resident.used < 0) return { text: `净减少 ${fmt(-resident.used)} 字符`, percent: 0, hot: false, net: true };
  const percent = resident.limit > 0 ? Math.min(100, (resident.used / resident.limit) * 100) : 0;
  return { text: `${fmt(resident.used)} / ${fmt(resident.limit)} 字符`, percent, hot: resident.limit > 0 && resident.used / resident.limit >= 0.9, net: false };
}

export type ReminderView = { readonly key: string; readonly entryId?: string; readonly message: string; readonly bundle?: string };

/** 提醒行：`<条目 id> 的覆盖基于旧版默认文本 · 包名`。登记表的提醒文字本身常以条目 id 开头，这时不重复写。 */
export function reminderViews(warnings: readonly ContextTextWarning[] | undefined): ReminderView[] {
  return (warnings ?? []).map((warning, index) => {
    const message = warning.entryId && warning.message.startsWith(warning.entryId) ? warning.message.slice(warning.entryId.length).trimStart() : warning.message;
    return { key: `${index}-${warning.code}-${warning.entryId ?? ""}-${warning.bundle ?? ""}`, entryId: warning.entryId, message, bundle: warning.bundle };
  });
}

// ── 回放标签页 ──

export type ReplayVerdictTone = "ok" | "plain" | "danger";
export type ReplaySessionView = {
  readonly key: string;
  readonly sessionId: string;
  readonly title: string;
  readonly verdict: { readonly text: string; readonly tone: ReplayVerdictTone };
  readonly model?: string;
  readonly reason: string;
  readonly workspaceNote?: string;
  readonly tracePaths?: EvaluationReplaySession["tracePaths"];
};
export type ReplayView =
  | { readonly kind: "none" }
  | { readonly kind: "not-replayed"; readonly tone: "plain" | "danger"; readonly message: string }
  | { readonly kind: "replayed"; readonly summary: string; readonly sessions: readonly ReplaySessionView[] };

export const REPLAY_FOOTNOTE = "只回放每个会话的第一条消息，用的是现在的工作区；结果只作参考，不影响批准。";

/** 回放结果可能放在审阅内容顶层，也可能跟着评估结果；两处都没有就没有「回放」标签。 */
export function replayOf(review: Pick<PluginEditReview, "replay" | "evaluation">): EvaluationReplay | undefined {
  return review.replay ?? review.evaluation?.replay;
}

function verdictOf(session: EvaluationReplaySession): ReplaySessionView["verdict"] {
  if (session.status === "skipped") return { text: "未回放", tone: "plain" };
  if (session.status === "error") return { text: "回放出错", tone: "danger" };
  switch (session.verdict) {
    case "improved": return { text: "有改善", tone: "ok" };
    case "worse": return { text: "变差", tone: "danger" };
    case "same": return { text: "没看出区别", tone: "plain" };
    default: return { text: "没能判断", tone: "plain" };
  }
}

function modelText(session: EvaluationReplaySession): string | undefined {
  if (!session.model) return undefined;
  return session.modelFallback && session.originalModel && session.originalModel !== session.model
    ? `${session.model}（原会话用 ${session.originalModel}，换成了这个）`
    : session.model;
}

export function replayView(replay: EvaluationReplay | undefined): ReplayView {
  if (!replay) return { kind: "none" };
  if (replay.status !== "ran") {
    const reason = replay.reason ? trimEnd(replay.reason) : replay.status === "error" ? "回放出错了" : "没有满足回放的会话";
    return { kind: "not-replayed", tone: replay.status === "error" ? "danger" : "plain", message: `${replay.status === "error" ? "回放失败" : "未回放"}：${reason}。修改照常等你决定。` };
  }
  const count = (verdict: ReplayVerdictTone, text: string) => replay.sessions.filter((session) => session.status === "ran" && verdictOf(session).text === text && verdictOf(session).tone === verdict).length;
  const improved = count("ok", "有改善");
  const same = count("plain", "没看出区别");
  const worse = count("danger", "变差");
  const other = replay.sessions.length - improved - same - worse;
  const parts = [`${improved} 个有改善`, `${same} 个没看出区别`, ...(worse > 0 ? [`${worse} 个变差`] : []), ...(other > 0 ? [`${other} 个没有结论`] : [])];
  return {
    kind: "replayed",
    summary: `${replay.sessions.length} 个会话：${parts.join("，")}`,
    sessions: replay.sessions.map((session, index) => ({
      key: `${index}-${session.sessionId}`,
      sessionId: session.sessionId,
      title: session.title?.trim() || session.sessionId,
      verdict: verdictOf(session),
      model: modelText(session),
      reason: session.reason,
      workspaceNote: session.workspaceNote,
      tracePaths: session.tracePaths,
    })),
  };
}
