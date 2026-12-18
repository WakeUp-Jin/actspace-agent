import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EditRecord } from "../contracts.js";
import { startEdit, copyEditFiles } from "../edits.js";
import { runGit } from "../git.js";
import { harnessPaths, headOf } from "../repo.js";
import type { RepoContent } from "../read.js";
import { buildReview, summarize, toolChanges, type ReviewTiming } from "../review.js";
import { commitWorktree } from "../submit.js";
import { BUILTIN_MANIFESTS, cleanTempDirs, requireSources, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

const TIMING: ReviewTiming = { effective: "next-step", kernelPlugins: [], hostPlugins: [] };

it("keeps the not-enabled warning for a new bundle in this proposal, without listing an unrelated shared-pool addition", () => {
  const before: RepoContent = { profile: { bundles: [], overrides: [] }, bundles: new Map(), disabledBundles: [] };
  const after = { ...before, disabledBundles: ["mine", "foreign"] };
  expect(summarize(before, after, ["bundles/mine/context/system.md"])).toEqual(["插件包 mine 已写好但没有启用：它不在 harness.yml 的 bundles 里，不会加载"]);
});
const COPY = "bundles/my-read/plugins/filesystem-read";

async function mergeToMain(dataRoot: string, edit: EditRecord): Promise<void> {
  await runGit(harnessPaths(dataRoot).repo, ["merge", "--squash", edit.branch]);
  await runGit(harnessPaths(dataRoot).repo, ["commit", "-m", `合并 ${edit.name}`]);
}

async function changeOneLine(worktree: string): Promise<void> {
  const file = join(worktree, COPY, "src/line-range.ts");
  const lines = (await readFile(file, "utf8")).split("\n");
  lines.splice(0, 0, "// 改了一行");
  await writeFile(file, lines.join("\n"));
}

describe("buildReview", () => {
  it("diffs a copied built-in plugin against the built-in source", async () => {
    const sourcesRoot = requireSources();
    const dataRoot = await tempDir("actspace-data-");
    const started = await startEdit(dataRoot, { name: "my-read", purpose: "读文件多给一行", sessionId: "s" });
    await copyEditFiles(dataRoot, started.record, { copy: ["filesystem-read"] }, { sourcesRoot, builtinManifests: BUILTIN_MANIFESTS });
    const approved = (await headOf(harnessPaths(dataRoot).repo))!;
    await changeOneLine(started.record.worktree);
    await commitWorktree(started.record, "复制读文件并改一行");

    const result = await buildReview({ dataRoot, edit: started.record, approvedCommit: approved, sourcesRoot, timing: TIMING });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { review } = result;
    expect(review).toMatchObject({ kind: "plugin-edit", edit: "my-read", purpose: "读文件多给一行", effective: "next-step" });
    expect(review.summary).toEqual(expect.arrayContaining([
      expect.stringContaining("启用插件包 my-read"),
      "新增插件 custom.my-read.filesystem-read（复制自内置插件 actspace.filesystem-read）",
      expect.stringContaining("替换内置插件 filesystem-read"),
    ]));
    expect(review.hostCapabilities).toContain("filesystem.read");
    // A copied built-in plugin changes built-in tools; it adds none.
    expect(review.summary).toContain("修改工具 list_directory、present、read_file");
    expect(review.summary.some((line) => line.startsWith("新增工具"))).toBe(false);
    expect(review.changes).toEqual({
      tools: { added: [], changed: ["list_directory", "present", "read_file"], removed: [] },
      builtins: { replaced: ["filesystem-read"], disabled: [] },
    });

    const copied = review.files.filter((file) => file.path.startsWith(`${COPY}/src/`));
    expect(copied.map((file) => file.path)).toEqual([`${COPY}/src/line-range.ts`]);
    expect(copied[0]).toMatchObject({ status: "modified", baseline: "builtin" });
    const changed = copied[0]!.diff.split("\n").filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));
    expect(changed).toEqual(["+// 改了一行"]);
    expect(copied[0]!.diff.startsWith(`--- a/${COPY}/src/line-range.ts\n+++ b/${COPY}/src/line-range.ts\n@@`)).toBe(true);
    // Files that are not part of the built-in source compare with the approved commit.
    expect(review.files.find((file) => file.path === `${COPY}/manifest.json`)).toMatchObject({ status: "added", baseline: "approved" });
  });

  it("describes a later change with modify and remove lines", async () => {
    const sourcesRoot = requireSources();
    const dataRoot = await tempDir("actspace-data-");
    const first = await startEdit(dataRoot, { name: "my-read", purpose: "复制", sessionId: "s" });
    await copyEditFiles(dataRoot, first.record, { copy: ["filesystem-read"] }, { sourcesRoot, builtinManifests: BUILTIN_MANIFESTS });
    await commitWorktree(first.record, "复制");
    await mergeToMain(dataRoot, first.record);
    const approved = (await headOf(harnessPaths(dataRoot).repo))!;

    const second = await startEdit(dataRoot, { name: "tweak", purpose: "改一行并停用插件包", sessionId: "s" });
    await changeOneLine(second.record.worktree);
    await commitWorktree(second.record, "改一行");
    const modified = await buildReview({ dataRoot, edit: second.record, approvedCommit: approved, sourcesRoot, timing: TIMING });
    expect(modified.ok && modified.review.summary).toEqual(["修改插件 custom.my-read.filesystem-read", "修改工具 list_directory、present、read_file"]);
    expect(modified.ok && modified.review.changes).toEqual({ tools: { added: [], changed: ["list_directory", "present", "read_file"], removed: [] }, builtins: { replaced: [], disabled: [] } });

    await writeFile(join(second.record.worktree, "harness.yml"), "bundles: []\noverrides: []\n");
    await commitWorktree(second.record, "停用");
    const disabled = await buildReview({ dataRoot, edit: second.record, approvedCommit: approved, sourcesRoot, timing: TIMING });
    expect(disabled.ok && disabled.review.summary).toEqual([
      "停用插件包 my-read",
      "恢复内置插件 filesystem-read",
    ]);
    // The tools go back to the built-in plugin: nothing is removed.
    expect(disabled.ok && disabled.review.changes?.tools).toEqual({ added: [], changed: [], removed: [] });
  });

  it("reports an unreadable approved commit", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const edit = (await startEdit(dataRoot, { name: "x", purpose: "x", sessionId: "s" })).record;
    const result = await buildReview({ dataRoot, edit, approvedCommit: "0000000000000000000000000000000000000000", sourcesRoot: requireSources(), timing: TIMING });
    expect(result.ok === false && result.message).toContain("已批准的提交 0000000000000000000000000000000000000000 读不出来");
  });
});

