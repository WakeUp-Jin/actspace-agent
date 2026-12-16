import { realpathOfNearestExisting } from "./workspace-access.js";
import type { HostParams, HostResult } from "@actspace/shared/host-protocol";
type TurnExecutionContextInput = Pick<HostParams<"sessions.create">,"workspaceId"|"branch"> & { sourceWorkspaceRoot: string; runLocation: NonNullable<HostParams<"sessions.create">["runLocation"]> };
type WorkspaceGitContext = HostResult<"workspaces.getGitContext">;
import { randomInt } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { homePath } from "@actspace/shared";
import type { HostWorktreePort, SessionWorktreeContext, WorkspacePreparationPayload } from "@actspace/shared";
import type { AppDataRoots } from "./app-paths.js";
import { GIT_ROOT_TOO_LONG, gitRootTooLong, isGitRunSuccess, runGitCommand, type GitRunResult, type GitRunner } from "./git/run-git.js";

const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_OUTPUT_CHARS = 1024 * 1024;
const WORKTREE_ID_ATTEMPTS = 20;

export type PrepareExecutionContextResult =
  | {
      ok: true;
      workspaceId?: string;
      workspaceRoot: string;
      branch?: string;
      worktree?: SessionWorktreeContext;
      preparationEvent?: WorkspacePreparationPayload;
      rollback?: PreparedExecutionRollback;
    }
  | {
      ok: false;
      code:
        | "invalid_workspace"
        | "not_repository"
        | "no_head"
        | "branch_not_found"
        | "branch_conflict"
        | "path_conflict"
        | "git_not_found"
        | "command_failed"
        | "verification_failed";
      message: string;
    };

export type PreparedExecutionRollback =
  | { kind: "branch_switch"; repositoryRoot: string; branch: string }
  | { kind: "worktree"; worktree: SessionWorktreeContext };

export async function getWorkspaceGitContext(
  workspaceRoot: string,
  runner: GitRunner = runGitCommand,
): Promise<WorkspaceGitContext> {
  return inspectWorkspaceGit(workspaceRoot, runner, false);
}

async function inspectWorkspaceGit(workspaceRoot: string, runner: GitRunner, allowLocalFolder: boolean): Promise<WorkspaceGitContext> {
  const resolvedRoot = resolve(workspaceRoot);
  if (!(await isDirectory(resolvedRoot))) {
    return contextFailure("failed", resolvedRoot, "Workspace folder was not found.");
  }

  // 按错误文字区分「不是仓库」，git 的提示会随系统语言翻译（中文系统是「致命错误：不是 Git 仓库」），所以这一次固定为英文。
  const repository = await runGit(runner, ["rev-parse", "--show-toplevel"], resolvedRoot, { LC_ALL: "C" });
  if (isGitMissing(repository)) {
    return contextFailure("git_not_found", resolvedRoot, "Git is not available on this machine.");
  }
  if (!isGitRunSuccess(repository)) {
    if (gitRootTooLong(resolvedRoot, repository.stderr)) {
      // A plain local session does not need Git. Branch and worktree requests must surface the failure.
      return allowLocalFolder ? contextFailure("not_repository", resolvedRoot) : contextFailure("failed", resolvedRoot, GIT_ROOT_TOO_LONG);
    }
    const error = sanitizeGitError(repository);
    return /not a git repository/i.test(error)
      ? contextFailure("not_repository", resolvedRoot)
      : contextFailure("failed", resolvedRoot, error);
  }

  const repositoryRoot = resolve(repository.stdout.trim());
  const branch = await runGit(runner, ["symbolic-ref", "--quiet", "--short", "HEAD"], repositoryRoot);
  const currentBranch = isGitRunSuccess(branch) ? branch.stdout.trim() : undefined;
  const head = await runGit(runner, ["rev-parse", "--verify", "HEAD"], repositoryRoot);
  if (!isGitRunSuccess(head)) {
    return {
      status: "no_head",
      workspaceRoot: resolvedRoot,
      repositoryRoot,
      currentBranch,
      branches: currentBranch ? [{ name: currentBranch, current: true }] : [],
      error: "Git repository has no commits yet.",
    };
  }

  const headCommit = head.stdout.trim();
  const refs = await runGit(
    runner,
    ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    repositoryRoot,
  );
  if (!isGitRunSuccess(refs)) {
    return contextFailure("failed", resolvedRoot, sanitizeGitError(refs), repositoryRoot);
  }
  const worktrees = await runGit(runner, ["worktree", "list", "--porcelain"], repositoryRoot);
  if (!isGitRunSuccess(worktrees)) {
    return contextFailure("failed", resolvedRoot, sanitizeGitError(worktrees), repositoryRoot);
  }

  const checkedOutBranches = parseWorktreeBranches(worktrees.stdout);
  return {
    status: "ready",
    workspaceRoot: resolvedRoot,
    repositoryRoot,
    currentBranch,
    ...(!currentBranch ? { detachedCommit: headCommit.slice(0, 8) } : {}),
    headCommit,
    branches: refs.stdout
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right))
      .map((name) => ({
        name,
        current: name === currentBranch,
        ...(checkedOutBranches.get(name) ? { checkedOutPath: checkedOutBranches.get(name) } : {}),
      })),
  };
}

