import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDataRoots } from "../app-paths.js";
import type { GitRunner } from "../git/run-git.js";
import {
  createHostWorktreePort,
  getWorkspaceGitContext,
  prepareExecutionContext,
  rollbackPreparedExecution,
} from "../workspace-git-context-service.js";

const execFileAsync = promisify(execFile);
const createdRoots: string[] = [];
let gitAvailable = true;

beforeAll(async () => {
  try {
    await execFileAsync("git", ["--version"]);
  } catch {
    gitAvailable = false;
  }
});

afterEach(async () => {
  await Promise.all(createdRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createRoots(): Promise<AppDataRoots> {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-worktree-"));
  createdRoots.push(dataRoot);
  const workspaceRoot = join(dataRoot, "source-repo");
  await mkdir(workspaceRoot, { recursive: true });
  return {
    dataRoot,
    desktopRoot: join(dataRoot, "desktop"),
    sessionRoot: join(dataRoot, "sessions"),
    logRoot: join(dataRoot, "logs"),
    tmpRoot: join(dataRoot, "tmp"),
    defaultWorkspaceRoot: workspaceRoot,
    workspaceRoot,
  };
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd });
  return result.stdout.trim();
}

async function initRepository(roots: AppDataRoots): Promise<string> {
  await git(roots.workspaceRoot, ["init", "-b", "main"]);
  await git(roots.workspaceRoot, ["config", "user.email", "test@example.com"]);
  await git(roots.workspaceRoot, ["config", "user.name", "Actspace Test"]);
  // Keep this worktree-isolation fixture byte-identical with Git for Windows autocrlf enabled globally.
  await git(roots.workspaceRoot, ["config", "core.autocrlf", "false"]);
  await writeFile(join(roots.workspaceRoot, "README.md"), "initial\n", "utf8");
  await git(roots.workspaceRoot, ["add", "README.md"]);
  await git(roots.workspaceRoot, ["commit", "-m", "initial"]);
  return git(roots.workspaceRoot, ["rev-parse", "HEAD"]);
}

describe("workspace Git context service", () => {
  it("hides Git controls for a non-repository workspace", async () => {
    const roots = await createRoots();
    const result = await getWorkspaceGitContext(roots.workspaceRoot);

    if (!gitAvailable) {
      expect(result.status).toBe("git_not_found");
      return;
    }
    expect(result).toMatchObject({ status: "not_repository", branches: [] });
    const input = { runLocation: "this_mac" as const, sourceWorkspaceRoot: roots.workspaceRoot };
    expect(await prepareExecutionContext(input, roots)).toMatchObject({ ok: true });
    expect(await prepareExecutionContext({ ...input, branch: "main" }, roots)).toMatchObject({ ok: false, code: "not_repository" });
  });

  // 15 验收反馈：git 的提示随系统语言翻译，中文系统下原来判断不出「不是仓库」。
  it("detects a non-repository workspace under a Chinese locale", async (context) => {
    if (!gitAvailable) context.skip();
    vi.stubEnv("LANG", "zh_CN.UTF-8");
    vi.stubEnv("LANGUAGE", "zh_CN");
    vi.stubEnv("LC_ALL", "");
    vi.stubEnv("LC_MESSAGES", "");
    try {
      const roots = await createRoots();
      expect(await getWorkspaceGitContext(roots.workspaceRoot)).toMatchObject({ status: "not_repository", branches: [] });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks git for English messages only on the call it classifies by text", async () => {
    const roots = await createRoots();
    const seen: { args: string[]; env?: Record<string, string> }[] = [];
    const runner: GitRunner = async (args, options) => {
      seen.push({ args, env: options.env });
      return { stdout: "", stderr: "fatal: not a git repository\n", exitCode: 128, timedOut: false, truncated: false };
    };
    await getWorkspaceGitContext(roots.workspaceRoot, runner);
    expect(seen).toEqual([{ args: ["rev-parse", "--show-toplevel"], env: { LC_ALL: "C" } }]);
  });

  // 15 T13：run-git 的 startError 改为 { code, message } 后，git 缺失和非仓库的判断不变。
  it("classifies an ENOENT start error as git_not_found and an English non-repository error as not_repository", async () => {
    const roots = await createRoots();
    const missing: GitRunner = async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: "ENOENT", message: "spawn git ENOENT" } });
    expect(await getWorkspaceGitContext(roots.workspaceRoot, missing)).toMatchObject({ status: "git_not_found" });
    const outside: GitRunner = async () => ({ stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git\n", exitCode: 128, timedOut: false, truncated: false });
    expect(await getWorkspaceGitContext(roots.workspaceRoot, outside)).toMatchObject({ status: "not_repository", branches: [] });
  });

  it("allows a local session without Git but requires Git for an explicit branch or worktree", async () => {
    const roots = await createRoots();
    const runner: GitRunner = async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: "ENOENT", message: "spawn git ENOENT" } });
    const input = { runLocation: "this_mac" as const, workspaceId: "local", sourceWorkspaceRoot: roots.workspaceRoot };
    expect(await prepareExecutionContext(input, roots, { runner })).toEqual({
      ok: true, workspaceId: input.workspaceId, workspaceRoot: roots.workspaceRoot,
    });
    for (const request of [{ ...input, branch: "feature" }, { ...input, runLocation: "worktree" as const }]) {
      expect(await prepareExecutionContext(request, roots, { runner })).toMatchObject({ ok: false, code: "git_not_found" });
    }
  });

  it("keeps other Git errors visible while preparing a local session", async () => {
    const roots = await createRoots();
    const runner: GitRunner = async () => ({ stdout: "", stderr: "permission denied", exitCode: 128, timedOut: false, truncated: false });
    const result = await prepareExecutionContext({ runLocation: "this_mac", sourceWorkspaceRoot: roots.workspaceRoot }, roots, { runner });
    expect(result).toMatchObject({ ok: false, code: "command_failed" });
    const denied: GitRunner = async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: "EACCES", message: "spawn git EACCES" } });
    expect(await getWorkspaceGitContext(roots.workspaceRoot, denied)).toMatchObject({ status: "failed" });
    expect(await prepareExecutionContext({ runLocation: "this_mac", sourceWorkspaceRoot: roots.workspaceRoot }, roots, { runner: denied }))
      .toMatchObject({ ok: false, code: "command_failed" });
  });

  it.runIf(process.platform === "win32")("keeps long Windows folders usable locally when Git cannot enter them", async () => {
    const roots = await createRoots();
    const sourceWorkspaceRoot = join(roots.workspaceRoot, ...Array(22).fill("中文 Windows 工作区"));
    await mkdir(sourceWorkspaceRoot, { recursive: true });
    const input = { runLocation: "this_mac" as const, sourceWorkspaceRoot };
    // Exercise real process creation as well as the specific Git for Windows error.
    expect(await prepareExecutionContext(input, roots)).toMatchObject({ ok: true, workspaceRoot: sourceWorkspaceRoot });
    const runner: GitRunner = async () => ({ stdout: "", stderr: "fatal: cannot change to '…': Filename too long", exitCode: 128, timedOut: false, truncated: false });
    expect(await getWorkspaceGitContext(sourceWorkspaceRoot, runner)).toMatchObject({ status: "failed", error: expect.stringContaining("路径") });
    expect(await prepareExecutionContext(input, roots, { runner })).toMatchObject({ ok: true });
    expect(await prepareExecutionContext({ ...input, branch: "main" }, roots, { runner })).toMatchObject({ ok: false, code: "command_failed" });
    expect(await prepareExecutionContext({ ...input, runLocation: "worktree" }, roots, { runner })).toMatchObject({ ok: false, code: "command_failed" });
  }, 30_000);

  it("lists local branches and marks the current checkout", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    await initRepository(roots);
    await git(roots.workspaceRoot, ["branch", "feature/ui"]);

    const result = await getWorkspaceGitContext(roots.workspaceRoot);

    expect(result.status).toBe("ready");
    expect(result.currentBranch).toBe("main");
    expect(result.branches.map(({ name, current }) => ({ name, current }))).toEqual([
      { name: "feature/ui", current: false },
      { name: "main", current: true },
    ]);
    expect(result.branches[1].checkedOutPath).toMatch(/source-repo$/);
  });

  it("reports the symbolic branch for an unborn repository", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    await git(roots.workspaceRoot, ["init", "-b", "main"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "staged\n", "utf8");
    await git(roots.workspaceRoot, ["add", "README.md"]);

    const result = await getWorkspaceGitContext(roots.workspaceRoot);

    expect(result).toMatchObject({
      status: "no_head",
      currentBranch: "main",
      branches: [{ name: "main", current: true }],
    });
    expect(result.repositoryRoot).toMatch(/source-repo$/);
  });

  it("runs an unborn repository in place on This Mac", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    await git(roots.workspaceRoot, ["init", "-b", "main"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "staged\n", "utf8");
    await git(roots.workspaceRoot, ["add", "README.md"]);

    const result = await prepareExecutionContext({
      runLocation: "this_mac",
      sourceWorkspaceRoot: roots.workspaceRoot,
      branch: "main",
    }, roots);

    expect(result).toEqual({
      ok: true,
      workspaceId: undefined,
      workspaceRoot: roots.workspaceRoot,
      branch: "main",
    });
  });

  it("switches an existing branch for This Mac", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    await initRepository(roots);
    await git(roots.workspaceRoot, ["branch", "feature/ui"]);

    const result = await prepareExecutionContext({
      runLocation: "this_mac",
      sourceWorkspaceRoot: roots.workspaceRoot,
      branch: "feature/ui",
    }, roots);

    expect(result).toMatchObject({ ok: true, workspaceRoot: roots.workspaceRoot, branch: "feature/ui" });
    expect(await git(roots.workspaceRoot, ["branch", "--show-current"])).toBe("feature/ui");
    if (result.ok) await rollbackPreparedExecution(result.rollback);
    expect(await git(roots.workspaceRoot, ["branch", "--show-current"])).toBe("main");
  });

  it("creates and verifies an isolated worktree without copying local files", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    const baseCommit = await initRepository(roots);
    await writeFile(join(roots.workspaceRoot, ".env.local"), "SECRET=not-copied\n", "utf8");

    const result = await prepareExecutionContext({
      runLocation: "worktree",
      sourceWorkspaceRoot: roots.workspaceRoot,
      branch: "main",
    }, roots, {
      createId: () => "12345678",
      now: () => new Date("2026-07-29T06:00:00.000Z"),
    });

    expect(result).toMatchObject({
      ok: true,
      branch: "actspace/12345678",
      workspaceRoot: join(roots.dataRoot, "worktrees", "12345678", "source-repo"),
      worktree: {
        baseBranch: "main",
        baseCommit,
        createdAt: "2026-07-29T06:00:00.000Z",
      },
      preparationEvent: {
        status: "completed",
        environmentSetup: "none",
      },
    });
    if (!result.ok) return;
    expect(await git(result.workspaceRoot, ["branch", "--show-current"])).toBe("actspace/12345678");
    expect(await git(result.workspaceRoot, ["rev-parse", "HEAD"])).toBe(baseCommit);
    await expect(readFile(join(result.workspaceRoot, ".env.local"), "utf8")).rejects.toThrow();
    expect((await stat(result.workspaceRoot)).isDirectory()).toBe(true);
    await rollbackPreparedExecution(result.rollback);
    await expect(stat(result.workspaceRoot)).rejects.toThrow();
    await expect(git(roots.workspaceRoot, ["show-ref", "--verify", "refs/heads/actspace/12345678"])).rejects.toThrow();
  });

  it("rejects an unborn repository before creating a worktree", async () => {
    if (!gitAvailable) return;
    const roots = await createRoots();
    await git(roots.workspaceRoot, ["init", "-b", "main"]);

    const result = await prepareExecutionContext({
      runLocation: "worktree",
      sourceWorkspaceRoot: roots.workspaceRoot,
      branch: "main",
    }, roots, { createId: () => "87654321" });

    expect(result).toEqual({ ok: false, code: "no_head", message: "Git repository has no commits yet." });
  });
});

