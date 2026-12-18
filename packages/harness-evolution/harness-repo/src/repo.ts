import { constants, existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { homePath } from "@actspace/shared";
import { REPO_DOCS, RULES_PATH } from "./templates/docs.js";
import { CHECK_SCRIPT, CHECK_SCRIPT_PATH } from "./templates/check-script.js";
import { configureHarnessGit, runGit } from "./git.js";
import { REPO_AGENTS_MD } from "./templates/agents-md.js";
import { processState } from "./process-state.js";

/** Locations of the self-written plugin repository, all fixed under `<dataRoot>/harness/`. */
export type HarnessPaths = { home: string; repo: string; worktrees: string };

export function harnessPaths(dataRoot: string): HarnessPaths {
  return { home: homePath(dataRoot, "harness"), repo: homePath(dataRoot, "harnessRepo"), worktrees: homePath(dataRoot, "harnessWorktrees") };
}

export const INITIAL_PROFILE = "bundles: []\noverrides: []\n";
export const MAIN_BRANCH = "main";

/** Per data root, the `ensureRepo` in flight; shared by every copy of this package. */
const pending = processState("ensure-repo", () => new Map<string, Promise<EnsureRepoResult>>());
export type EnsureRepoResult = { repo: string; created: boolean; head: string };

/** Initialize main, or install the repository rules once on older repositories. */
export function ensureRepo(dataRoot: string): Promise<EnsureRepoResult> {
  const running = pending.get(dataRoot);
  if (running) return running;
  const work = ensure(dataRoot).finally(() => pending.delete(dataRoot));
  pending.set(dataRoot, work);
  return work;
}

async function ensure(dataRoot: string): Promise<EnsureRepoResult> {
  const paths = harnessPaths(dataRoot);
  await mkdir(paths.worktrees, { recursive: true });
  await mkdir(paths.repo, { recursive: true });
  const existing = await headOf(paths.repo);
  const repo = paths.repo;
  const state = homePath(dataRoot, "harnessState");
  const marker = join(state, "main-head");
  if (existing) {
    if ((await runGit(repo, ["ls-tree", "--name-only", existing, "--", RULES_PATH])).stdout) {
      // Repositories created before the Windows update may still inherit Git for Windows defaults.
      if (process.platform === "win32" &&
          !(await runGit(repo, ["config", "--local", "--get", "core.autocrlf"], { okCodes: [1] })).stdout) {
        await runGit(repo, ["config", "--local", "core.autocrlf", "false"]);
      }
      return { repo, created: false, head: existing };
    }
    const recorded = await readFile(marker, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (recorded !== undefined && recorded.trim() !== existing) throw new Error(`main 已改变：记录为 ${recorded.trim()}，当前为 ${existing}。`);
    if ((await runGit(repo, ["branch", "--show-current"])).stdout.trim() !== MAIN_BRANCH ||
        (await runGit(repo, ["status", "--porcelain", "--", "AGENTS.md", "docs", "scripts"])).stdout) {
      throw new Error("更新仓库规矩需要检出 main，且 AGENTS.md、docs 和 scripts 没有未提交的改动。");
    }
  } else if (!existsSync(join(repo, ".git"))) await runGit(repo, ["init", "-b", MAIN_BRANCH]);

  await configureHarnessGit(repo);
  const files: Record<string, string> = { "AGENTS.md": REPO_AGENTS_MD, ...REPO_DOCS, [CHECK_SCRIPT_PATH]: CHECK_SCRIPT };
  if (!existing) files["harness.yml"] = INITIAL_PROFILE;
  const pathsToCommit: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const file = join(repo, name);
    // Do not follow a pre-existing link in a repository supplied by an older version.
    let parent = repo;
    for (const component of name.split("/").slice(0, -1)) {
      parent = join(parent, component);
      const stat = await lstat(parent).catch(() => undefined);
      if (stat && !stat.isDirectory()) throw new Error(`不是仓库目录：${parent}`);
    }
    await mkdir(dirname(file), { recursive: true });
    if (!await writeNewFile(file, content, name === CHECK_SCRIPT_PATH ? 0o755 : undefined)) {
      // 已有的文件：先打开（不跟随链接）再检查，写的就是检查过的那一份。
      const handle = await open(file, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
        throw error.code === "ELOOP" || error.code === "EISDIR" ? new Error(`不是仓库文件：${file}`) : error;
      });
      try {
        if (!(await handle.stat()).isFile()) throw new Error(`不是仓库文件：${file}`);
        if (name === "AGENTS.md") {
          await handle.truncate(0);
          await handle.write(content, 0);
        } else if (existing) continue;
      } finally { await handle.close(); }
    }
    pathsToCommit.push(name);
  }
  // On Windows commit --only reads the worktree again and drops the executable bit.
  // Stage just our files in a temporary index, preserving unrelated staged changes.
  const dir = await mkdtemp(join(tmpdir(), "actspace-repo-init-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    if (existing) await runGit(repo, ["read-tree", existing], { env });
    await runGit(repo, ["add", "--", ...pathsToCommit], { env });
    if (pathsToCommit.includes(CHECK_SCRIPT_PATH)) {
      await runGit(repo, ["update-index", "--chmod=+x", "--", CHECK_SCRIPT_PATH], { env });
    }
    await runGit(repo, ["commit", "-m", existing ? "更新仓库规矩" : "初始化自写插件仓库"], { env });
    await runGit(repo, ["reset", "--quiet", "HEAD", "--", ...pathsToCommit]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const head = await headOf(repo);
  if (!head) throw new Error(`初始化 ${repo} 后读不到 main 的提交。`);
  await mkdir(state, { recursive: true });
  await writeFile(marker, `${head}\n`);
  return { repo, created: !existing, head };
}

/** Commit id of `main`, or undefined when the repository or its first commit does not exist yet. */
export async function headOf(repo: string, ref = MAIN_BRANCH): Promise<string | undefined> {
  if (!existsSync(join(repo, ".git"))) return undefined;
  try {
    return (await runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}^{commit}`])).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** 文件不存在时新建并返回 true；已存在（包括链接）时不动它，返回 false。 */
async function writeNewFile(file: string, content: string, mode: number | undefined): Promise<boolean> {
  try {
    await writeFile(file, content, { flag: "wx", mode });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}