export async function prepareExecutionContext(
  input: TurnExecutionContextInput,
  roots: AppDataRoots,
  options: {
    runner?: GitRunner;
    now?: () => Date;
    createId?: () => string;
  } = {},
): Promise<PrepareExecutionContextResult> {
  const runner = options.runner ?? runGitCommand;
  const now = options.now ?? (() => new Date());
  const sourceWorkspaceRoot = resolve(input.sourceWorkspaceRoot);
  if (!(await isDirectory(sourceWorkspaceRoot))) {
    return failed("invalid_workspace", "Workspace folder was not found.");
  }

  if (input.runLocation === "this_mac") {
    const allowLocalFolder = !input.branch?.trim();
    const gitContext = await inspectWorkspaceGit(sourceWorkspaceRoot, runner, allowLocalFolder);
    if (allowLocalFolder && (gitContext.status === "not_repository" || gitContext.status === "git_not_found")) {
      return {
        ok: true,
        workspaceId: input.workspaceId,
        workspaceRoot: sourceWorkspaceRoot,
      };
    }
    if (gitContext.status === "no_head") {
      const targetBranch = input.branch?.trim();
      if (targetBranch && targetBranch !== gitContext.currentBranch) {
        return failed("branch_not_found", `Branch '${targetBranch}' was not found.`);
      }
      return {
        ok: true,
        workspaceId: input.workspaceId,
        workspaceRoot: sourceWorkspaceRoot,
        branch: gitContext.currentBranch,
      };
    }
    const gitFailure = gitContextToPreparationFailure(gitContext);
    if (gitFailure) return gitFailure;

    const targetBranch = input.branch?.trim();
    if (targetBranch && targetBranch !== gitContext.currentBranch) {
      if (!gitContext.branches.some((branch) => branch.name === targetBranch)) {
        return failed("branch_not_found", `Branch '${targetBranch}' was not found.`);
      }
      const switched = await runGit(runner, ["switch", targetBranch], gitContext.repositoryRoot!);
      if (!isGitRunSuccess(switched)) {
        return failed(
          isGitMissing(switched) ? "git_not_found" : "command_failed",
          isGitMissing(switched)
            ? "Git is not available on this machine."
            : `Could not switch branches. ${sanitizeGitError(switched)}`,
        );
      }
    }

    return {
      ok: true,
      workspaceId: input.workspaceId,
      workspaceRoot: sourceWorkspaceRoot,
      branch: targetBranch ?? gitContext.currentBranch,
      ...(targetBranch && targetBranch !== gitContext.currentBranch && gitContext.currentBranch
        ? {
            rollback: {
              kind: "branch_switch" as const,
              repositoryRoot: gitContext.repositoryRoot!,
              branch: gitContext.currentBranch,
            },
          }
        : {}),
    };
  }

  const startedAt = Date.now();
  const gitContext = await getWorkspaceGitContext(sourceWorkspaceRoot, runner);
  const gitFailure = gitContextToPreparationFailure(gitContext);
  if (gitFailure) return gitFailure;

  const baseBranch = input.branch?.trim() || gitContext.currentBranch;
  if (!baseBranch || !gitContext.branches.some((branch) => branch.name === baseBranch)) {
    return failed("branch_not_found", "Select an existing local branch for the worktree base.");
  }

  const baseCommitResult = await runGit(runner, ["rev-parse", `${baseBranch}^{commit}`], gitContext.repositoryRoot!);
  if (!isGitRunSuccess(baseCommitResult)) {
    return failed(
      isGitMissing(baseCommitResult) ? "git_not_found" : "branch_not_found",
      isGitMissing(baseCommitResult)
        ? "Git is not available on this machine."
        : `Branch '${baseBranch}' no longer exists.`,
    );
  }
  const baseCommit = baseCommitResult.stdout.trim();
  const repositoryName = basename(gitContext.repositoryRoot!);
  const generated = await createAvailableWorktreeTarget(
    gitContext.repositoryRoot!,
    roots.dataRoot,
    repositoryName,
    runner,
    options.createId,
  );
  if (!generated.ok) return generated;

  await mkdir(generated.parentRoot, { recursive: true });
  const created = await runGit(
    runner,
    ["worktree", "add", "-b", generated.branch, generated.workspaceRoot, baseCommit],
    gitContext.repositoryRoot!,
  );
  if (!isGitRunSuccess(created)) {
    await removeGeneratedWorktree(
      gitContext.repositoryRoot!,
      generated.parentRoot,
      generated.workspaceRoot,
      generated.branch,
      runner,
    );
    return failed(
      isGitMissing(created) ? "git_not_found" : "command_failed",
      isGitMissing(created) ? "Git is not available on this machine." : sanitizeGitError(created),
    );
  }

  const [createdBranch, createdCommit, createdCommonDir, sourceCommonDir] = await Promise.all([
    runGit(runner, ["symbolic-ref", "--quiet", "--short", "HEAD"], generated.workspaceRoot),
    runGit(runner, ["rev-parse", "HEAD"], generated.workspaceRoot),
    runGit(runner, ["rev-parse", "--path-format=absolute", "--git-common-dir"], generated.workspaceRoot),
    runGit(runner, ["rev-parse", "--path-format=absolute", "--git-common-dir"], gitContext.repositoryRoot!),
  ]);
  if (
    !isGitRunSuccess(createdBranch) ||
    !isGitRunSuccess(createdCommit) ||
    !isGitRunSuccess(createdCommonDir) ||
    !isGitRunSuccess(sourceCommonDir) ||
    createdBranch.stdout.trim() !== generated.branch ||
    createdCommit.stdout.trim() !== baseCommit ||
    resolve(createdCommonDir.stdout.trim()) !== resolve(sourceCommonDir.stdout.trim())
  ) {
    await removeGeneratedWorktree(
      gitContext.repositoryRoot!,
      generated.parentRoot,
      generated.workspaceRoot,
      generated.branch,
      runner,
    );
    return failed("verification_failed", "Worktree was created but could not be verified.");
  }

  const createdAt = now().toISOString();
  const worktree: SessionWorktreeContext = {
    kind: "worktree",
    sourceWorkspaceRoot,
    workspaceRoot: generated.workspaceRoot,
    baseBranch,
    branch: generated.branch,
    baseCommit,
    createdAt,
  };
  const durationMs = Math.max(0, Date.now() - startedAt);
  return {
    ok: true,
    workspaceId: input.workspaceId,
    workspaceRoot: generated.workspaceRoot,
    branch: generated.branch,
    worktree,
    rollback: { kind: "worktree", worktree },
    preparationEvent: {
      kind: "worktree",
      status: "completed",
      sourceWorkspaceRoot,
      workspaceRoot: generated.workspaceRoot,
      baseBranch,
      branch: generated.branch,
      baseCommit,
      durationMs,
      environmentSetup: "none",
    },
  };
}

