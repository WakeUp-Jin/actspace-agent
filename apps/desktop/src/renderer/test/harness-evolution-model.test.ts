import { describe, expect, it } from "vitest";
import type { EvolutionEditSummary, EvolutionHistoryEntry, EvolutionOverview } from "@actspace/shared";
import {
  decidedView, dayLabel, evaluationView, friendlyError, groupHistory, historySource, nextRunText, pendingRows,
  processingNote, processingStatus, runCardView, splitEdits, whenText, type QueuedDecision,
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
    expect(processingStatus(edit("a", "expired"))).toEqual({ text: "已过期", tone: "warn" });
    expect(processingStatus(edit("a", "failed"))).toEqual({ text: "生效失败", tone: "danger" });
    expect(processingNote(edit("a", "expired", { statusNote: "和现在的 Harness 有冲突。" }))).toBe("和现在的 Harness 有冲突，Harness 工程师下次运行时会改好再提交。");
    expect(processingNote(edit("a", "failed", { statusNote: "加载时出错" }))).toBe("加载时出错");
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
  it("拒绝写已拒绝；过期、失败和没发出去写原因", () => {
    expect(decidedView({ decision: "reject" })).toMatchObject({ prefix: "已拒绝", check: false });
    expect(decidedView({ decision: "approve", result: { outcome: "expired", message: "有冲突" } })).toMatchObject({ tone: "warn", suffix: "已过期：有冲突" });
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
  const entry = (id: string, day: number, source: EvolutionHistoryEntry["source"]): EvolutionHistoryEntry => ({ id, title: id, at: at(day), result: "applied", source });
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
    expect(historySource(entry("a", 2, { kind: "harness-engineer", abandonedBecause: "evaluation-worse" })).before).toBe("Harness 工程师 · 评估变差，自己放弃了");
  });
});

describe("friendlyError", () => {
  it("去掉 IPC 包装", () => {
    expect(friendlyError(new Error("Error invoking remote method 'x': Error: Harness 还没有启动"))).toBe("Harness 还没有启动");
    expect(friendlyError(undefined, "没成功")).toBe("没成功");
  });
});
