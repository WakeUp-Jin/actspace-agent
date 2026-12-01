import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EditFailure, EditRecord, SubmitResult } from "./contracts.js";
import { isGitCommandError, runGit } from "./git.js";
import { MAIN_BRANCH } from "./repo.js";

type Edit = Pick<EditRecord, "name" | "worktree" | "branch">;

export type CommitResult =
  /** The branch holds changes against `main`; `created` says whether this call made a new commit. */
  | { status: "committed"; commit: string; created: boolean }
  /** Nothing to submit: the branch is the same as `main` and the worktree is clean. */
  | { status: "empty"; nextStep: string }
  /** Conflict markers are still in the files (after a sync or a revert). */
  | { status: "unresolved"; failures: EditFailure[] };

/**
 * Commits the worktree to the edit branch (`git add -A`). A merge or revert left in progress is
 * finished by this commit. Refuses while conflict markers remain in any staged file.
 */
export async function commitWorktree(edit: Edit, summary: string): Promise<CommitResult> {
  const dir = edit.worktree;
  await runGit(dir, ["add", "-A"]);
  const markers = await conflictMarkers(dir);
  if (markers.length > 0) return { status: "unresolved", failures: markers };
  const staged = await hasStagedChanges(dir);
  const merging = existsSync(await gitPath(dir, "MERGE_HEAD"));
  let created = false;
  if (staged || merging) {
    await runGit(dir, ["commit", "--no-verify", "-m", summary.trim() || `修改 ${edit.name}`]);
    created = true;
  }
  if (!(await treesDiffer(dir))) return { status: "empty", nextStep: `没有可提交的内容：${dir} 里的文件和已批准的版本相同。先在这个目录里写好插件再提交。` };
  return { status: "committed", commit: (await runGit(dir, ["rev-parse", "HEAD"])).stdout.trim(), created };
}

export type SyncResult =
  | { status: "up-to-date"; base: string }
  | { status: "merged"; base: string }
  | { status: "conflict"; conflicts: string[]; result: SubmitResult };

/**
 * Brings `main` into the edit branch when `main` has moved since the branch started. On a conflict
 * the merge is left in progress with markers in the files; the next `commitWorktree` finishes it.
 */
export async function syncWithMain(edit: Edit): Promise<SyncResult> {
  const dir = edit.worktree;
  const main = (await runGit(dir, ["rev-parse", MAIN_BRANCH])).stdout.trim();
  if (await isAncestor(dir, MAIN_BRANCH, "HEAD")) return { status: "up-to-date", base: main };
  try {
    await runGit(dir, ["merge", "--no-edit", "--no-ff", "-m", `同步 main 到 ${edit.name}`, MAIN_BRANCH]);
    return { status: "merged", base: main };
  } catch (error) {
    if (!isGitCommandError(error)) throw error;
    const conflicts = await conflictedFiles(dir);
    if (conflicts.length === 0) throw error;
    return {
      status: "conflict",
      conflicts,
      result: {
        application: "conflict",
        conflicts,
        failures: [{
          stage: "sync",
          message: `把 main 的新改动合进来时，这些文件有冲突：${conflicts.join("、")}。`,
          judgement: "开始修改之后，另一个修改已经合并到 main，并且改了同样的位置。",
          nextStep: "打开这些文件，删掉 <<<<<<<、=======、>>>>>>> 冲突标记，留下两边都需要的内容，再调用 plugin_edit_submit。",
        }],
        nextStep: `在 ${dir} 里解决 ${conflicts.join("、")} 的冲突，再调用 plugin_edit_submit。`,
      },
    };
  }
}

export async function conflictedFiles(dir: string): Promise<string[]> {
  return (await runGit(dir, ["diff", "--name-only", "--diff-filter=U"])).stdout.split("\n").filter(Boolean);
}

/** Staged lines that start a conflict block; one failure per file with the first line. */
async function conflictMarkers(dir: string): Promise<EditFailure[]> {
  const { stdout } = await runGit(dir, ["grep", "--cached", "-n", "-I", "-E", "^(<<<<<<<|>>>>>>>)( |$)"], { okCodes: [1] });
  const firstLine = new Map<string, number>();
  for (const row of stdout.split("\n").filter(Boolean)) {
    const match = /^(.*?):(\d+):/.exec(row);
    if (match && !firstLine.has(match[1]!)) firstLine.set(match[1]!, Number(match[2]));
  }
  return [...firstLine].map(([file, line]) => ({
    stage: "sync" as const,
    file,
    line,
    message: `${file} 第 ${line} 行还有冲突标记。`,
    nextStep: "删掉 <<<<<<<、=======、>>>>>>> 冲突标记，留下想要的内容，再调用 plugin_edit_submit。",
  }));
}

async function hasStagedChanges(dir: string): Promise<boolean> {
  return (await runGit(dir, ["diff", "--cached", "--name-only"])).stdout.trim() !== "";
}

async function treesDiffer(dir: string): Promise<boolean> {
  return (await runGit(dir, ["diff", "--name-only", MAIN_BRANCH, "HEAD"])).stdout.trim() !== "";
}

async function isAncestor(dir: string, ancestor: string, ref: string): Promise<boolean> {
  try {
    await runGit(dir, ["merge-base", "--is-ancestor", ancestor, ref]);
    return true;
  } catch (error) {
    if (isGitCommandError(error) && error.exitCode === 1) return false;
    throw error;
  }
}

async function gitPath(dir: string, name: string): Promise<string> {
  const path = (await runGit(dir, ["rev-parse", "--git-path", name])).stdout.trim();
  return path.startsWith("/") ? path : join(dir, path);
}
