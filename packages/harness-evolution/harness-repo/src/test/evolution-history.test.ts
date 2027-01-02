import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { readEdit, readReview, startEdit, writeReview, type StartEditInput } from "../edits.js";
import { evolutionHistory } from "../evolution-history.js";
import { runGit } from "../git.js";
import { discardEdit, history, mergeEdit } from "../merge.js";
import { harnessPaths, MAIN_BRANCH } from "../repo.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

const PASSIVE = { kind: "passive", runId: "run-7" } as const;
const MERGE = { kind: "新增", bundle: "weather", summary: "加一个查天气的工具", changes: ["新增工具 weather"], verification: ["检查通过"] } as const;

async function start(dataRoot: string, name: string, extra: Partial<StartEditInput> = {}) {
  const { record } = await startEdit(dataRoot, { name, purpose: `目的 ${name}`, sessionId: "session-1", ...extra });
  await mkdir(dirname(join(record.worktree, `bundles/${name}/a.txt`)), { recursive: true });
  await writeFile(join(record.worktree, `bundles/${name}/a.txt`), `${name}\n`);
  await commitWorktree(record, `改 ${name}`);
  return record;
}

describe("passive edits in the repository", () => {
  it("records the trigger on start and the merge commit says Harness 工程师", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const record = await start(dataRoot, "weather", { trigger: PASSIVE, sessionId: "engineer-1" });
    expect(record.trigger).toEqual(PASSIVE);
    expect((await readEdit(dataRoot, "weather"))?.trigger).toEqual(PASSIVE);
    const merged = await mergeEdit(dataRoot, record, MERGE);
    expect(merged.status).toBe("merged");
    expect((await history(dataRoot)).commits[0]?.fields).toMatchObject({ trigger: "Harness 工程师", session: "engineer-1" });
    // An active edit stays 用户要求.
    const active = await start(dataRoot, "tide");
    expect(active.trigger).toBeUndefined();
    await mergeEdit(dataRoot, active, { ...MERGE, bundle: "tide" });
    expect((await history(dataRoot)).commits[0]?.fields?.trigger).toBe("用户要求");
  });

  it("keeps the review next to the record, and removing the edit removes it", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const record = await start(dataRoot, "weather", { trigger: PASSIVE });
    const review: PluginEditReview = { kind: "plugin-edit", edit: "weather", purpose: "p", summary: ["新增工具 weather"], effective: "next-step", hostCapabilities: [], kernelPlugins: [], hostPlugins: [], files: [], reason: "天气不对", evidence: [{ text: "依据" }] };
    expect(await readReview(dataRoot, "weather")).toBeUndefined();
    await writeReview(dataRoot, "weather", { schemaVersion: 1, commitSummary: "加天气", review });
    expect(await readReview(dataRoot, "weather")).toEqual({ schemaVersion: 1, commitSummary: "加天气", review });
    await discardEdit(dataRoot, record, "不要");
    expect((await history(dataRoot)).archived[0]?.detail).toMatchObject({ rationale: "天气不对；依据", evaluation: "未评估：尚无评估结果" });
    expect(await readReview(dataRoot, "weather")).toBeUndefined();
  });

  it("history can return everything, and the archive keeps trigger, result and reasons", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const { repo } = harnessPaths(dataRoot);
    const rejected = await start(dataRoot, "rejected-one", { trigger: PASSIVE });
    await discardEdit(dataRoot, rejected, "用户拒绝", { result: "已拒绝", userReason: "不想要 这个：换一个" });
    const worse = await start(dataRoot, "worse-one", { trigger: PASSIVE });
    await discardEdit(dataRoot, worse, "评估变差", { result: "已放弃" });
    const mine = await start(dataRoot, "mine");
    await discardEdit(dataRoot, mine, "不要了");
    // 一次写入 25 个真实空提交，避免在高负载下为分页数据连续启动 25 次 Git。
    const ref = `refs/heads/${MAIN_BRANCH}`;
    const input = Array.from({ length: 25 }, (_, i) => [
      `commit ${ref}`, `committer Test <test@example.com> ${1700000000 + i} +0000`,
      "data <<END", `手改 ${i}`, "END", ...(i === 0 ? [`from ${ref}^0`] : []), "",
    ].join("\n")).join("\n");
    await runGit(repo, ["fast-import", "--quiet"], { input });

    expect((await history(dataRoot)).commits).toHaveLength(20);
    const all = await history(dataRoot, "all");
    expect(all.commits).toHaveLength(26);
    const byName = Object.fromEntries(all.archived.map(item => [item.name, item.detail]));
    expect(byName["rejected-one"]).toMatchObject({ purpose: "目的 rejected-one", trigger: "Harness 工程师", result: "已拒绝", userReason: "不想要 这个：换一个" });
    expect(byName["worse-one"]).toMatchObject({ trigger: "Harness 工程师", result: "已放弃" });
    expect(byName["mine"]).toMatchObject({ session: "session-1" });
    expect(byName["mine"]?.trigger).toBeUndefined();
  });

  it("keeps a normal Session's rejection and abandonment reasons on their own archive entries", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const rejected = await discardEdit(dataRoot, await start(dataRoot, "refused"), "暂不需要", { result: "已拒绝", userReason: "暂不需要" });
    const dropped = await discardEdit(dataRoot, await start(dataRoot, "stopped"), "改用另一个方案");
    const entries = await evolutionHistory(dataRoot);
    expect(entries.find(entry => entry.ref === rejected.archiveRef)?.source).toEqual({ kind: "user", sessionId: "session-1", userReason: "暂不需要" });
    expect(entries.find(entry => entry.ref === dropped.archiveRef)?.source).toEqual({ kind: "user", sessionId: "session-1", abandonedReason: "改用另一个方案" });
  });

  it("evolutionHistory lists applied, rejected and abandoned edits, active and passive, newest first", async () => {
    const dataRoot = await tempDir("actspace-data-");
    const applied = await start(dataRoot, "applied-one", { trigger: PASSIVE });
    await mergeEdit(dataRoot, applied, MERGE);
    const mine = await start(dataRoot, "mine");
    await mergeEdit(dataRoot, mine, { ...MERGE, bundle: "mine" });
    const rejected = await start(dataRoot, "rejected-one", { trigger: PASSIVE });
    await discardEdit(dataRoot, rejected, "用户拒绝", { result: "已拒绝", userReason: "不要" });
    const worse = await start(dataRoot, "worse-one", { trigger: PASSIVE });
    await discardEdit(dataRoot, worse, "评估变差", { result: "已放弃" });
    const dropped = await start(dataRoot, "dropped-one");
    await discardEdit(dataRoot, dropped, "不要了");

    const entries = await evolutionHistory(dataRoot);
    const find = (title: string) => entries.find(entry => entry.title === title);
    expect(find("目的 applied-one")).toMatchObject({ result: "applied", source: { kind: "harness-engineer" } });
    expect(find("目的 mine")).toMatchObject({ result: "applied", source: { kind: "user", sessionId: "session-1" } });
    expect(find("目的 rejected-one")).toMatchObject({ result: "rejected", source: { kind: "harness-engineer", userReason: "不要" } });
    expect(find("目的 worse-one")).toMatchObject({ result: "abandoned", source: { kind: "harness-engineer", abandonedReason: "评估变差" } });
    expect(find("目的 dropped-one")).toMatchObject({ result: "abandoned", source: { kind: "user", sessionId: "session-1" } });
    // The initial commit is not an edit.
    expect(entries).toHaveLength(5);
    for (const entry of entries) expect(entry.ref).toMatch(entry.result === "applied" ? /^[0-9a-f]{40}$/ : /^refs\/archive\//);
    const times = entries.map(entry => Date.parse(entry.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
