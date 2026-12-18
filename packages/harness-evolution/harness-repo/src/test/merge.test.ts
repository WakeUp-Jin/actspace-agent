import { isMainHeadError, MainHeadError, recordMainHead } from "../main-head.js";
import { isTrialError, TrialError } from "../trial.js";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readEdit, startEdit } from "../edits.js";
import { runGit } from "../git.js";
import { snapshotAfterSubmit, discardEdit, formatCommitMessage, history, mergeEdit, resumeMerge, parseCommitMessage, type CommitFields } from "../merge.js";
import { harnessPaths, headOf } from "../repo.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";
import { homePath } from "@actspace/shared";

afterEach(cleanTempDirs);

it("recognizes guard and trial errors without a shared constructor", () => {
  const guard = new MainHeadError("main 已改变");
  const trial = new TrialError("冲突", ["a.txt"]);
  expect(isMainHeadError({ name: guard.name, message: guard.message })).toBe(true);
  expect(isTrialError({ name: trial.name, message: trial.message, conflicts: trial.conflicts })).toBe(true);
  expect(isTrialError({ name: trial.name, message: trial.message, conflicts: [null] })).toBe(false);
  expect(isMainHeadError(trial)).toBe(false);
});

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
  async function legacyGuidance(dataRoot: string, repo: string, promoted = false) {
    const agentId = "agt_legacy";
    const path = `agents/${agentId}/context/system.md`;
    await write(repo, path, "old application guidance");
    await write(homePath(dataRoot, "agents"), `${agentId}/agent.json`, JSON.stringify({ schemaVersion: 1, id: agentId, origin: "coordinator", scope: promoted ? "global" : { space: "spc_old" }, ...(promoted ? { promotedAt: "2026-12-01T00:00:00Z" } : {}) }));
    await write(homePath(dataRoot, "spaces"), "spc_old/space.json", JSON.stringify({ schemaVersion: 1, id: "spc_old", members: [{ agentId, addedBy: "coordinator" }] }));
    return path;
  }

  async function legacyDeletion(repo: string) {
    const dir = "agents/agt_removed";
    const paths = [`${dir}/harness.yml`, `${dir}/context/system.md`];
    await write(repo, paths[0]!, "bundles: []\noverrides: []\n");
    await write(repo, paths[1]!, "---\nmode: append\n---\nremoved guidance");
    await runGit(repo, ["add", "--", ...paths]);
    await runGit(repo, ["commit", "--only", "-m", "old Agent configuration", "--", ...paths]);
    await recordMainHead(dirname(dirname(repo)), (await headOf(repo))!);
    await rm(join(repo, dir), { recursive: true });
    return { dir, paths };
  }

  it.each([false, true])("repairs an identity-deleted Agent's complete unstaged deletion before merging (mixed guidance=%s)", async (mixed) => {
    const { dataRoot, record, repo } = await setup();
    const guidance = mixed ? await legacyGuidance(dataRoot, repo) : undefined;
    const { dir, paths } = await legacyDeletion(repo);
    await write(record.worktree, "bundles/weather/a.txt", "private improvement");
    await commitWorktree(record, "private improvement");
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "merged" });
    expect((await runGit(repo, ["ls-tree", "-r", "--name-only", "main", "--", dir])).stdout).toBe("");
    const deleted = (await runGit(repo, ["log", "--format=%s", "-1", "--", ...paths])).stdout;
    expect(deleted).toContain("删除 Agent 配置：agt_removed");
    if (guidance) expect((await runGit(repo, ["show", `main:${guidance}`])).stdout).toContain("old application guidance");
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
  });

  it("repairs only a deleted identity's exact configuration paths while keeping unrelated index and worktree changes", async () => {
    const { dataRoot, record, repo } = await setup();
    const { paths } = await legacyDeletion(repo);
    await write(repo, "user.txt", "staged");
    await runGit(repo, ["add", "--", "user.txt"]);
    await write(repo, "user.txt", "unstaged");
    await write(repo, "untracked.txt", "untracked");
    const before = (await runGit(repo, ["status", "--porcelain", "--", "user.txt", "untracked.txt"])).stdout;
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "blocked" });
    expect((await runGit(repo, ["log", "-1", "--format=%s"])).stdout).toContain("删除 Agent 配置：agt_removed");
    expect((await runGit(repo, ["show", "--format=", "--name-only", "HEAD"])).stdout.trim().split("\n").sort()).toEqual([...paths].sort());
    expect((await runGit(repo, ["show", ":user.txt"])).stdout).toBe("staged");
    expect((await runGit(repo, ["status", "--porcelain", "--", "user.txt", "untracked.txt"])).stdout).toBe(before);
  });

  it.each(["identity-exists", "directory-exists", "partial-deletion", "staged-deletion", "mixed-index", "staged-modification"])("does not adopt an ambiguous legacy deletion (%s)", async (condition) => {
    const { dataRoot, record, repo } = await setup();
    const { dir, paths } = await legacyDeletion(repo);
    if (condition === "identity-exists") await write(homePath(dataRoot, "agents"), "agt_removed/agent.json", "{}");
    if (condition === "directory-exists") await mkdir(join(repo, dir));
    if (condition === "partial-deletion") await write(repo, paths[0]!, "bundles: []\noverrides: []\n");
    if (condition === "staged-deletion") await runGit(repo, ["add", "-A", "--", dir]);
    if (condition === "mixed-index") await runGit(repo, ["add", "-A", "--", paths[0]!]);
    if (condition === "staged-modification") {
      await write(repo, paths[0]!, "bundles: [user-edit]\noverrides: []\n");
      await runGit(repo, ["add", "--", paths[0]!]);
      await rm(join(repo, dir), { recursive: true });
    }
    const before = await headOf(repo);
    const status = (await runGit(repo, ["status", "--porcelain", "-z"])).stdout;
    const index = (await runGit(repo, ["diff", "--cached", "--binary"])).stdout;
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "blocked" });
    expect(await headOf(repo)).toBe(before);
    expect((await runGit(repo, ["status", "--porcelain", "-z"])).stdout).toBe(status);
    expect((await runGit(repo, ["diff", "--cached", "--binary"])).stdout).toBe(index);
  });

  it.each([false, true])("repairs only legacy application guidance before merging (promoted=%s)", async (promoted) => {
    const { dataRoot, record, repo } = await setup();
    const path = await legacyGuidance(dataRoot, repo, promoted);
    await write(record.worktree, "agents/agt_target/context/tool/read_file/description.md", "---\nmode: append\n---\nprivate improvement");
    await commitWorktree(record, "private improvement");
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "merged" });
    expect((await runGit(repo, ["show", `main:${path}`])).stdout).toBe("---\nmode: append\n---\nold application guidance");
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
  });

  it("leaves unrelated staged, unstaged and untracked files intact while repairing legacy guidance", async () => {
    const { dataRoot, record, repo } = await setup();
    const path = await legacyGuidance(dataRoot, repo);
    await write(repo, "staged.txt", "staged version");
    await runGit(repo, ["add", "--", "staged.txt"]);
    await write(repo, "staged.txt", "unstaged version");
    await write(repo, "user.txt", "untracked");
    const before = (await runGit(repo, ["status", "--porcelain", "--", "staged.txt", "user.txt"])).stdout;
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "blocked", failures: [expect.objectContaining({ stage: "sync" })] });
    expect((await runGit(repo, ["show", `main:${path}`])).stdout).toBe("---\nmode: append\n---\nold application guidance");
    expect((await runGit(repo, ["show", ":staged.txt"])).stdout).toBe("staged version");
    expect((await runGit(repo, ["status", "--porcelain", "--", "staged.txt", "user.txt"])).stdout).toBe(before);
    expect((await runGit(repo, ["show", "--format=", "--name-only", "HEAD"])).stdout.trim()).toBe(path);
  });

  it("does not adopt arbitrary Agent files or guidance without application provenance", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(repo, "agents/agt_unknown/context/system.md", "user guidance");
    await write(repo, "agents/agt_unknown/harness.yml", "bundles: []");
    const before = await headOf(repo);
    expect(await mergeEdit(dataRoot, record, INPUT)).toMatchObject({ status: "blocked" });
    expect(await headOf(repo)).toBe(before);
  });
  it("adds exactly one commit to main with all five fields and removes the edit", async () => {
    const { dataRoot, record, repo } = await setup();
    const before = await headOf(repo);
    await write(record.worktree, "bundles/weather/a.txt", "a\n");
    await commitWorktree(record, "第一步");
    await write(record.worktree, "bundles/weather/b.txt", "b\n");
    await commitWorktree(record, "第二步");
    const tip = await headOf(repo, record.branch);

    const result = await mergeEdit(dataRoot, record, INPUT);
    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect((await runGit(repo, ["rev-list", "--first-parent", "--count", `${before}..main`])).stdout.trim()).toBe("1");
    expect((await runGit(repo, ["show", "-s", "--format=%P", "main"])).stdout.trim()).toBe(before + " " + tip);
    expect((await runGit(repo, ["log", "--format=%s", "main^1..main^2"])).stdout.trim().split("\n")).toEqual(["第二步", "第一步"]);
    expect(await headOf(repo)).toBe(result.commit);
    expect((await runGit(repo, ["diff", "--name-only", "main^1", "main"])).stdout.trim().split("\n").sort()).toEqual(["bundles/weather/a.txt", "bundles/weather/b.txt"]);

    const { commits } = await history(dataRoot);
    expect(commits[0]).toMatchObject({ commit: result.commit, title: "新增(weather): 加一个查天气的工具" });
    expect(commits[0]!.fields).toEqual({ ...INPUT, purpose: "查天气 要快", trigger: "用户要求", session: "session-1", rationale: "用户要求：查天气 要快", evaluation: "未评估：主动修改，用户当场验证" });
    expect(commits.at(-1)!.fields).toBeUndefined();

    expect(existsSync(record.worktree)).toBe(false);
    expect((await runGit(repo, ["branch", "--list", record.branch])).stdout.trim()).toBe("");
    expect(await readEdit(dataRoot, record.name)).toBeUndefined();
  });

  it("retains each later tip, index and draft across snapshot retries without duplicating an unchanged snapshot", async () => {
    const { dataRoot, record, repo } = await setup();
    const edit = { ...record, submittedCommit: await headOf(repo, record.branch) };
    const save = () => snapshotAfterSubmit(dataRoot, edit, "merged");
    await write(record.worktree, "notes.md", "draft");
    const first = await save();
    expect(await save()).toEqual(first);
    await write(record.worktree, "notes.md", "staged");
    await runGit(record.worktree, ["add", "notes.md"]);
    await write(record.worktree, "notes.md", "draft");
    const second = await save();
    expect(second).toHaveLength(2);
    expect(await save()).toEqual(second);
    await runGit(record.worktree, ["commit", "-m", "later"]);
    const third = await save();
    expect(third).toHaveLength(3);
    expect((await runGit(repo, ["rev-parse", third[2] + "^1"])).stdout.trim()).toBe(await headOf(repo, record.branch));
    await write(record.worktree, "notes.md", "updated");
    const last = await save();
    expect(last).toHaveLength(4);
    expect((await runGit(repo, ["show", first[0] + ":notes.md"])).stdout).toBe("draft");
    expect((await runGit(repo, ["show", second[1] + "^2:notes.md"])).stdout).toBe("staged");
    expect((await runGit(repo, ["show", last[3] + ":notes.md"])).stdout).toBe("updated");
  });

  it("records the exact merge before checkout and resumes it once", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(record.worktree, "draft.txt", "submitted");
    await commitWorktree(record, "提交");
    const before = (await headOf(repo))!;
    let planned = "";
    await expect(mergeEdit(dataRoot, record, INPUT, { journal: async commit => {
      planned = commit;
      expect(await headOf(repo)).toBe(before);
      expect(existsSync(join(repo, "draft.txt"))).toBe(false);
      throw new Error("interrupted before checkout");
    } })).rejects.toThrow("interrupted before checkout");
    await resumeMerge(dataRoot, before, planned);
    await resumeMerge(dataRoot, before, planned);
    expect(await headOf(repo)).toBe(planned);
    expect(existsSync(record.worktree)).toBe(true);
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
    if (result.status === "blocked") expect(result.failures[0]).toMatchObject({ message: expect.stringContaining("冲突"), nextStep: "" });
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
    await write(record.worktree, "bundles/weather/draft.txt", "only staged");
    await runGit(record.worktree, ["add", "bundles/weather/draft.txt"]);
    await write(record.worktree, "bundles/weather/draft.txt", "not committed yet\n");

    const result = await discardEdit(dataRoot, record, "用户不要了");
    expect((await runGit(repo, ["show", `${result.archiveRef}^2:bundles/weather/draft.txt`])).stdout).toBe("only staged");
    expect(result.archiveRef).toMatch(/^refs\/archive\/weather-\d{8}T\d{6}\.\d{3}Z$/);
    expect((await runGit(repo, ["show", `${result.archiveRef}:bundles/weather/draft.txt`])).stdout).toBe("not committed yet\n");
    expect((await runGit(repo, ["show", `${result.archiveRef}:bundles/weather/committed.txt`])).stdout).toBe("committed\n");
    expect(existsSync(record.worktree)).toBe(false);
    expect((await runGit(repo, ["branch", "--list", record.branch])).stdout.trim()).toBe("");
    expect(await readEdit(dataRoot, record.name)).toBeUndefined();

    const { archived } = await history(dataRoot);
    expect(archived).toEqual([expect.objectContaining({ ref: result.archiveRef, name: "weather", commit: result.commit, title: "已放弃 weather: 用户不要了" })]);
  });

  it("archives unresolved markers and a staged draft without editing the real index", async () => {
    const { dataRoot, record, repo } = await setup();
    await write(record.worktree, "same.txt", "ours\n");
    await commitWorktree(record, "分支");
    await write(repo, "same.txt", "theirs\n");
    await runGit(repo, ["add", "same.txt"]);
    await runGit(repo, ["commit", "-m", "另一分支"]);
    await runGit(record.worktree, ["merge", "main"], { okCodes: [1] });
    await write(record.worktree, "extra.txt", "only staged");
    await runGit(record.worktree, ["add", "extra.txt"]);
    await write(record.worktree, "extra.txt", "worktree");
    const { archiveRef } = await discardEdit(dataRoot, record, "放弃");
    expect((await runGit(repo, ["show", archiveRef + ":same.txt"])).stdout).toContain("<<<<<<<");
    expect((await runGit(repo, ["show", archiveRef + "^2:extra.txt"])).stdout).toBe("only staged");
    expect((await runGit(repo, ["show", archiveRef + ":extra.txt"])).stdout).toBe("worktree");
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
