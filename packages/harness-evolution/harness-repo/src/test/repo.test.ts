import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "../git.js";
import { ensureRepo, harnessPaths, INITIAL_PROFILE } from "../repo.js";
import { REPO_AGENTS_MD } from "../templates/agents-md.js";

const expectedFiles = ["AGENTS.md", "docs/PLANS_GUIDE.md", "docs/REPO_COLLAB_GUIDE.md", "docs/design-docs/index.md", "docs/exec-plans/templates/execution-plan.md", "harness.yml", "scripts/check.sh"];

async function checkGit(repo: string) {
  for (const [key, value] of Object.entries({
    "core.autocrlf": "false",
    "user.name": "ActSpace", "user.email": "harness@actspace.local", "core.hooksPath": "/dev/null", "commit.gpgsign": "false", "tag.gpgsign": "false",
  })) expect((await runGit(repo, ["config", "--local", "--get", key])).stdout.trim()).toBe(value);
}

const dirs: string[] = [];
async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "actspace-harness-home-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("ensureRepo", () => {
  it("creates the repository with one commit holding AGENTS.md and harness.yml", async () => {
    const dir = await home();
    const result = await ensureRepo(dir);
    const { repo } = harnessPaths(dir);
    expect(result).toMatchObject({ repo, created: true });
    const files = (await runGit(repo, ["ls-tree", "--name-only", "-r", "HEAD"])).stdout.trim().split("\n");
    expect(files).toEqual(expectedFiles);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
    expect((await runGit(repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
    expect((await runGit(repo, ["symbolic-ref", "--short", "HEAD"])).stdout.trim()).toBe("main");
    expect(await readFile(join(repo, "harness.yml"), "utf8")).toBe(INITIAL_PROFILE);
    expect(await readFile(join(repo, "AGENTS.md"), "utf8")).toBe(REPO_AGENTS_MD);
    expect(REPO_AGENTS_MD).toContain("actspace-docs");
    expect(REPO_AGENTS_MD).toContain("docs/REPO_COLLAB_GUIDE.md");
    expect(REPO_AGENTS_MD).not.toContain("git worktree");
    const rules = await readFile(join(repo, "docs/REPO_COLLAB_GUIDE.md"), "utf8");
    for (const term of ["git worktree add", "git commit", "git merge main", "scripts/check.sh", "plugin_edit_submit", "plugin_edit_discard"]) expect(rules).toContain(term);
    expect(rules).toContain("先提交，再在 worktree");
    expect((await runGit(repo, ["ls-tree", "HEAD", "scripts/check.sh"])).stdout).toMatch(/^100755 /);
    await checkGit(repo);
  });

  it("reports a missing check launcher with exit code 2", async () => {
    const { repo } = await ensureRepo(await home());
    const result = spawnSync("sh", ["scripts/check.sh"], { cwd: repo, encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("ACTSPACE_PLUGIN_CHECK");
  });

  it("uses the repository identity and disables hooks for plain git commits in a linked worktree", async () => {
    const dir = await home();
    const { repo } = await ensureRepo(dir);
    const worktree = join(harnessPaths(dir).worktrees, "plain");
    await writeFile(join(dir, ".gitconfig"), "[core]\n\tautocrlf = true\n");
    const env = { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" };
    execFileSync("git", ["worktree", "add", "--quiet", "-b", "edit/plain", worktree, "main"], { cwd: repo, env });
    expect(await readFile(join(worktree, "AGENTS.md"), "utf8")).toBe(REPO_AGENTS_MD);
    expect((await runGit(worktree, ["status", "--porcelain"])).stdout).toBe("");
    await writeFile(join(repo, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const git = (...args: string[]) => execFileSync("git", args, {
      cwd: worktree, encoding: "utf8", env,
    });
    git("commit", "--allow-empty", "-m", "plain");
    expect(git("log", "-1", "--format=%an <%ae>|%cn <%ce>").trim()).toBe("ActSpace <harness@actspace.local>|ActSpace <harness@actspace.local>");
  });

  it("upgrades main once, preserving existing plans and unrelated staged work", async () => {
    const dir = await home();
    const { repo, home: harnessHome } = harnessPaths(dir);
    await mkdir(join(repo, "docs"), { recursive: true });
    await runGit(repo, ["init", "-b", "main"]);
    await writeFile(join(repo, "AGENTS.md"), "旧指引");
    await writeFile(join(repo, "docs/PLANS_GUIDE.md"), "自定计划");
    await runGit(repo, ["add", "."]);
    await runGit(repo, ["commit", "-m", "legacy"]);
    await writeFile(join(repo, "other"), "pending");
    await runGit(repo, ["add", "other"]);
    const upgraded = await ensureRepo(dir);
    expect(upgraded.created).toBe(false);
    expect((await runGit(repo, ["log", "--format=%s"])).stdout.trim().split("\n")).toEqual(["更新仓库规矩", "legacy"]);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("A  other\n");
    expect(await readFile(join(repo, "AGENTS.md"), "utf8")).toBe(REPO_AGENTS_MD);
    expect(await readFile(join(repo, "docs/PLANS_GUIDE.md"), "utf8")).toBe("自定计划");
    expect((await readFile(join(harnessHome, "state/main-head"), "utf8")).trim()).toBe(upgraded.head);
    await checkGit(repo);
    expect((await runGit(repo, ["ls-tree", "HEAD", "scripts/check.sh"])).stdout).toMatch(/^100755 /);
    expect(await ensureRepo(dir)).toEqual(upgraded);
    expect((await runGit(repo, ["rev-list", "--count", "HEAD", "--", "scripts/check.sh"])).stdout.trim()).toBe("1");
  });

  it.runIf(process.platform === "win32")("pins line endings for existing Windows repositories without changing main", async () => {
    const dir = await home();
    const first = await ensureRepo(dir);
    await runGit(first.repo, ["config", "--local", "--unset", "core.autocrlf"]);
    expect(await ensureRepo(dir)).toEqual({ ...first, created: false });
    await checkGit(first.repo);
    expect((await runGit(first.repo, ["status", "--porcelain"])).stdout).toBe("");
  });

  it("leaves an existing repository untouched", async () => {
    const dir = await home();
    const first = await ensureRepo(dir);
    const second = await ensureRepo(dir);
    expect(second).toEqual({ ...first, created: false });
  });

  it("returns the same result for concurrent first calls", async () => {
    const dir = await home();
    const [a, b] = await Promise.all([ensureRepo(dir), ensureRepo(dir)]);
    expect(a.head).toBe(b.head);
    expect((await runGit(harnessPaths(dir).repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
  });

  it("completes a repository left without its first commit", async () => {
    const dir = await home();
    const { repo } = harnessPaths(dir);
    await ensureRepo(dir).then(() => rm(join(repo, ".git"), { recursive: true }));
    await runGit(dir, ["init", "-b", "main", repo]);
    const result = await ensureRepo(dir);
    expect(result.created).toBe(true);
    expect((await runGit(repo, ["ls-tree", "--name-only", "-r", "HEAD"])).stdout.trim().split("\n")).toEqual(expectedFiles);
  });
});
