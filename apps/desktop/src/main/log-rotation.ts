import { rename, stat } from "node:fs/promises";

/** 桌面端主进程日志的体积上限（设计：超过 5 MB 滚动一次）。 */
export const DESKTOP_LOG_MAX_BYTES = 5 * 1024 * 1024;

export type LogRotationResult = "missing" | "kept" | "rotated" | "failed";

/**
 * 启动时、第一次写日志之前调用：文件超过上限就改名为 `<path>.1`（覆盖旧的那份），之后从空文件开始写。
 * 日志最多占两份文件。文件不存在、大小不超过上限都不动；改名失败不抛错，不影响启动。
 */
export async function rotateLogIfOversized(path: string, maxBytes: number = DESKTOP_LOG_MAX_BYTES): Promise<LogRotationResult> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "failed";
  }
  if (size <= maxBytes) return "kept";
  try {
    await rename(path, `${path}.1`);
    return "rotated";
  } catch {
    return "failed";
  }
}
