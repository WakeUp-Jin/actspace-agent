import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { abortError, runCommand } from "./process.js";

export class IncompatibleHarnessError extends Error {
  constructor() {
    super("Linux 命令行包与当前 Harness 不兼容，需在 Linux 上运行 pnpm package:agent-cli --linux-portable 重新打包（开发版产物目录 artifacts/agent-cli-managed/linux-{arm64,x64}/）。");
  }
}

export function incompatibleHarness(stderr: string): boolean {
  return /HARNESS_SELECTION_INVALID|外来产物重新定位失败/.test(stderr);
}

// Harbor 会在整个任务结束前陆续取回各题的日志。只检查本次任务的普通 stderr 文件。
async function hasInvalidSelection(jobDir: string, checked: Map<string, string>): Promise<boolean> {
  const trials = await readdir(jobDir, { withFileTypes: true }).catch(() => []);
  for (const trial of trials) {
    if (!trial.isDirectory()) continue;
    const agent = join(jobDir, trial.name, "agent");
    if (!(await lstat(agent).catch(() => undefined))?.isDirectory()) continue;
    const path = join(agent, "stderr.log");
    // 先打开再看文件信息，读的就是检查过的那一份；不跟随链接。
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
    if (!handle) continue;
    try {
      const file = await handle.stat();
      if (!file.isFile() || !file.size) continue;
      const version = `${file.mtimeMs}:${file.size}`;
      if (checked.get(path) === version) continue;
      const stderr = await handle.readFile("utf8").catch(() => undefined);
      if (stderr === undefined) continue;
      if (incompatibleHarness(stderr)) return true;
      checked.set(path, version);
    } finally { await handle.close(); }
  }
  return false;
}

/** 只停止当前 Harbor 进程组，保留外部取消和整次超时各自的语义。 */
export async function runHarbor(harbor: string, configPath: string, jobDir: string, options: {
  env: NodeJS.ProcessEnv; signal: AbortSignal; logPath: string; secrets: readonly string[];
}) {
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);
  const checked = new Map<string, string>();
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pending || signal.aborted) return;
    pending = hasInvalidSelection(jobDir, checked).then(invalid => {
      if (invalid) stop.abort();
    }).finally(() => { pending = undefined; });
  }, 200);
  let run;
  try {
    run = await runCommand(harbor, ["run", "-c", configPath], { ...options, signal });
  } catch (error) {
    if (options.signal.aborted) throw abortError();
    if (stop.signal.aborted) throw new IncompatibleHarnessError();
    throw error;
  } finally {
    clearInterval(timer);
    await pending;
  }
  // 快速退出或最后一题才失败时，退出码与汇总文件都不能代替最后一次检查。
  const invalid = stop.signal.aborted || await hasInvalidSelection(jobDir, new Map());
  if (options.signal.aborted) throw abortError();
  if (invalid) throw new IncompatibleHarnessError();
  return run;
}
