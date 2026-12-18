import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { toNamespacedPath } from "node:path";
// Git for Windows understands /dev/null. Node's Windows device path is not a valid Git config file.
const devNull = "/dev/null";

/** Commit identity for every commit the Host makes in the Harness repository. */
export const HARNESS_GIT_IDENTITY = Object.freeze({ name: "ActSpace", email: "harness@actspace.local" });

/** `git` is not on this machine. Approved bundles keep working: startup loads built artifacts and needs no git. */
export class GitUnavailableError extends Error {
  override readonly name = "GitUnavailableError" as const;
  readonly code = "GIT_UNAVAILABLE" as const;
  constructor(cause?: unknown) {
    super("本机没有 git，不能开始修改；已批准的插件包不受影响。", { cause });
  }
}

/** A git command exited with a non-zero code. `stderr` is kept verbatim for the Agent. */
export class GitCommandError extends Error {
  override readonly name = "GitCommandError" as const;
  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(`git ${args.join(" ")} 失败（退出码 ${exitCode ?? "无"}）：${stderr.trim() || stdout.trim() || "没有输出"}`);
  }
}

export function isGitUnavailableError(value: unknown): value is GitUnavailableError {
  return typeof value === "object" && value !== null && (value as { name?: unknown }).name === "GitUnavailableError";
}

export function isGitCommandError(value: unknown): value is GitCommandError {
  return typeof value === "object" && value !== null && (value as { name?: unknown }).name === "GitCommandError";
}

export type GitResult = { stdout: string; stderr: string };
export type RunGitOptions = {
  signal?: AbortSignal;
  /** Text written to stdin. */
  input?: string;
  /** Exit codes treated as success besides 0 (e.g. `git diff --no-index` exits 1 when files differ). */
  okCodes?: readonly number[];
  /** Extra environment; tests use it to change `PATH`. */
  env?: Readonly<Record<string, string | undefined>>;
};

/** Variables that would point git at another repository, index or config; never inherited. */
const INHERITED_GIT_VARIABLES = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|COMMON_DIR|CEILING_DIRECTORIES|CONFIG.*|EXEC_PATH|PREFIX)$/;

/** Config pinned on the command line: no hooks, no signing, no user-dependent line ending or path quoting. */
const FIXED_CONFIG = [
  `core.hooksPath=${devNull}`,
  "commit.gpgsign=false",
  "tag.gpgsign=false",
  "core.autocrlf=false",
  "core.quotepath=false",
  "core.fsmonitor=false",
  ...(process.platform === "win32" ? ["core.longpaths=true"] : []),
  "init.defaultBranch=main",
  "advice.detachedHead=false",
  "merge.conflictStyle=merge",
];

/**
 * Runs `git` directly (no shell) with a fixed environment: user and system config are not read
 * (`GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM` point at an empty file), the commit identity is fixed,
 * hooks are disabled. Resolves with stdout/stderr; rejects with `GitCommandError` on a non-zero exit
 * and `GitUnavailableError` when `git` cannot be found.
 */
export function runGit(cwd: string, args: readonly string[], options: RunGitOptions = {}): Promise<GitResult> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !INHERITED_GIT_VARIABLES.test(key)) env[key] = value;
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_SYSTEM: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: HARNESS_GIT_IDENTITY.name,
    GIT_AUTHOR_EMAIL: HARNESS_GIT_IDENTITY.email,
    GIT_COMMITTER_NAME: HARNESS_GIT_IDENTITY.name,
    GIT_COMMITTER_EMAIL: HARNESS_GIT_IDENTITY.email,
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  });
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  // spawn reports a missing cwd as ENOENT too; tell it apart from a missing git.
  if (!existsSync(cwd)) return Promise.reject(new Error(`git 的工作目录不存在：${cwd}`));
  const fullArgs = [...FIXED_CONFIG.flatMap((item) => ["-c", item]), ...args];
  return new Promise((resolve, reject) => {
    const spawnCwd = process.platform === "win32" && cwd.length >= 260 ? toNamespacedPath(cwd) : cwd;
    const child = spawn("git", fullArgs, { cwd: spawnCwd, env, signal: options.signal, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdout.on("error", reject);
    child.stderr.on("error", reject);
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" ? new GitUnavailableError(error) : error);
    });
    child.on("close", (code) => {
      const out = Buffer.concat(stdout).toString("utf8");
      const err = Buffer.concat(stderr).toString("utf8");
      if (code === 0 || (code !== null && options.okCodes?.includes(code))) resolve({ stdout: out, stderr: err });
      else reject(new GitCommandError(args, code, out, err));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
}

/** Plain git in a linked worktree reads the common repository's local settings. */
export async function configureHarnessGit(repo: string): Promise<void> {
  for (const [key, value] of [
    ["user.name", HARNESS_GIT_IDENTITY.name],
    ["user.email", HARNESS_GIT_IDENTITY.email],
    ["core.hooksPath", devNull],
    // Agent commits and Host checks must agree on the bytes of a checkout.
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ] as const) await runGit(repo, ["config", "--local", "--replace-all", key, value]);
}
