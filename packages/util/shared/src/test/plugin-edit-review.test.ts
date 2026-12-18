import { describe, expect, it } from "vitest";
import { PLUGIN_EDIT_REVIEW_LIMITS, pluginEditReviewProblem, truncatePluginEditReview, type PluginEditReview } from "../runtime-v2/permission";

const review = (files: PluginEditReview["files"] = []): PluginEditReview => ({
  kind: "plugin-edit",
  edit: "weather",
  purpose: "加一个查天气的工具",
  summary: ["新增插件包 weather"],
  effective: "next-step",
  hostCapabilities: ["network"],
  kernelPlugins: [],
  hostPlugins: [],
  files,
});
const file = (path: string, diff: string) => ({ path, status: "added" as const, baseline: "approved" as const, diff, truncated: false });
const lines = (count: number, width = 10) => Array.from({ length: count }, (_, index) => `+${String(index).padStart(width, "x")}`).join("\n");

describe("plugin edit review", () => {
  it("accepts a valid review", () => {
    expect(pluginEditReviewProblem(review([file("bundles/weather/patch.yml", "+- insert: {}")]))).toBeUndefined();
  });

  it("names the bad field", () => {
    expect(pluginEditReviewProblem({ ...review(), effective: "later" })).toContain("effective");
    expect(pluginEditReviewProblem({ ...review(), kind: "other" })).toContain("kind");
    expect(pluginEditReviewProblem(review([{ ...file("a", ""), status: "renamed" as never }]))).toContain("files[0].status");
    expect(pluginEditReviewProblem({ ...review(), summary: [1] })).toContain("summary");
  });

  it("accepts a review with or without structured changes, and names a bad one", () => {
    const changes = { tools: { added: ["weather"], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] } };
    expect(pluginEditReviewProblem({ ...review(), changes })).toBeUndefined();
    expect(pluginEditReviewProblem(review())).toBeUndefined();
    expect(pluginEditReviewProblem({ ...review(), changes: { ...changes, tools: { added: [1], changed: [], removed: [] } } })).toContain("review.changes.tools.added");
    expect(pluginEditReviewProblem({ ...review(), changes: { tools: changes.tools } })).toContain("review.changes.builtins");
  });

  it("cuts a file over 2000 lines and marks it truncated", () => {
    const cut = truncatePluginEditReview(review([file("big.ts", lines(2500)), file("small.ts", lines(3))]));
    expect(cut.files[0]!.diff.split("\n")).toHaveLength(PLUGIN_EDIT_REVIEW_LIMITS.fileLines);
    expect(cut.files[0]!.truncated).toBe(true);
    expect(cut.files[1]!.truncated).toBe(false);
    expect(pluginEditReviewProblem(cut)).toBeUndefined();
  });

  it("cuts the largest file first when the whole review is over 400 KB", () => {
    const cut = truncatePluginEditReview(review([file("a.ts", lines(1900, 150)), file("b.ts", lines(1900, 150)), file("c.ts", lines(10))]));
    expect(new TextEncoder().encode(JSON.stringify(cut)).length).toBeLessThanOrEqual(PLUGIN_EDIT_REVIEW_LIMITS.requestBytes);
    expect(cut.files.filter((entry) => entry.truncated).map((entry) => entry.path)).toEqual(["a.ts", "b.ts"]);
    expect(cut.files[2]!.truncated).toBe(false);
    expect(pluginEditReviewProblem(cut)).toBeUndefined();
  });

  it("rejects a review that is over the limits", () => {
    expect(pluginEditReviewProblem(review([file("big.ts", lines(2001))]))).toContain("2000");
    expect(pluginEditReviewProblem(review([file("a.ts", lines(1900, 150)), file("b.ts", lines(1900, 150))]))).toContain("bytes");
  });

  describe("context and replay review fields", () => {
    const entry = { entryId: "system/test", mode: "replace" as const, defaultText: "old", finalText: "new", diff: "--- default\n+++ final\n@@ -1 +1 @@\n-old\n+new", residentDelta: -1 };
    const changes = { tools: { added: [], changed: [], removed: [] }, builtins: { replaced: [], disabled: [] }, context: [entry] };
    const replay = { status: "ran" as const, sessions: [{ sessionId: "s1", status: "ran" as const, verdict: "same" as const, reason: "Same answer", tracePaths: { current: "/eval/current.json", candidate: "/eval/candidate.json" } }] };

    it("accepts context-only reviews and rejects malformed new fields", () => {
      expect(pluginEditReviewProblem({ ...review(), changes, kinds: ["context"], replaySessions: ["s1"], replay })).toBeUndefined();
      for (const [field, value] of Object.entries({ entryId: "", mode: "edit", defaultText: 0, finalText: null, diff: [], residentDelta: 0.1, truncated: "true" })) {
        expect(pluginEditReviewProblem({ ...review(), changes: { ...changes, context: [{ ...entry, [field]: value }] } })).toContain(`context[0].${field}`);
      }
      expect(pluginEditReviewProblem({ ...review(), changes: { ...changes, context: [{ ...entry, mode: ["replace"] }] } })).toContain("mode");
      expect(pluginEditReviewProblem({ ...review(), kinds: ["code"] })).toContain("kinds");
      expect(pluginEditReviewProblem({ ...review(), replaySessions: ["1", "2", "3", "4"] })).toContain("replaySessions");
      expect(pluginEditReviewProblem({ ...review(), replay: { ...replay, sessions: [{ ...replay.sessions[0], verdict: "better" }] } })).toContain("verdict");
    });

    it("bounds multibyte context texts, unified diffs and replay explanations without mutating input", () => {
      const input: PluginEditReview = { ...review([file("small.ts", "+untouched")]), changes: { ...changes, context: [{ ...entry, defaultText: "文😀".repeat(100_000), finalText: "变😀".repeat(100_000), diff: lines(3000, 100) }] }, replaySessions: ["s1", "s2", "s3", "s4"], replay: { ...replay, sessions: [{ ...replay.sessions[0]!, reason: "R".repeat(100_000) }] } };
      const cut = truncatePluginEditReview(input);
      expect(new TextEncoder().encode(JSON.stringify(cut)).length).toBeLessThanOrEqual(PLUGIN_EDIT_REVIEW_LIMITS.requestBytes);
      expect(pluginEditReviewProblem(cut)).toBeUndefined();
      expect(cut.changes!.context![0]!.truncated).toBe(true);
      expect(cut.files[0]!.diff).toBe("+untouched");
      expect(cut.replaySessions).toHaveLength(3);
      expect(cut.replay!.sessions[0]!.reason.length).toBe(1000);
      expect(cut.replay!.sessions[0]!.tracePaths).toEqual(replay.sessions[0]!.tracePaths);
      expect(input.changes!.context![0]!.defaultText).toHaveLength(300_000);
      expect(input.changes!.context![0]!.truncated).toBeUndefined();
    });
  });

  describe("passive edit fields", () => {
    const report = {
      schemaVersion: 1 as const,
      generatedAt: "2026-12-02T03:10:00.000Z",
      datasets: ["terminal-bench-sample@2.0"],
      model: "m",
      place: "local" as const,
      trialsPerTask: 2,
      taskCount: 10,
      taskWeight: 0.1,
      current: { meanScore: 0.5, correctTrials: 10, totalTrials: 20 },
      candidate: { meanScore: 0.6, correctTrials: 12, totalTrials: 20 },
      delta: 0.1,
      tasks: [{ task: "a", trials: 2, current: { meanScore: 0.5, correctTrials: 1 }, candidate: { meanScore: 1, correctTrials: 2 } }],
      currentFromBaseline: false,
      resultDir: "/tmp/eval/x",
    };

    it("accepts a review with reason, evidence and every evaluation outcome; old reviews still pass", () => {
      const passive = { ...review(), reason: "bash 输出占了 34% 的上下文", evidence: [{ text: "9 个会话被迫压缩", sessionId: "s1" }, { text: "没有会话 id 的一条" }] };
      expect(pluginEditReviewProblem(passive)).toBeUndefined();
      for (const evaluation of [
        { status: "passed", report },
        { status: "worse", report },
        { status: "not-evaluated", reason: "environment", message: "没装 Docker" },
        { status: "not-evaluated", reason: "error", message: "评估出错", logPath: "/tmp/log" },
        { status: "unsupported", message: "Host 插件评估不到" },
      ]) expect(pluginEditReviewProblem({ ...passive, evaluation })).toBeUndefined();
      expect(pluginEditReviewProblem(review())).toBeUndefined();
    });

    it("names the bad passive field", () => {
      expect(pluginEditReviewProblem({ ...review(), reason: "" })).toContain("review.reason");
      expect(pluginEditReviewProblem({ ...review(), reason: "x".repeat(PLUGIN_EDIT_REVIEW_LIMITS.reasonChars + 1) })).toContain("review.reason");
      expect(pluginEditReviewProblem({ ...review(), evidence: [{ text: 1 }] })).toContain("evidence[0].text");
      expect(pluginEditReviewProblem({ ...review(), evidence: [{ text: "ok", sessionId: "" }] })).toContain("evidence[0].sessionId");
      expect(pluginEditReviewProblem({ ...review(), evidence: Array.from({ length: 21 }, () => ({ text: "x" })) })).toContain("review.evidence");
      expect(pluginEditReviewProblem({ ...review(), evaluation: { status: "maybe" } })).toContain("evaluation.status");
      expect(pluginEditReviewProblem({ ...review(), evaluation: { status: "passed", report: { ...report, place: "moon" } } })).toBe("evaluation.report.place must be local, modal, daytona or cloud");
      for (const place of ["cloud", "modal", "daytona"] as const) expect(pluginEditReviewProblem({ ...review(), evaluation: { status: "passed", report: { ...report, place } } })).toBeUndefined();
      expect(pluginEditReviewProblem({ ...review(), evaluation: { status: "not-evaluated", reason: "nope", message: "x" } })).toContain("evaluation.reason");
    });

    it("cuts an over-long reason and evidence so the result is valid", () => {
      const cut = truncatePluginEditReview({ ...review(), reason: "x".repeat(1000), evidence: Array.from({ length: 30 }, () => ({ text: "y".repeat(900) })) });
      expect(cut.reason!.length).toBe(PLUGIN_EDIT_REVIEW_LIMITS.reasonChars);
      expect(cut.evidence).toHaveLength(PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems);
      expect(pluginEditReviewProblem(cut)).toBeUndefined();
    });
  });
});