/**
 * The Host worktree capability Space uses for its second and later Workers (V1-03 §4.2). It is the desktop's own
 * "Worktree" run location, so the directory (`<dataRoot>/worktrees/<id>/<repo>`) and branch (`actspace/<id>`) follow the
 * same convention and show up in the session like any other worktree session.
 */
export function createHostWorktreePort(roots: AppDataRoots, runner: GitRunner = runGitCommand): HostWorktreePort {
  return {
    async create({ sourceWorkspaceRoot }) {
      const prepared = await prepareExecutionContext({ runLocation: "worktree", sourceWorkspaceRoot }, roots, { runner });
      if (prepared.ok) {
        return prepared.worktree
          ? { status: "created", workspaceRoot: prepared.workspaceRoot, worktree: prepared.worktree }
          : { status: "failed", message: "The Worktree run location returned no worktree." };
      }
      return prepared.code === "not_repository"
        ? { status: "not_repository" }
        : { status: "failed", message: prepared.message };
    },
    remove: (worktree) => rollbackPreparedWorktree(worktree, runner),
  };
}

export async function rollbackPreparedWorktree(
  worktree: SessionWorktreeContext,
  runner: GitRunner = runGitCommand,
): Promise<void> {
  await removeGeneratedWorktree(
    worktree.sourceWorkspaceRoot,
    resolve(worktree.workspaceRoot, ".."),
    worktree.workspaceRoot,
    worktree.branch,
    runner,
  );
}

