import { describe, expect, it } from "vitest";
import type { EvolutionEditSummary, EvolutionHistoryEntry, EvolutionOverview } from "@actspace/shared";
import {
  decidedView, dayLabel, evaluationView, friendlyError, groupHistory, historySource, nextRunText, pendingRows,
  kindLabels, kindsText, processingNote, processingStatus, reminderViews, replayOf, replayView, residentView, runCardView, splitEdits, whenText, type QueuedDecision,
} from "../components/harness-evolution/evolution-model";

const NOW = new Date(2026, 11, 2, 15, 0);
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour, 0).toISOString();
const overview = (patch: Partial<EvolutionOverview>): EvolutionOverview => ({ state: "idle", pendingReviewCount: 0, processingCount: 0, ...patch });
const edit = (id: string, status: EvolutionEditSummary["status"], extra: Partial<EvolutionEditSummary> = {}): EvolutionEditSummary => ({ id, title: id, status, ...extra });
const report = (current: number, candidate: number) => ({
  schemaVersion: 1 as const, generatedAt: "", datasets: [], model: "m", place: "local" as const, trialsPerTask: 2, taskCount: 10, taskWeight: 0.1,
  current: { meanScore: 0, correctTrials: current, totalTrials: 20 }, candidate: { meanScore: 0, correctTrials: candidate, totalTrials: 20 },
  delta: 0, tasks: [], currentFromBaseline: true, resultDir: "/r",
});

describe("日期和运行卡片", () => {
  it("今天、昨天、明天和更早的日期", () => {
    expect(dayLabel(new Date(2026, 11, 2, 1), NOW)).toBe("今天");
    expect(dayLabel(new Date(2026, 11, 1, 23), NOW)).toBe("昨天");
    expect(dayLabel(new Date(2026, 11, 3), NOW)).toBe("明天");
    expect(dayLabel(new Date(2026, 10, 29), NOW)).toBe("11 月 29 日");
    expect(dayLabel(new Date(2025, 10, 29), NOW)).toBe("2025 年 11 月 29 日");
    expect(whenText(at(2, 3), NOW)).toBe("今天 03:00");
  });

  it("四种状态的文字和按钮", () => {
    expect(runCardView(overview({ state: "never-run" }), NOW)).toMatchObject({ kind: "never", text: "还没有运行过", action: "run" });
    expect(runCardView(overview({ lastRunAt: at(2, 3) }), NOW)).toMatchObject({ kind: "idle", text: "今天 03:00 运行过", action: "run" });
    expect(runCardView(overview({ state: "running", lastRunAt: at(2, 14) }), NOW)).toMatchObject({ kind: "running", text: "正在运行", action: "stop" });
    expect(runCardView(overview({ state: "last-failed", lastRunAt: at(1, 3) }), NOW)).toMatchObject({ kind: "failed", text: "昨天 03:00 运行失败", action: "run" });
  });

  it("下次自动运行只在定时开着时有", () => {
    expect(nextRunText(overview({ nextRunAt: at(3, 3) }), NOW)).toBe("下次自动运行：明天 03:00");
    expect(nextRunText(overview({}), NOW)).toBeNull();
  });
});

describe("列表", () => {
  it("待审核和处理中分开", () => {
    const { pending, processing } = splitEdits([edit("a", "pending-review"), edit("b", "evaluating"), edit("c", "failed")]);
    expect(pending.map((item) => item.id)).toEqual(["a"]);
    expect(processing.map((item) => item.id)).toEqual(["b", "c"]);
  });

  it("四种处理中状态的文字", () => {
    expect(processingStatus(edit("a", "evaluating"))).toEqual({ text: "评估中", tone: "running" });
    expect(processingStatus(edit("a", "approved", { effective: "idle" })).text).toBe("已批准，空闲后生效");
    expect(processingStatus(edit("a", "approved")).text).toBe("已批准，排队生效");
    expect(processingStatus(edit("a", "needs-update"))).toEqual({ text: "需要更新", tone: "warn" });
    expect(processingStatus(edit("a", "failed"))).toEqual({ text: "生效失败", tone: "danger" });
    expect(processingNote(edit("a", "needs-update", { statusNote: "和现在的 Harness 有冲突。" }))).toBe("和现在的 Harness 有冲突，等 Harness 工程师更新后重新申请。");
    expect(processingNote(edit("a", "needs-update"))).toBe("和现在的版本合不上，等 Harness 工程师更新后重新申请。");
    expect(processingNote(edit("a", "failed", { statusNote: "加载时出错" }))).toBe("加载时出错");
    expect(processingNote(edit("a", "evaluating", { reason: "超过 30 步的会话里，27% 结束时待办没勾完。" }))).toBeUndefined();
    expect(processingNote(edit("a", "approved"))).toBeUndefined();
  });

  it("已决定的行：还在待审核里的原地替换，Host 已移走的回到原来的位置", () => {
    const decision = (id: string, index: number): QueuedDecision => ({ id, title: id, decision: "approve", index, phase: "sent" });
    const decisions = new Map([["b", decision("b", 1)], ["x", decision("x", 1)]]);
    const rows = pendingRows([edit("a", "pending-review"), edit("b", "pending-review"), edit("c", "pending-review")], decisions);
    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual(["open:a", "decided:x", "decided:b", "open:c"]);
    const moved = pendingRows([edit("a", "pending-review"), edit("c", "pending-review")], new Map([["b", decision("b", 1)]]));
    expect(moved.map((row) => `${row.kind}:${row.id}`)).toEqual(["open:a", "decided:b", "open:c"]);
  });
});

