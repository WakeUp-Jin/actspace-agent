import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AppDataRoots } from "../app-paths.js";
import { runGitCommand, type GitRunner } from "../git/run-git.js";
import {
  commitAndPushWorkspaceChanges,
  commitWorkspaceChanges,
  createWorkspaceBranch,
  getWorkspaceEnvironment,
  pushWorkspaceBranch,
  switchWorkspaceBranch,
} from "../workspace-environment-service.js";

const execFileAsync = promisify(execFile);
const created: string[] = [];
let gitAvailable = true;

beforeAll(async () => {
  try {
    await execFileAsync("git", ["--version"]);
  } catch {
    gitAvailable = false;
  }
});

afterEach(async () => {
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function makeRoots(prefix = "actspace-environment-"): Promise<AppDataRoots> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), prefix));
  created.push(workspaceRoot);
  return {
    dataRoot: workspaceRoot,
    desktopRoot: join(workspaceRoot, "desktop"),
    sessionRoot: join(workspaceRoot, "sessions"),
    logRoot: join(workspaceRoot, "logs"),
    tmpRoot: join(workspaceRoot, "tmp"),
    defaultWorkspaceRoot: workspaceRoot,
    workspaceRoot,
  };
}

async function git(cwd: string, args: string[]) {
  if (!gitAvailable) return { stdout: "" };
  return execFileAsync("git", args, { cwd });
}

async function initRepo(roots: AppDataRoots) {
  await git(roots.workspaceRoot, ["init", "-b", "main"]);
  await git(roots.workspaceRoot, ["config", "user.email", "test@example.com"]);
  await git(roots.workspaceRoot, ["config", "user.name", "Actspace Test"]);
}

async function commitAll(roots: AppDataRoots, message = "initial") {
  await git(roots.workspaceRoot, ["add", "-A"]);
  await git(roots.workspaceRoot, ["commit", "-m", message]);
}

