import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homePath } from "@actspace/shared";
import { runGit } from "./git.js";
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

/**
 * Creates `repo/` and `worktrees/` on first use: `git init -b main`, writes `AGENTS.md` and an empty
 * `harness.yml`, and makes the first commit. An existing repository is left untouched. A repository
 * left half-made (e.g. the app quit during the first commit) is completed instead of failing.
 */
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
  if (existing) return { repo: paths.repo, created: false, head: existing };
  if (!existsSync(join(paths.repo, ".git"))) await runGit(paths.repo, ["init", "-b", MAIN_BRANCH]);
  await writeIfMissing(join(paths.repo, "AGENTS.md"), REPO_AGENTS_MD);
  await writeIfMissing(join(paths.repo, "harness.yml"), INITIAL_PROFILE);
  await runGit(paths.repo, ["add", "--", "AGENTS.md", "harness.yml"]);
  await runGit(paths.repo, ["commit", "-m", "初始化自写插件仓库"]);
  const head = await headOf(paths.repo);
  if (!head) throw new Error(`初始化 ${paths.repo} 后读不到 main 的提交。`);
  return { repo: paths.repo, created: true, head };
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

async function writeIfMissing(file: string, content: string): Promise<void> {
  await writeFile(file, content, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}