describe("决定后那一行", () => {
  it("批准写生效时机；下一步生效落地后才写已生效", () => {
    expect(decidedView({ decision: "approve", effective: "idle" })).toMatchObject({ tone: "ok", check: true, suffix: "空闲后生效" });
    expect(decidedView({ decision: "approve", effective: "next-step" }).suffix).toBe("下一步生效");
    expect(decidedView({ decision: "approve", result: { outcome: "approved", effective: "next-step", applied: true } }).suffix).toBe("已生效");
    expect(decidedView({ decision: "approve", result: { outcome: "approved", effective: "restart", applied: false } }).suffix).toBe("重启后生效");
  });
  it("拒绝写已拒绝；需要更新、失败和没发出去写原因", () => {
    expect(decidedView({ decision: "reject" })).toMatchObject({ prefix: "已拒绝", check: false });
    expect(decidedView({ decision: "approve", result: { outcome: "needs-update", message: "有冲突" } })).toMatchObject({ tone: "warn", suffix: "需要更新：有冲突" });
    expect(decidedView({ decision: "approve", result: { outcome: "failed", message: "加载失败" } })).toMatchObject({ tone: "danger", suffix: "生效失败：加载失败" });
    expect(decidedView({ decision: "approve", error: "Harness 还没有启动" }).suffix).toBe("没有发出去：Harness 还没有启动");
  });
});

describe("评估标签页", () => {
  it("多做对、持平、变差", () => {
    expect(evaluationView({ status: "passed", report: report(10, 13) })).toMatchObject({ tone: "ok", headline: "评估通过，多做对 3 次", scope: "10 道题各做 2 次" });
    expect(evaluationView({ status: "passed", report: report(10, 10) })).toMatchObject({ tone: "plain", headline: "评估通过，和现在持平" });
    expect(evaluationView({ status: "worse", report: report(10, 7) })).toMatchObject({ tone: "danger", headline: "评估变差，少做对 3 次" });
  });
  it("未评估、评估不到、没有结果", () => {
    expect(evaluationView({ status: "not-evaluated", reason: "environment", message: "", logPath: "/log" })).toMatchObject({ kind: "not-evaluated", headline: "未评估", message: "没有装好 Docker 或 Harbor。", logPath: "/log" });
    expect(evaluationView({ status: "unsupported", message: "x" })).toMatchObject({ kind: "unsupported", headline: "评估不到" });
    expect(evaluationView(undefined)).toEqual({ kind: "none" });
  });
});

describe("历史", () => {
  const entry = (id: string, day: number, source: EvolutionHistoryEntry["source"]): EvolutionHistoryEntry => ({ id, title: id, at: at(day), result: "applied", source, ref: "a".repeat(40) });
  it("按天分组，新的在上", () => {
    const days = groupHistory([entry("old", 1, { kind: "harness-engineer" }), entry("new", 2, { kind: "harness-engineer" }), entry("also-old", 1, { kind: "harness-engineer" })], NOW);
    expect(days.map((day) => [day.label, day.entries.map((item) => item.id)])).toEqual([["今天", ["new"]], ["昨天", ["old", "also-old"]]]);
  });
  it("来源：主动带会话、被动带理由或放弃原因", () => {
    expect(historySource(entry("a", 2, { kind: "user", sessionId: "s", sessionTitle: "算一下" }))).toEqual({ before: "你在「", link: { text: "算一下", sessionId: "s" }, after: "」里要求的" });
    expect(historySource(entry("a", 2, { kind: "user" }))).toEqual({ before: "你要求的", after: "" });
    // Host 只写了会话 id 时，用页面手上的会话列表补标题；查不到就保持「你要求的」。
    expect(historySource(entry("a", 2, { kind: "user", sessionId: "s" }), (id) => (id === "s" ? "统计单词数" : undefined))).toEqual({ before: "你在「", link: { text: "统计单词数", sessionId: "s" }, after: "」里要求的" });
    expect(historySource(entry("a", 2, { kind: "user", sessionId: "other" }), () => undefined)).toEqual({ before: "你要求的", after: "" });
    expect(historySource(entry("a", 2, { kind: "harness-engineer", userReason: "不要" })).before).toBe("Harness 工程师 · 你的理由：不要");
    expect(historySource(entry("a", 2, { kind: "harness-engineer", abandonedReason: "3 道题变差" })).before).toBe("Harness 工程师 · 放弃原因：3 道题变差");
    expect(historySource(entry("a", 2, { kind: "harness-engineer" })).before).toBe("Harness 工程师");
  });
});

