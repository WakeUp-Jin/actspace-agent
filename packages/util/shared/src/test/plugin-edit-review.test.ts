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
});