export async function rollbackPreparedExecution(
  rollback: PreparedExecutionRollback | undefined,
  runner: GitRunner = runGitCommand,
): Promise<void> {
  if (!rollback) return;
  if (rollback.kind === "worktree") {
    await rollbackPreparedWorktree(rollback.worktree, runner);
    return;
  }
  await runGit(runner, ["switch", rollback.branch], rollback.repositoryRoot);
}

async function createAvailableWorktreeTarget(
  repositoryRoot: string,
  dataRoot: string,
  repositoryName: string,
  runner: GitRunner,
  createId: (() => string) | undefined,
): Promise<
  | { ok: true; branch: string; parentRoot: string; workspaceRoot: string }
  | Extract<PrepareExecutionContextResult, { ok: false }>
> {
  for (let attempt = 0; attempt < WORKTREE_ID_ATTEMPTS; attempt += 1) {
    const id = createId?.() ?? String(randomInt(0, 100_000_000)).padStart(8, "0");
    if (!/^\d{8}$/.test(id)) continue;
    const branch = `actspace/${id}`;
    const parentRoot = resolve(homePath(dataRoot, "worktrees", id));
    if (await realpathOfNearestExisting(parentRoot) !== resolve(homePath(await realpathOfNearestExisting(dataRoot), "worktrees", id)))
      return failed("invalid_workspace", "Invalid worktree root");
    const workspaceRoot = join(parentRoot, repositoryName);
    if (await pathExists(parentRoot)) continue;
    const ref = await runGit(runner, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], repositoryRoot);
    if (isGitMissing(ref)) return failed("git_not_found", "Git is not available on this machine.");
    if (!isGitRunSuccess(ref)) return { ok: true, branch, parentRoot, workspaceRoot };
  }
  return failed("branch_conflict", "Could not allocate a unique worktree branch.");
}

function parseWorktreeBranches(output: string): Map<string, string> {
  const result = new Map<string, string>();
  let currentPath: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length).trim();
    } else if (line.startsWith("branch refs/heads/") && currentPath) {
      result.set(line.slice("branch refs/heads/".length).trim(), currentPath);
    } else if (!line.trim()) {
      currentPath = undefined;
    }
  }
  return result;
}

function contextFailure(
  status: WorkspaceGitContext["status"],
  workspaceRoot: string,
  error?: string,
  repositoryRoot?: string,
): WorkspaceGitContext {
  return { status, workspaceRoot, ...(repositoryRoot ? { repositoryRoot } : {}), branches: [], ...(error ? { error } : {}) };
}

function gitContextToPreparationFailure(
  context: WorkspaceGitContext,
): Extract<PrepareExecutionContextResult, { ok: false }> | null {
  switch (context.status) {
    case "ready":
      return null;
    case "not_repository":
      return failed("not_repository", "Current workspace is not a Git repository.");
    case "no_head":
      return failed("no_head", "Git repository has no commits yet.");
    case "git_not_found":
      return failed("git_not_found", "Git is not available on this machine.");
    case "failed":
      return failed("command_failed", context.error ?? "Git repository could not be inspected.");
  }
}

function failed(
  code: Extract<PrepareExecutionContextResult, { ok: false }>["code"],
  message: string,
): Extract<PrepareExecutionContextResult, { ok: false }> {
  return { ok: false, code, message };
}

async function runGit(runner: GitRunner, args: string[], cwd: string, env?: Record<string, string>): Promise<GitRunResult> {
  return runner(args, { cwd, timeoutMs: GIT_TIMEOUT_MS, maxOutputChars: GIT_MAX_OUTPUT_CHARS, ...(env ? { env } : {}) });
}

function isGitMissing(result: GitRunResult): boolean {
  return result.startError?.code === "ENOENT";
}

function sanitizeGitError(result: GitRunResult): string {
  if (result.timedOut) return "Git command timed out.";
  const message = result.stderr.trim() || result.stdout.trim();
  if (!message) return "Git command failed.";
  return message.replace(/\s+/g, " ").slice(0, 400);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function cleanupGeneratedWorktree(workspaceRoot: string): Promise<void> {
  await rm(workspaceRoot, { recursive: true, force: true }).catch(() => undefined);
}

async function removeGeneratedWorktree(
  repositoryRoot: string,
  parentRoot: string,
  workspaceRoot: string,
  branch: string,
  runner: GitRunner,
): Promise<void> {
  await runGit(runner, ["worktree", "remove", "--force", workspaceRoot], repositoryRoot).catch(() => undefined);
  await runGit(runner, ["branch", "-D", branch], repositoryRoot).catch(() => undefined);
  await cleanupGeneratedWorktree(parentRoot);
}