describe("Host worktree port for Space Workers", () => {
  it("gives each caller its own worktree of a git repository, then removes one that was never used", async (context) => {
    if (!gitAvailable) context.skip();
    const roots = await createRoots();
    const head = await initRepository(roots);
    const port = createHostWorktreePort(roots);

    const first = await port.create({ sourceWorkspaceRoot: roots.workspaceRoot });
    const second = await port.create({ sourceWorkspaceRoot: roots.workspaceRoot });
    if (first.status !== "created" || second.status !== "created") throw new Error("worktree not created");
    expect(first.workspaceRoot).not.toBe(second.workspaceRoot);
    expect(first.workspaceRoot).not.toBe(roots.workspaceRoot);
    expect(first.worktree).toMatchObject({ kind: "worktree", sourceWorkspaceRoot: roots.workspaceRoot, baseBranch: "main", baseCommit: head });
    expect(first.worktree.branch).toMatch(/^actspace\//);
    expect(first.worktree.branch).not.toBe(second.worktree.branch);
    // Each is a real checkout on its own branch, so one Worker's edit never lands in another's directory.
    await writeFile(join(first.workspaceRoot, "README.md"), "edited by first\n", "utf8");
    expect(await readFile(join(second.workspaceRoot, "README.md"), "utf8")).toBe("initial\n");
    expect(await readFile(join(roots.workspaceRoot, "README.md"), "utf8")).toBe("initial\n");

    await port.remove(second.worktree);
    await expect(stat(second.workspaceRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(first.workspaceRoot)).resolves.toBeTruthy();
  });

  it("reports a non-repository directory as not a repository, without creating anything", async (context) => {
    if (!gitAvailable) context.skip();
    const roots = await createRoots();
    expect(await createHostWorktreePort(roots).create({ sourceWorkspaceRoot: roots.workspaceRoot })).toEqual({ status: "not_repository" });
  });

  it("reports a repository without commits as a failure the caller can fall back from", async (context) => {
    if (!gitAvailable) context.skip();
    const roots = await createRoots();
    await git(roots.workspaceRoot, ["init", "-b", "main"]);
    expect(await createHostWorktreePort(roots).create({ sourceWorkspaceRoot: roots.workspaceRoot })).toMatchObject({ status: "failed" });
  });
});