describe("friendlyError", () => {
  it("去掉 IPC 包装", () => {
    expect(friendlyError(new Error("Error invoking remote method 'x': Error: Harness 还没有启动"))).toBe("Harness 还没有启动");
    expect(friendlyError(undefined, "没成功")).toBe("没成功");
  });
});

describe("V3：改动种类、常驻用量、提醒", () => {
  it("种类标签：没写 kinds 的旧数据不显示", () => {
    expect(kindLabels(["context", "tool-plugin"])).toEqual(["上下文", "工具插件"]);
    expect(kindLabels(["auxiliary-plugin"])).toEqual(["辅助插件"]);
    expect(kindLabels(undefined)).toEqual([]);
    expect(kindsText(["tool-plugin", "context"])).toBe("工具插件、上下文");
    expect(kindsText(undefined)).toBe("");
  });

  it("常驻行：用量、百分比、接近上限；负数写净减少且不画条", () => {
    expect(residentView(undefined)).toBeNull();
    expect(residentView({ used: 2140, limit: 8000 })).toMatchObject({ text: "2,140 / 8,000 字符", hot: false, net: false });
    expect(residentView({ used: 2140, limit: 8000 })!.percent).toBeCloseTo(26.75);
    expect(residentView({ used: 7480, limit: 8000 })).toMatchObject({ hot: true });
    expect(residentView({ used: 9000, limit: 8000 })).toMatchObject({ percent: 100, hot: true });
    expect(residentView({ used: -320, limit: 8000 })).toEqual({ text: "净减少 320 字符", percent: 0, hot: false, net: true });
  });

  it("提醒行：消息已经以条目 id 开头就不重复", () => {
    expect(reminderViews(undefined)).toEqual([]);
    const [one, two] = reminderViews([
      { code: "stale-base", entryId: "system/core/identity", bundle: "slim", message: "system/core/identity 的覆盖基于旧版默认文本" },
      { code: "missing-entry", message: "某个条目不存在", bundle: "kit" },
    ] as never);
    expect(one).toMatchObject({ entryId: "system/core/identity", message: "的覆盖基于旧版默认文本", bundle: "slim" });
    expect(two).toMatchObject({ message: "某个条目不存在", bundle: "kit" });
    expect(one!.key).not.toBe(two!.key);
  });
});

describe("V3：回放结果", () => {
  const ran = (verdict: "improved" | "same" | "worse" | "unknown", extra: object = {}) => ({ sessionId: `s-${verdict}`, title: `会话 ${verdict}`, status: "ran" as const, verdict, reason: "原因", ...extra });

  it("两处位置都能找到回放，都没有就没有标签", () => {
    const replay = { status: "ran", sessions: [] } as never;
    expect(replayOf({ replay } as never)).toBe(replay);
    expect(replayOf({ evaluation: { replay } } as never)).toBe(replay);
    expect(replayOf({} as never)).toBeUndefined();
    expect(replayView(undefined)).toEqual({ kind: "none" });
  });

  it("没回放：写明原因，并说修改照常等用户决定", () => {
    expect(replayView({ status: "skipped", reason: "没有满足条件的会话。", sessions: [] } as never)).toEqual({ kind: "not-replayed", tone: "plain", message: "未回放：没有满足条件的会话。修改照常等你决定。" });
    expect(replayView({ status: "error", reason: "判定超时", sessions: [] } as never)).toMatchObject({ kind: "not-replayed", tone: "danger", message: "回放失败：判定超时。修改照常等你决定。" });
    expect(replayView({ status: "skipped", sessions: [] } as never)).toMatchObject({ message: "未回放：没有满足回放的会话。修改照常等你决定。" });
  });

  it("回放了：汇总每种结论的个数，变差和没有结论只在有时出现", () => {
    const view = replayView({ status: "ran", sessions: [ran("improved"), ran("same"), ran("improved")] } as never);
    expect(view).toMatchObject({ kind: "replayed", summary: "3 个会话：2 个有改善，1 个没看出区别" });
    const mixed = replayView({ status: "ran", sessions: [ran("worse"), ran("unknown"), { sessionId: "x", status: "skipped", reason: "带附件" }, ran("same")] } as never);
    expect(mixed).toMatchObject({ summary: "4 个会话：0 个有改善，1 个没看出区别，1 个变差，2 个没有结论" });
    if (mixed.kind !== "replayed") throw new Error("expected replayed");
    expect(mixed.sessions.map((session) => session.verdict)).toEqual([
      { text: "变差", tone: "danger" }, { text: "没能判断", tone: "plain" }, { text: "未回放", tone: "plain" }, { text: "没看出区别", tone: "plain" },
    ]);
    expect(mixed.sessions[2]!.title).toBe("x");
  });

  it("模型换过时写明原会话用的模型", () => {
    const view = replayView({ status: "ran", sessions: [ran("same", { model: "sonnet", modelFallback: true, originalModel: "opus" }), ran("same", { model: "sonnet" })] } as never);
    if (view.kind !== "replayed") throw new Error("expected replayed");
    expect(view.sessions[0]!.model).toBe("sonnet（原会话用 opus，换成了这个）");
    expect(view.sessions[1]!.model).toBe("sonnet");
  });
});
