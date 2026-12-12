import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class ProcessJournal {
  readonly #dir: string;
  constructor(root: string, private readonly started: (pid: number) => number | undefined,
    private readonly stop: (group: number) => void = group => {
      if (process.platform === "win32") {
        execFileSync("taskkill.exe", ["/T", "/F", "/PID", String(group)], { windowsHide: true, stdio: "ignore", timeout: 5000 });
      } else process.kill(-group, "SIGKILL");
    }) {
    this.#dir = join(root, "run", "bash");
  }
  async record(sessionId: string, taskId: string, pid: number) {
    const startedAt = this.started(pid);
    if (!startedAt || !Number.isSafeInteger(startedAt) || startedAt < 1) {
      throw new Error("无法确认进程启动时间，命令未执行。");
    }
    const path = join(this.#dir, randomUUID() + ".json");
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await writeFile(path + ".part", JSON.stringify({ sessionId, taskId, pid, group: pid, startedAt }),
      { flag: "wx", mode: 0o600, flush: true });
    await rename(path + ".part", path);
    if (process.platform !== "win32") {
      const directory = await open(this.#dir, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
    return () => rm(path, { force: true });
  }
  /** Only a detached leader with a proven birth time can authorize a group signal. */
  async recover(): Promise<void> {
    const names = await readdir(this.#dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.#dir, name);
      const { pid, group, startedAt } = JSON.parse(await readFile(path, "utf8"));
      if (Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid && pid === group
        && Number.isSafeInteger(startedAt) && startedAt > 0) {
        const current = this.started(pid);
        if (!Number.isSafeInteger(current) || !current || current < 1) {
          // Preserve the evidence without authorizing any future signal on this PID.
          await rename(path, `${path}.unverified`);
          continue;
        }
        if (current !== startedAt) { await rm(path, { force: true }); continue; }
        try { this.stop(group); } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      }
      await rm(path, { force: true });
    }
  }
}
