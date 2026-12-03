import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readEdit, startEdit } from "../edits.js";
import { runGit } from "../git.js";
import { discardEdit, formatCommitMessage, history, mergeEdit, parseCommitMessage, type CommitFields } from "../merge.js";
import { harnessPaths, headOf } from "../repo.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function write(root: string, file: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), content);
}

async function setup(name = "weather") {
  const dataRoot = await tempDir("actspace-data-");
  const record = (await startEdit(dataRoot, { name, purpose: "查天气\n要快", sessionId: "session-1" })).record;
  return { dataRoot, record, repo: harnessPaths(dataRoot).repo };
}

const INPUT = { kind: "新增", bundle: "weather", summary: "加一个查天气的工具", changes: ["新增插件 custom.weather.tools", "新增工具 weather"], verification: ["检查通过", "加载成功", "下一步生效"] } as const;

describe("commit message", () => {
  it("rejects a long malformed title without repeatedly scanning bundle delimiters", () => {
    expect(parseCommitMessage(`新增(${"a): a".repeat(100_000)}\n`)).toBeUndefined();
    const fields: CommitFields = { ...INPUT, bundle: "a(b)", summary: "has ): delimiter", purpose: "x", trigger: "用户要求", session: "s" };
    expect(parseCommitMessage(formatCommitMessage(fields))).toEqual(fields);
  });
  it("round-trips every field", () => {
    const fields: CommitFields = { ...INPUT, purpose: "查天气", trigger: "用户要求", session: "s1" };
    const text = formatCommitMessage(fields);
    expect(text).toBe("新增(weather): 加一个查天气的工具\n\n目的: 查天气\n触发: 用户要求\n变更: 新增插件 custom.weather.tools；新增工具 weather\n验证: 检查通过；加载成功；下一步生效\n会话: s1\n");
    expect(parseCommitMessage(text)).toEqual(fields);
    expect(parseCommitMessage("初始化 Harness 仓库")).toBeUndefined();
  });
  it("round-trips optional rationale and evaluation after changes, while old messages remain valid", () => {
    const fields: CommitFields = { ...INPUT, purpose: "查天气", trigger: "Harness 工程师", session: "s1", rationale: "会话里反复失败", evaluation: "Harbor 持平；回放有改善" };
    const text = formatCommitMessage(fields);
    expect(text.indexOf("依据:")).toBeGreaterThan(text.indexOf("变更:"));
    expect(text.indexOf("评估:")).toBeLessThan(text.indexOf("验证:"));
    expect(parseCommitMessage(text)).toEqual(fields);
  });

});

describe("mergeEdit", () => {
  it("adds exactly one commit to main with all five fields and removes the edit", async () => {
    const { dataRoot, record, repo } = await setup();
    const before = await headOf(repo);
    await write(record.worktree, "bundles/weather/a.txt", "a\n");
    await commitWorktree(record, "第一步");
    await write(record.worktree, "bundles/weather/b.txt", "b\n");
    await commitWorktree(record, "第二步");

    const result = await mergeEdit(dataRoot, record, INPUT);
    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect((await runGit(repo, ["rev-list", "--count", `${before}..main`])).stdout.trim()).toBe("1");
    expect(await headOf(repo)).toBe(result.commit);
    expect((await runGit(repo, ["show", "--name-only", "--format=", "main"])).stdout.trim().split("\n").sort()).toEqual(["bundles/weather/a.txt", "bundles/weather/b.txt"]);

    const { commits } = await history(dataRoot);
    expect(commits[0]).toMatchObject({ commit: result.commit, title: "新增(weather): 加一个查天气的工具" });
    expect(commits[0]!.fields).toEqual({ ...INPUT, purpose: "查天气 要快", trigger: "用户要求", session: "session-1", rationale: "用户要求：查天气 要快", evaluation: "未评估：主动修改，用户当场验证" });
    expect(commits.at(-1)!.fields).toBeUndefined();

    expect(existsSync(record.worktree)).toBe(false);
    expect((await runGit(repo, ["branch", "--list", record.branch])).stdout.trim()).toBe("");
    expect(await readEdit(dataRoot, record.name)).toBeUndefined();
  });

  it("reports an empty edit and keeps it", async () => {
    const { dataRoot, record } = await setup();
    expect((await mergeEdit(dataRoot, record, INPUT)).status).toBe("empty");
    expect(await readEdit(dataRoot, record.name)).toBeDefined();
  });

  it("is blocked by a conflict with main and leaves main unchanged", async () => {
    const { dataRoot, record, repo } = await setup();
    const other = (await startEdit(dataRoot, { name: "other", purpose: "x", sessionId: "s" })).record;
    await write(other.worktree, "bundles/weather/a.txt", "other\n");
    await commitWorktree(other, "other");
    await mergeEdit(dataRoot, other, { ...INPUT, summary: "other" });
    const head = await headOf(repo);

    await write(record.worktree, "bundles/weather/a.txt", "mine\n");
    await commitWorktree(record, "mine");
    const result = await mergeEdit(dataRoot, record, INPUT);
    expect(result.status).toBe("blocked");
    if (result.status === "blocked") expect(result.failures[0]!.nextStep).toContain("同步");
    expect(await headOf(repo)).toBe(head);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
    expect(existsSync(record.worktree)).toBe(true);
  });

  it("is blocked by uncommitted files in the main checkout and names them", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(record.worktree, "bundles/weather/a.txt", "a\n");
    await commitWorktree(record, "a");
    await write(repo, "stray.txt", "x\n");
    const result = await mergeEdit(dataRoot, record, INPUT);
    expect(result.status === "blocked" && result.failures[0]!.message).toContain("stray.txt");
  });
});

describe("discardEdit", () => {
  it("archives the files as they were and removes the edit", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(record.worktree, "bundles/weather/committed.txt", "committed\n");
    await commitWorktree(record, "已提交");
    await write(record.worktree, "bundles/weather/draft.txt", "not committed yet\n");

    const result = await discardEdit(dataRoot, record, "用户不要了");
    expect(result.archiveRef).toMatch(/^refs\/archive\/weather-\d{8}T\d{6}Z$/);
    expect((await runGit(repo, ["show", `${result.archiveRef}:bundles/weather/draft.txt`])).stdout).toBe("not committed yet\n");
    expect((await runGit(repo, ["show", `${result.archiveRef}:bundles/weather/committed.txt`])).stdout).toBe("committed\n");
    expect(existsSync(record.worktree)).toBe(false);
    expect((await runGit(repo, ["branch", "--list", record.branch])).stdout.trim()).toBe("");
    expect(await readEdit(dataRoot, record.name)).toBeUndefined();

    const { archived } = await history(dataRoot);
    expect(archived).toEqual([expect.objectContaining({ ref: result.archiveRef, name: "weather", commit: result.commit, title: "放弃 weather: 用户不要了" })]);
  });

  it("archives an edit whose worktree folder is already gone", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(record.worktree, "bundles/weather/a.txt", "a\n");
    await commitWorktree(record, "a");
    await runGit(repo, ["worktree", "remove", "--force", record.worktree]);
    const result = await discardEdit(dataRoot, record, "x");
    expect((await runGit(repo, ["show", `${result.archiveRef}:bundles/weather/a.txt`])).stdout).toBe("a\n");
  });
});
