import { execFile } from "node:child_process";
import { toNamespacedPath } from "node:path";
import { hostChildEnv } from "@actspace/shared";

export type GitRunOptions = {
  cwd: string;
  timeoutMs: number;
  maxOutputChars: number;
  input?: string;
  signal?: AbortSignal;
  /** 追加的环境变量。按错误文字分类的调用传 `{ LC_ALL: "C" }`，让 git 的提示固定为英文，不随系统语言变化。 */
  env?: Record<string, string>;
};

/**
 * 子进程没能正常跑完 git 时的错误：spawn 失败（ENOENT、EACCES）、输出超出 maxBuffer 等。
 * 两项都保留：`code` 用来分类（如 ENOENT），`message` 给人看。
 */
export type GitStartError = { code: string; message: string };

export type GitRunResult = {
  stdout: string;
  stderr: string;
  /** 正常退出时的退出码；被信号终止或没能启动时为 null。 */
  exitCode: number | null;
  timedOut: boolean;
  /** 输出超过 maxOutputChars，或子进程因 maxBuffer 被终止。 */
  truncated: boolean;
  startError?: GitStartError;
};

export type GitRunner = (args: string[], options: GitRunOptions) => Promise<GitRunResult>;

export const GIT_ROOT_TOO_LONG = "当前 Git 无法打开这么长的工作区路径。请使用路径较短的工作区。";

export function gitRootTooLong(cwd: string, stderr: string): boolean {
  return process.platform === "win32" && cwd.length >= 260 && /filename too long/i.test(stderr);
}

/** Use extended paths for CreateProcess only. Git handles paths inside the repo via core.longpaths. */
export function gitInvocation(cwd: string, args: string[], env?: Record<string, string>) {
  const windows = process.platform === "win32";
  const longRoot = windows && cwd.length >= 260;
  return {
    args: [...(windows ? ["-c", "core.longpaths=true"] : []), "-C", cwd, ...args],
    cwd: longRoot ? toNamespacedPath(cwd) : cwd,
    env: hostChildEnv(process.env, { ...env, ...(longRoot ? { LC_ALL: "C" } : {}), GIT_TERMINAL_PROMPT: "0" }),
  };
}

/**
 * 01 S9：main 里 git 子进程的统一入口。
 * 总是带 `-C cwd`，并设置 `GIT_TERMINAL_PROMPT=0`，避免 git 在没有终端时等凭据输入。
 * 环境变量只给 `hostChildEnv` 的白名单，不继承 main 进程的其余变量。
 */
export const runGitCommand: GitRunner = (args, options) => new Promise((resolveResult) => {
  const failed = (error: NodeJS.ErrnoException) => {
    resolveResult({ stdout: "", stderr: "", exitCode: null, timedOut: false, truncated: false, startError: { code: error.code ?? "ERROR", message: error.message } });
  };
  const invocation = gitInvocation(options.cwd, args, options.env);
  try {
    const child = execFile("git", invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      timeout: options.timeoutMs,
      maxBuffer: options.maxOutputChars,
      windowsHide: true,
      encoding: "utf8",
      signal: options.signal,
    }, (error, stdout, stderr) => {
      const truncated = stdout.length > options.maxOutputChars || stderr.length > options.maxOutputChars
        || error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      resolveResult({
        stdout: stdout.slice(0, options.maxOutputChars),
        stderr: stderr.slice(0, options.maxOutputChars),
        exitCode: error ? (typeof error.code === "number" ? error.code : null) : 0,
        // maxBuffer 超限时 Node 也会终止子进程；它不算超时。
        timedOut: error?.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        truncated,
        ...(typeof error?.code === "string" ? { startError: { code: error.code, message: error.message } } : {}),
      });
    });
    // Windows may emit a separate ENOTCONN on each pipe after a failed spawn.
    child.on("error", failed);
    child.stdout?.on("error", failed);
    child.stderr?.on("error", failed);
    child.stdin?.on("error", failed);
    if (options.input !== undefined) child.stdin?.end(options.input);
  } catch (error) {
    failed(error as NodeJS.ErrnoException);
  }
});

export function isGitRunSuccess(result: GitRunResult): boolean {
  return result.exitCode === 0 && !result.startError && !result.timedOut;
}
