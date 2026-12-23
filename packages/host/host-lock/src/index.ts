// 桌面主进程启动时加载这个包。它只引 JSONL 包的 writer-lease、process-start 两个入口和 shared；
// 引别的会把会话日志、存储或 Host 带进主进程，src/test/load.test.ts 会拦下来。
import { randomUUID } from "node:crypto";
import { mkdir, lstat, realpath, readFile } from "node:fs/promises";
import { join } from "node:path";
import { processStartedAtAsync } from "@actspace/session-persistence-jsonl/process-start";
import { SessionWriterLease } from "@actspace/session-persistence-jsonl/writer-lease";
import { isRecord, type HostLockOwner } from "@actspace/shared/host-protocol";

/** How long a lock may stay half written or half removed. A busy Windows machine needs more than 20 ms between the two steps. */
const SETTLE_MS = 1_000;

export const hostLockConflict = () => Object.assign(new Error("数据目录锁冲突，无法确认或替换持有者。"), { code: "SESSION_WRITER_LOCKED" });
function launch(value: unknown): value is HostLockOwner["launch"] {
  return value === "desktop" || value === "manual" || value === "command" || value === "systemd";
}
export function sameHostOwner(a: HostLockOwner, b?: HostLockOwner) {
  return !!b && a.dataRoot === b.dataRoot && a.launch === b.launch && a.pid === b.pid && a.startedAt === b.startedAt && a.holderId === b.holderId;
}
export async function readHostOwner(dataRoot: string): Promise<HostLockOwner | undefined> {
  const root = await realpath(dataRoot);
  const path = join(root, "host-admin", ".writer-lock");
  const deadline = Date.now() + SETTLE_MS;
  let record: unknown;
  for (;;) {
    const info = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
    if (!info) return;
    if (!info.isDirectory()) throw hostLockConflict();
    try {
      record = JSON.parse(await readFile(join(path, "owner.json"), "utf8"));
      break;
    } catch {
      // Disposal removes owner.json before its directory, and acquisition creates the directory
      // before owner.json. Only a missing directory confirms release: a lock that stays
      // unreadable or incomplete still blocks.
      if (Date.now() >= deadline) throw hostLockConflict();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  if (!isRecord(record) || record.sessionDir !== join(root, "host-admin") || record.sessionId !== "host" ||
    !launch(record.runtimeId) || typeof record.pid !== "number" || !Number.isSafeInteger(record.pid) || record.pid <= 0 ||
    typeof record.startedAt !== "number" || !Number.isSafeInteger(record.startedAt) || record.startedAt <= 0 ||
    typeof record.nonce !== "string" || !/^[a-f0-9-]{36}$/.test(record.nonce)) throw hostLockConflict();
  return { dataRoot: root, launch: record.runtimeId, pid: record.pid, startedAt: record.startedAt, holderId: record.nonce };
}
export async function verifyHostOwner(owner: HostLockOwner) {
  return sameHostOwner(owner, await readHostOwner(owner.dataRoot)) && await processStartedAtAsync(owner.pid) === owner.startedAt;
}
/** Parent retains this independent lease across child crashes and restarts. */
export async function acquireDesktopLauncher(dataRoot: string) {
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  return SessionWriterLease.acquire({ sessionDir: join(await realpath(dataRoot), "host-launcher"), sessionId: "desktop", runtimeId: randomUUID() });
}
