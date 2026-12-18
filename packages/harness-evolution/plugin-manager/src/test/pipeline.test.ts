import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { verifyPluginArtifact } from "@actspace/cordis-adapter";
import {
  buildReview, changedEntries, checkComposition, classifyEffective, commitWorktree, ensureRepo, harnessPaths, headOf, history, mergeEdit, readRepoAt,
  resolveComposition, copyEditFiles, startEdit, syncWithMain,
} from "@actspace/harness-repo";
import { afterEach, describe, expect, it } from "vitest";
import { buildBundle, checkImports, checkTypes, readBundleSources } from "../build.js";
import { BASE, BUILTIN, cleanTempDirs, FS_READ_MANIFEST, NO_HOST, requireBuiltRuntime, SOURCES_ROOT, sharedModules, sharedSpecifiers, tempDir, TYPES_ROOT } from "./fixtures.js";

afterEach(cleanTempDirs);

describe("plugin edit pipeline", () => {
  it("start with a copy → change a line → commit → sync → check → review → build → merge", async () => {
    requireBuiltRuntime();
    const dataRoot = await tempDir("actspace-pipeline-");
    const { head: approved } = await ensureRepo(dataRoot);

    // Start the edit with a copy of the built-in read-file plugin.
    const started = await startEdit(dataRoot, { name: "my-read", purpose: "读文件时多给一行提示", sessionId: "session-1" });
    const copied = await copyEditFiles(dataRoot, started.record, { copy: ["filesystem-read"] }, { sourcesRoot: SOURCES_ROOT, builtinManifests: new Map([["filesystem-read", FS_READ_MANIFEST]]) });
    expect(started).toMatchObject({ existing: false, record: { name: "my-read", branch: "edit/my-read", status: "editing" } });
    expect(copied).toContain("bundles/my-read/patch.yml");
    const { record } = started;

    // The Agent changes one line.
    const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
    await writeFile(file, `// 多给一行提示\n${await readFile(file, "utf8")}`);

    // Commit and sync.
    const committed = await commitWorktree(record, "改一行");
    expect(committed).toMatchObject({ status: "committed", created: true });
    expect(await syncWithMain(record)).toMatchObject({ status: "up-to-date" });

    // Check: read the branch, imports, types, composition.
    const repo = await readRepoAt(dataRoot, record.branch);
    if (!repo.ok) throw new Error(JSON.stringify(repo.failures));
    expect([...repo.value.bundles.keys()]).toEqual(["my-read"]);
    const bundleRoot = join(record.worktree, "bundles/my-read");
    expect(checkImports(await readBundleSources(bundleRoot, "bundles/my-read/"), await sharedSpecifiers(), "bundles/my-read/")).toEqual([]);
    expect(await checkTypes(bundleRoot, TYPES_ROOT, "bundles/my-read/")).toEqual([]);
    const resolved = resolveComposition({ builtin: BUILTIN, profile: repo.value.profile, bundles: repo.value.bundles });
    if (!resolved.ok) throw new Error(JSON.stringify(resolved.failures));
    expect(resolved.value.custom).toEqual([expect.objectContaining({ entryId: "filesystem-read", bundle: "my-read", side: "harness", kind: "replace" })]);
    const checked = checkComposition({ base: BASE, patches: resolved.value, host: NO_HOST });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures));
    const changes = changedEntries(BASE.composition.entries, checked.composition.entries);
    expect(changes).toEqual([{ entryId: "filesystem-read", side: "harness", change: "artifact" }]);
    const timing = classifyEffective(changes, { before: BASE.composition.entries, after: checked.composition.entries, kernelEntries: new Set(["tools-runtime"]), contextSourceEntries: new Set(), selfEntries: new Set() });
    expect(timing.effective).toBe("next-step");

    // Review against the approved commit.
    const review = await buildReview({ dataRoot, edit: record, approvedCommit: approved, sourcesRoot: SOURCES_ROOT, timing: { effective: timing.effective, kernelPlugins: [], hostPlugins: [] } });
    if (!review.ok) throw new Error(review.message);
    expect(review.review.summary).toContain("替换内置插件 filesystem-read（用 插件包 my-read 的 filesystem-read）");
    const changed = review.review.files.filter((item) => item.baseline === "builtin");
    expect(changed.map((item) => item.path)).toEqual(["bundles/my-read/plugins/filesystem-read/src/line-range.ts"]);
    expect(changed[0]!.diff).toContain("\n+// 多给一行提示");

    // Build.
    const built = await buildBundle({ bundleRoot, sharedModules: await sharedModules(), artifactRoot: join(dataRoot, "artifacts") });
    if (!built.ok) throw new Error(JSON.stringify(built.failures));
    expect((await verifyPluginArtifact(built.artifact)).manifest.plugin.pluginId).toBe("custom.my-read");

    // Merge.
    const merged = await mergeEdit(dataRoot, record, { kind: "修改", bundle: "my-read", summary: "读文件时多给一行提示", changes: review.review.summary, verification: ["检查通过", "构建成功", "下一步生效"] });
    expect(merged.status).toBe("merged");
    if (merged.status !== "merged") return;
    expect(await headOf(harnessPaths(dataRoot).repo)).toBe(merged.commit);
    const { commits } = await history(dataRoot, 5);
    expect(commits[0]!.fields).toMatchObject({ kind: "修改", bundle: "my-read", purpose: "读文件时多给一行提示", trigger: "用户要求", session: "session-1", verification: ["检查通过", "构建成功", "下一步生效"] });
    // git、构建和类型检查都是真跑的，CI 上会超过默认的 5 秒。
  }, 60_000);
});
