import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isGitCommandError, runGit } from "./git.js";
import { verifyMain } from "./main-head.js";
import { harnessPaths } from "./repo.js";

export type Trial = { main: string; tree: string; submitted: string };
export class TrialError extends Error {
  override readonly name = "TrialError" as const;
  constructor(message: string, readonly conflicts: string[] = []) { super(message); }
}

export function isTrialError(value: unknown): value is TrialError {
  return typeof value === "object" && value !== null && "name" in value && value.name === "TrialError"
    && "message" in value && typeof value.message === "string"
    && "conflicts" in value && Array.isArray(value.conflicts) && value.conflicts.every(file => typeof file === "string");
}

/** Merge immutable inputs without reading or modifying the engineer's checkout. */
export async function trialMerge(dataRoot: string, submitted: string): Promise<Trial> {
  const main = await verifyMain(dataRoot);
  const { repo } = harnessPaths(dataRoot);
  const version = (await runGit(repo, ["--version"])).stdout.trim();
  const [, major, minor] = /git version (\d+)\.(\d+)/.exec(version) ?? [];
  if (!major || Number(major) < 2 || (Number(major) === 2 && Number(minor) < 38)) throw new TrialError("试合需要 Git 2.38 或更高版本，当前为 " + version);
  try {
    const tree = (await runGit(repo, ["merge-tree", "--write-tree", "--name-only", "-z", main, submitted])).stdout.split("\0")[0]!;
    return { main, tree, submitted };
  } catch (error) {
    if (!isGitCommandError(error)) throw error;
    const files = error.stdout.split("\0\0")[0]!.split("\0").slice(1).filter(Boolean);
    throw new TrialError(files.length ? "和 main 冲突：" + files.join("、") : "试合失败：" + error.stderr.trim(), files);
  }
}

/** A private index exports exactly the merged tree, including files excluded by git archive. */
export async function withTrialCheckout<T>(dataRoot: string, trial: Trial, work: (commit: string, directory: string) => Promise<T>): Promise<T> {
  const { repo } = harnessPaths(dataRoot);
  const commit = (await runGit(repo, ["commit-tree", trial.tree, "-p", trial.main, "-p", trial.submitted, "-m", "试合"])).stdout.trim();
  const root = await mkdtemp(join(tmpdir(), "actspace-trial-"));
  const directory = join(root, "tree");
  const env = { GIT_INDEX_FILE: join(root, "index") };
  try {
    await runGit(repo, ["read-tree", trial.tree], { env });
    await runGit(repo, ["checkout-index", "--all", "--prefix=" + directory + "/"], { env });
    return await work(commit, directory);
  } finally { await rm(root, { recursive: true, force: true }); }
}