describe("workspace environment service", () => {
  it("reports This Mac for a regular repository", async () => {
    const roots = await makeRoots();
    await initRepo(roots);

    const snapshot = await getWorkspaceEnvironment({}, roots);

    if (!gitAvailable) {
      expect(snapshot.git.available).toBe(false);
      return;
    }
    expect(snapshot.locationKind).toBe("this_mac");
    expect(snapshot.git).toMatchObject({ repository: true, branch: "main", detached: false, hasHead: false });
    expect(snapshot.git.branches).toEqual([{ name: "main", current: true }]);
  });

  it("counts new files before the first commit and skips ignored files", async () => {
    if (!gitAvailable) return;
    const roots = await makeRoots();
    await initRepo(roots);
    const changes = async () => (await getWorkspaceEnvironment({}, roots)).git.changes;
    expect(await changes()).toEqual({ hasChanges: false, additions: 0, deletions: 0 });
    await writeFile(join(roots.workspaceRoot, ".gitignore"), "*.log\n");
    await git(roots.workspaceRoot, ["add", ".gitignore"]);
    await writeFile(join(roots.workspaceRoot, "debug.log"), "hidden\n");
    await writeFile(join(roots.workspaceRoot, "new.txt"), "one\ntwo");
    expect(await changes()).toEqual({ hasChanges: true, additions: 3, deletions: 0 });
    await commitAll(roots);
    expect(await changes()).toEqual({ hasChanges: false, additions: 0, deletions: 0 });
    await writeFile(join(roots.workspaceRoot, "binary"), Buffer.from([0, 1]));
    expect(await changes()).toEqual({ hasChanges: true, additions: 0, deletions: 0 });
  });

  it("scopes net staged, unstaged and new lines to the selected folder", async () => {
    if (!gitAvailable) return;
    const roots = await makeRoots();
    await initRepo(roots);
    const workspaceRoot = join(roots.workspaceRoot, "nested");
    await mkdir(workspaceRoot);
    const path = join(workspaceRoot, "tracked");
    await writeFile(path, "old\n");
    await commitAll(roots);
    await writeFile(path, "staged\n");
    await git(workspaceRoot, ["add", "tracked"]);
    await writeFile(path, "staged\nunstaged\n");
    await writeFile(join(workspaceRoot, "new"), "new");
    await writeFile(join(roots.workspaceRoot, "outside"), "outside");
    const snapshot = await getWorkspaceEnvironment({ workspaceRoot }, roots);
    expect(snapshot.git.changes).toEqual({ hasChanges: true, additions: 3, deletions: 1 });
    const failed = await getWorkspaceEnvironment({ workspaceRoot }, roots, async (args, options) => {
      const result = await runGitCommand(args, options);
      return args[0] === "diff" ? { ...result, truncated: true } : result;
    });
    expect(failed.git.repository).toBe(true);
    expect(failed.git.changes).toBeUndefined();
  });

  it("recognizes a staged edit even if the working copy matches HEAD", async () => {
    if (!gitAvailable) return;
    const roots = await makeRoots();
    await initRepo(roots);
    const path = join(roots.workspaceRoot, "file");
    await writeFile(path, "original");
    await commitAll(roots);
    await writeFile(path, "staged");
    await git(roots.workspaceRoot, ["add", "file"]);
    await writeFile(path, "original");
    expect((await getWorkspaceEnvironment({}, roots)).git.changes)
      .toEqual({ hasChanges: true, additions: 0, deletions: 0 });
  });

  it.skipIf(process.platform === "win32")("skips untracked symlinks and still counts regular files", async () => {
    if (!gitAvailable) return;
    const roots = await makeRoots();
    await initRepo(roots);
    const target = join((await makeRoots()).workspaceRoot, "outside");
    await writeFile(target, "not counted\n");
    await symlink(target, join(roots.workspaceRoot, "link"));
    await writeFile(join(roots.workspaceRoot, "regular"), "one\ntwo");
    expect((await getWorkspaceEnvironment({}, roots)).git.changes)
      .toEqual({ hasChanges: true, partial: true, additions: 2, deletions: 0 });
  });

  it("counts renames once and marks oversized untracked files as partial", async () => {
    if (!gitAvailable) return;
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "before"), "same\n");
    await commitAll(roots);
    await git(roots.workspaceRoot, ["mv", "before", "after"]);
    await writeFile(join(roots.workspaceRoot, "large"), Buffer.alloc(2 * 1024 * 1024 + 1));
    await writeFile(join(roots.workspaceRoot, "small"), "one\n");
    expect((await getWorkspaceEnvironment({}, roots)).git.changes)
      .toEqual({ hasChanges: true, partial: true, additions: 1, deletions: 0 });
  });

  it("reports linked Git worktrees", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "README.md"), "main\n", "utf8");
    await commitAll(roots);
    const linkedRoot = await mkdtemp(join(tmpdir(), "actspace-linked-parent-"));
    created.push(linkedRoot);
    const linkedWorkspace = join(linkedRoot, "feature");
    await git(roots.workspaceRoot, ["worktree", "add", "-b", "feature/test", linkedWorkspace]);

    const snapshot = await getWorkspaceEnvironment({ workspaceRoot: linkedWorkspace }, roots);

    if (!gitAvailable) return;
    expect(snapshot.locationKind).toBe("worktree");
    expect(snapshot.git.branch).toBe("feature/test");
  });

  it("creates a valid branch and rejects an invalid branch", async () => {
    const roots = await makeRoots();
    await initRepo(roots);

    const invalid = await createWorkspaceBranch({ branchName: "bad name" }, roots);
    const createdBranch = await createWorkspaceBranch({ branchName: "actspace/environment" }, roots);

    if (!gitAvailable) return;
    expect(invalid).toMatchObject({ ok: false, error: "invalid_branch" });
    expect(createdBranch).toMatchObject({ ok: true, branch: "actspace/environment" });
    expect((await git(roots.workspaceRoot, ["branch", "--show-current"])).stdout.trim()).toBe("actspace/environment");
  });

  it("lists local branches and switches to a selected branch", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "README.md"), "initial\n", "utf8");
    await commitAll(roots);
    await git(roots.workspaceRoot, ["branch", "feature/selector"]);

    const before = await getWorkspaceEnvironment({}, roots);
    const switched = await switchWorkspaceBranch({ branchName: "feature/selector" }, roots);

    if (!gitAvailable) return;
    expect(before.git.branches).toEqual([
      { name: "main", current: true },
      { name: "feature/selector", current: false },
    ]);
    expect(switched).toMatchObject({ ok: true, action: "switch_branch", branch: "feature/selector" });
    expect((await git(roots.workspaceRoot, ["branch", "--show-current"])).stdout.trim()).toBe("feature/selector");
  });

  it("keeps the current branch when uncommitted changes block switching", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "README.md"), "main\n", "utf8");
    await commitAll(roots);
    await git(roots.workspaceRoot, ["switch", "-c", "feature/conflict"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "feature\n", "utf8");
    await commitAll(roots, "feature change");
    await git(roots.workspaceRoot, ["switch", "main"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "dirty main\n", "utf8");

    const result = await switchWorkspaceBranch({ branchName: "feature/conflict" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: false, action: "switch_branch", error: "command_failed", branch: "main" });
    expect((await git(roots.workspaceRoot, ["branch", "--show-current"])).stdout.trim()).toBe("main");
    expect(await readFile(join(roots.workspaceRoot, "README.md"), "utf8")).toBe("dirty main\n");
  });

  it("marks and rejects a branch checked out by another worktree", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "README.md"), "main\n", "utf8");
    await commitAll(roots);
    const linkedRoot = await mkdtemp(join(tmpdir(), "actspace-occupied-parent-"));
    created.push(linkedRoot);
    const linkedWorkspace = join(linkedRoot, "occupied");
    await git(roots.workspaceRoot, ["worktree", "add", "-b", "feature/occupied", linkedWorkspace]);

    const snapshot = await getWorkspaceEnvironment({}, roots);
    const result = await switchWorkspaceBranch({ branchName: "feature/occupied" }, roots);

    if (!gitAvailable) return;
    const occupied = snapshot.git.branches.find((branch) => branch.name === "feature/occupied");
    expect(occupied).toMatchObject({ name: "feature/occupied", current: false });
    expect(await realpath(occupied!.checkedOutPath!)).toBe(await realpath(linkedWorkspace));
    expect(result).toMatchObject({ ok: false, error: "branch_checked_out", branch: "feature/occupied" });
    expect((await git(roots.workspaceRoot, ["branch", "--show-current"])).stdout.trim()).toBe("main");
  });

  it("commits tracked, untracked, and deleted workspace changes", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "tracked.txt"), "before\n", "utf8");
    await writeFile(join(roots.workspaceRoot, "deleted.txt"), "remove\n", "utf8");
    await commitAll(roots);
    await writeFile(join(roots.workspaceRoot, "tracked.txt"), "after\n", "utf8");
    await writeFile(join(roots.workspaceRoot, "new.txt"), "new\n", "utf8");
    await rm(join(roots.workspaceRoot, "deleted.txt"));

    const result = await commitWorkspaceChanges({ message: "commit everything" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: true, commitCreated: true, branch: "main" });
    expect((await git(roots.workspaceRoot, ["status", "--porcelain"])).stdout).toBe("");
    expect((await git(roots.workspaceRoot, ["show", "--pretty=", "--name-status", "HEAD"])).stdout).toContain("A\tnew.txt");
    expect(await readFile(join(roots.workspaceRoot, "tracked.txt"), "utf8")).toBe("after\n");
  });

  it("uses a deterministic local message when the commit message is blank", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "draft.txt"), "draft\n", "utf8");

    const result = await commitWorkspaceChanges({}, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: true, commitCreated: true });
    expect((await git(roots.workspaceRoot, ["log", "-1", "--pretty=%s"])).stdout.trim()).toBe("Update workspace changes");
  });

  it("commits only staged files when unstaged changes are excluded", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "staged.txt"), "before\n", "utf8");
    await writeFile(join(roots.workspaceRoot, "unstaged.txt"), "before\n", "utf8");
    await commitAll(roots);
    await writeFile(join(roots.workspaceRoot, "staged.txt"), "after\n", "utf8");
    await writeFile(join(roots.workspaceRoot, "unstaged.txt"), "after\n", "utf8");
    await git(roots.workspaceRoot, ["add", "staged.txt"]);

    const result = await commitWorkspaceChanges({ message: "staged only", includeUnstagedChanges: false }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: true, commitCreated: true });
    expect((await git(roots.workspaceRoot, ["show", "--pretty=", "--name-only", "HEAD"])).stdout.trim()).toBe("staged.txt");
    expect((await git(roots.workspaceRoot, ["status", "--porcelain"])).stdout).toContain(" M unstaged.txt");
  });

  it("creates a branch inline before committing from detached HEAD", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await writeFile(join(roots.workspaceRoot, "README.md"), "initial\n", "utf8");
    await commitAll(roots);
    await git(roots.workspaceRoot, ["checkout", "--detach", "HEAD"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "updated\n", "utf8");

    const result = await commitWorkspaceChanges({ branchName: "actspace/detached-work" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: true, branch: "actspace/detached-work", branchCreated: true, commitCreated: true });
    expect((await git(roots.workspaceRoot, ["branch", "--show-current"])).stdout.trim()).toBe("actspace/detached-work");
  });

  it("returns nothing_to_commit for a clean workspace", async () => {
    const roots = await makeRoots();
    await initRepo(roots);

    const result = await commitWorkspaceChanges({ message: "empty" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: false, error: "nothing_to_commit" });
  });

  it("pushes to the only remote and sets upstream", async () => {
    const roots = await makeRoots();
    const remoteRoot = await mkdtemp(join(tmpdir(), "actspace-bare-"));
    created.push(remoteRoot);
    await initRepo(roots);
    await git(remoteRoot, ["init", "--bare"]);
    await git(roots.workspaceRoot, ["remote", "add", "origin", remoteRoot]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "push\n", "utf8");
    await commitAll(roots);

    const result = await pushWorkspaceBranch({}, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: true, pushed: true, remote: "origin", upstreamSet: true });
    expect((await git(roots.workspaceRoot, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim()).toBe("origin/main");
  });

  it("creates, commits, and pushes a new branch as one requested action", async () => {
    const roots = await makeRoots();
    const remoteRoot = await mkdtemp(join(tmpdir(), "actspace-new-branch-bare-"));
    created.push(remoteRoot);
    await initRepo(roots);
    await git(remoteRoot, ["init", "--bare"]);
    await git(roots.workspaceRoot, ["remote", "add", "origin", remoteRoot]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "initial\n", "utf8");
    await commitAll(roots);
    await git(roots.workspaceRoot, ["checkout", "--detach", "HEAD"]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "new branch\n", "utf8");

    const result = await commitAndPushWorkspaceChanges({ branchName: "actspace/pushed-work" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({
      ok: true,
      branch: "actspace/pushed-work",
      branchCreated: true,
      commitCreated: true,
      pushed: true,
      remote: "origin",
    });
    expect((await git(remoteRoot, ["show-ref", "--verify", "refs/heads/actspace/pushed-work"])).stdout).toContain("refs/heads/actspace/pushed-work");
  });

  it("requires an explicit remote when more than one is configured", async () => {
    const roots = await makeRoots();
    const remoteOne = await mkdtemp(join(tmpdir(), "actspace-bare-one-"));
    const remoteTwo = await mkdtemp(join(tmpdir(), "actspace-bare-two-"));
    created.push(remoteOne, remoteTwo);
    await initRepo(roots);
    await git(remoteOne, ["init", "--bare"]);
    await git(remoteTwo, ["init", "--bare"]);
    await git(roots.workspaceRoot, ["remote", "add", "origin", remoteOne]);
    await git(roots.workspaceRoot, ["remote", "add", "backup", remoteTwo]);
    await writeFile(join(roots.workspaceRoot, "README.md"), "push\n", "utf8");
    await commitAll(roots);

    const required = await pushWorkspaceBranch({}, roots);
    const pushed = await pushWorkspaceBranch({ remote: "backup" }, roots);

    if (!gitAvailable) return;
    expect(required).toMatchObject({ ok: false, error: "remote_required", remotes: ["backup", "origin"] });
    expect(pushed).toMatchObject({ ok: true, remote: "backup" });
  });

  it("does not create a commit before a multi-remote choice is supplied", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await git(roots.workspaceRoot, ["remote", "add", "origin", "/tmp/origin.git"]);
    await git(roots.workspaceRoot, ["remote", "add", "backup", "/tmp/backup.git"]);
    await writeFile(join(roots.workspaceRoot, "draft.txt"), "draft\n", "utf8");

    const result = await commitAndPushWorkspaceChanges({ message: "should wait" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: false, error: "remote_required" });
    expect(result.commitCreated).toBeUndefined();
    expect((await git(roots.workspaceRoot, ["rev-parse", "--verify", "HEAD"]).then(() => true).catch(() => false))).toBe(false);
  });

  it("reports a created commit when the following push fails", async () => {
    const roots = await makeRoots();
    await initRepo(roots);
    await git(roots.workspaceRoot, ["remote", "add", "origin", join(roots.workspaceRoot, "missing-remote.git")]);
    await writeFile(join(roots.workspaceRoot, "draft.txt"), "draft\n", "utf8");

    const result = await commitAndPushWorkspaceChanges({ message: "commit before push" }, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: false, phase: "push", commitCreated: true, branch: "main" });
    expect(result.commitHash).toMatch(/^[0-9a-f]+$/);
    expect((await git(roots.workspaceRoot, ["log", "-1", "--pretty=%s"])).stdout.trim()).toBe("commit before push");
  });

  it("fails push explicitly when no remote is configured", async () => {
    const roots = await makeRoots();
    await initRepo(roots);

    const result = await pushWorkspaceBranch({}, roots);

    if (!gitAvailable) return;
    expect(result).toMatchObject({ ok: false, error: "no_remote", branch: "main" });
  });

  // 15 T13：run-git 把 startError 改成 { code, message } 后，git 缺失（ENOENT）和非仓库的判断不变。
  it("treats a git start error with code ENOENT as Git being unavailable", async () => {
    const roots = await makeRoots();
    const missing: GitRunner = async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: "ENOENT", message: "spawn git ENOENT" } });

    const snapshot = await getWorkspaceEnvironment({}, roots, missing);
    expect(snapshot.git).toMatchObject({ available: false, repository: false });
    const created = await createWorkspaceBranch({ branchName: "feature" }, roots, missing);
    expect(created).toMatchObject({ ok: false, error: "git_not_found", message: "Git is not available on this machine." });
  });

  it("keeps Git available but not a repository for other start errors", async () => {
    const roots = await makeRoots();
    const denied: GitRunner = async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: "EACCES", message: "spawn git EACCES" } });

    const snapshot = await getWorkspaceEnvironment({}, roots, denied);
    expect(snapshot.git).toMatchObject({ available: true, repository: false });
    const created = await createWorkspaceBranch({ branchName: "feature" }, roots, denied);
    expect(created).toMatchObject({ ok: false, error: "not_repository" });
  });

  /** 一个假的 git：工作区是仓库、分支名合法，`git switch` 失败并输出给定的错误文本。 */
  function failingSwitch(stderr: string): GitRunner {
    const result = (exitCode: number, stdout = "", text = "") => ({ stdout, stderr: text, exitCode, timedOut: false, truncated: false });
    return async (args) => {
      if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") return result(0, "true\n");
      if (args[0] === "check-ref-format") return result(0);
      return args[0] === "switch" ? result(128, "", stderr) : result(1);
    };
  }

  it("hides the workspace path and remote credentials in a failed command's message", async () => {
    const roots = await makeRoots();
    const stderr = `fatal: unable to access 'https://me:s3cret@git.example.com/acme/repo.git/' (from ${roots.workspaceRoot}): 403, mirror GIT+SSH://git@mirror/acme, contact ops@example.com\n`;

    const created = await createWorkspaceBranch({ branchName: "feature" }, roots, failingSwitch(stderr));

    expect(created).toMatchObject({
      ok: false,
      error: "command_failed",
      message: "fatal: unable to access 'https://<redacted>@git.example.com/acme/repo.git/' (from <workspace>): 403, mirror GIT+SSH://<redacted>@mirror/acme, contact ops@example.com",
    });

    // 前面不是协议名的 `://`、`://` 后面紧跟 `/` 的，原样留着。
    const untouched = "error: file:///srv/git/a@b.git, ://nobody@nowhere, 1://nobody@nowhere, https://git.example.com/acme@v2";
    expect(await createWorkspaceBranch({ branchName: "feature" }, roots, failingSwitch(untouched))).toMatchObject({ ok: false, message: untouched });
  });

  it("stays linear on a long failure message without whitespace", async () => {
    // 协议名写在正则最前面时，前两种输出是平方级的：实测 20 万字符约 30 秒。
    const roots = await makeRoots();
    const long = "a".repeat(100_000);
    for (const stderr of [long + long, `${long}://${long}`, `${"1".repeat(200_000)}://user@host`, "a://".repeat(50_000)]) {
      const startedAt = performance.now();
      const created = await createWorkspaceBranch({ branchName: "feature" }, roots, failingSwitch(stderr));
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(created.ok).toBe(false);
      expect(created.message === stderr.slice(0, 1_200)).toBe(true);
    }
  });
});