describe("toolChanges", () => {
  // Only the fields toolChanges reads.
  const plugin = (dir: string, tools: string[], copied = false) => [dir, { dir, manifest: { id: `custom.x.${dir}`, contributions: { tools }, ...(copied ? { copiedFrom: { plugin: "actspace.shell", version: "1" } } : {}) } }] as const;
  const state = (...plugins: ReturnType<typeof plugin>[]) => ({ bundles: new Map([["x", { plugins: new Map(plugins) }]]) }) as unknown as RepoContent;

  it("adds and removes custom plugins' own tools", () => {
    expect(toolChanges(state(plugin("a", ["old_tool"])), state(plugin("b", ["date_diff"])), [])).toEqual({ added: ["date_diff"], changed: [], removed: ["old_tool"] });
  });

  it("counts a modified plugin's kept tools as changed, and a new tool only as added", () => {
    const changes = toolChanges(state(plugin("a", ["one", "two"])), state(plugin("a", ["one", "three"])), ["bundles/x/plugins/a/plugin.ts"]);
    expect(changes).toEqual({ added: ["three"], changed: ["one"], removed: ["two"] });
  });

  it("leaves an untouched plugin's tools out", () => {
    expect(toolChanges(state(plugin("a", ["one"])), state(plugin("a", ["one"])), ["harness.yml"])).toEqual({ added: [], changed: [], removed: [] });
  });
});
