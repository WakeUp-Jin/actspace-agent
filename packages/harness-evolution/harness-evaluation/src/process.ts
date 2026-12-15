import { spawn } from "node:child_process";
import { appendFile } from "node:fs/promises";
import type { EvaluationAbortSignal } from "@actspace/shared";

export function abortError(): Error { return Object.assign(new Error("评估已取消"), { name: "AbortError" }); }

export async function abortable<T>(promise: Promise<T>, signal: EvaluationAbortSignal): Promise<T> {
  if (signal.aborted) throw abortError();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

/** 凭据只走子进程环境；日志按行脱敏，避免分块恰好拆开 Key。 */
export async function runCommand(command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; signal?: EvaluationAbortSignal; logPath?: string; secrets?: readonly string[] }): Promise<{ code: number; stdout: string }> {
  if (options.signal?.aborted) throw abortError();
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { env: options.env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let pending = "";
    let writes = Promise.resolve();
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const redact = (value: string) => (options.secrets ?? []).filter(Boolean).reduce((text, secret) => text.replaceAll(secret, "[已隐藏]"), value);
    const flush = (final = false) => {
      const end = final ? pending.length : pending.lastIndexOf("\n") + 1;
      if (end === 0) return;
      const line = redact(pending.slice(0, end)); pending = pending.slice(end);
      if (options.logPath) {
        writes = writes.then(() => appendFile(options.logPath!, line, { mode: 0o600 }));
        void writes.catch(() => undefined);
      }
    };
    const collect = (value: string) => {
      stdout = (stdout + value).slice(-1_048_576);
      pending += value; flush();
      // 异常进程持续输出无换行内容时不无限占内存，也不把截断的凭据写进日志。
      if (pending.length > 1_048_576) pending = "[单行输出过长，已省略]\n";
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    const kill = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try { if (process.platform === "win32") child.kill(signal); else process.kill(-child.pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(signal); }
    };
    const stop = () => {
      kill("SIGINT");
      killTimer = setTimeout(() => kill("SIGKILL"), 5000); killTimer.unref();
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    // 注册监听前恰好取消的情况也要处理。
    if (options.signal?.aborted) stop();
    child.once("error", error => { options.signal?.removeEventListener("abort", stop); reject(error); });
    child.once("close", code => {
      options.signal?.removeEventListener("abort", stop);
      if (killTimer) clearTimeout(killTimer);
      flush(true);
      void writes.then(() => options.signal?.aborted ? reject(abortError()) : resolve({ code: code ?? -1, stdout: redact(stdout) }), reject);
    });
  });
}
