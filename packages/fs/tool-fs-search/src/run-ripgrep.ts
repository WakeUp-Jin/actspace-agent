import { spawn } from "node:child_process";
import { toNamespacedPath } from "node:path";
import { toolChildEnv } from "@actspace/shared";

// 单次输出上限：一次宽泛的 grep 很容易命中几百行，全部进模型上下文和会话日志。截断时提示模型缩小范围。
const MAX_SEARCH_OUTPUT_CHARS = 64_000;
const RG_TIMEOUT_MS = 15_000;

export async function runRipgrep(command: string | undefined, args: readonly string[], cwd: string, signal: AbortSignal): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly error: string; readonly truncated: boolean }> {
  return new Promise((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let settled = false;
    // Only the Windows process launcher needs the extended path. Keep search results workspace-relative.
    const child = spawn(command || "rg", [...args], {
      cwd: process.platform === "win32" && cwd.length >= 260 ? toNamespacedPath(cwd) : cwd,
      windowsHide: true, env: toolChildEnv(process.env), stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (exitCode: number | null, error = stderr.trim()) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolveResult({ exitCode, stdout, error, truncated });
    };
    const append = (current: string, text: string) => {
      const room = MAX_SEARCH_OUTPUT_CHARS - current.length;
      if (room <= 0) { truncated = true; return current; }
      if (text.length > room) truncated = true;
      return current + text.slice(0, room);
    };
    const abort = () => { child.kill("SIGTERM"); finish(null, "Search was aborted."); };
    const timer = setTimeout(() => { child.kill("SIGTERM"); finish(null, `ripgrep timed out after ${RG_TIMEOUT_MS}ms`); }, RG_TIMEOUT_MS);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    // 管道按字节切块，一个多字节字符可能落在两块之间。让流自己解码，它会把没收全的字节留到下一块。
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => { stdout = append(stdout, text); });
    child.stderr.on("data", (text: string) => { stderr = append(stderr, text); });
    // Failed CreateProcess calls can also emit ENOTCONN on both pipes. Report the original spawn error.
    const pipeError = (error: Error) => {
      if (settled || child.pid === undefined) return;
      child.kill();
      finish(null, error.message);
    };
    child.stdout.on("error", pipeError);
    child.stderr.on("error", pipeError);
    child.on("error", (error: NodeJS.ErrnoException) => finish(null, error.code === "ENOENT" ? "ripgrep (rg) is required for grep/glob tools but was not found." : error.message));
    child.on("close", (code) => finish(code));
  });
}
