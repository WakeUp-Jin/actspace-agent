import { randomUUID } from "node:crypto";
import { mkdir, realpath, readFile, rename, rm, writeFile } from "node:fs/promises";
import { processStartedAtAsync } from "./process-start.js";
import { join } from "node:path";
// 桌面主进程经 @actspace/host-lock 也加载这个文件，所以只取 errors 这一个文件，不加载整个日志包。
import { SessionError } from "@actspace/session-journal/errors";

export type SessionWriterLeaseOwner = {
  readonly sessionId: string;
  readonly runtimeId: string;
  readonly pid: number;
  readonly sessionDir: string;
  readonly startedAt: number;
  readonly nonce: string;
  readonly acquiredAt: string;
  readonly heartbeatAt: string;
};

export type AcquireWriterLeaseOptions = {
  readonly sessionDir: string;
  readonly sessionId: string;
  readonly runtimeId: string;
  readonly pid?: number;
  readonly heartbeatMs?: number;
  readonly now?: () => Date;
  /** May answer later. The default starts a child process and does not block this process while it runs. */
  readonly processStartedAt?: (pid: number) => number | undefined | Promise<number | undefined>;
  readonly isProcessAlive?: (pid: number) => boolean;
};

export class SessionWriterLease {
  readonly #lockDir: string;
  readonly #ownerPath: string;
  readonly #heartbeatMs: number;
  readonly #now: () => Date;
  #owner: SessionWriterLeaseOwner;
  #timer: ReturnType<typeof setInterval> | undefined;
  #disposed = false;
  #lost = false;
  #beating = false;

  private constructor(options: AcquireWriterLeaseOptions, owner: SessionWriterLeaseOwner) {
    this.#lockDir = join(options.sessionDir, ".writer-lock");
    this.#ownerPath = join(this.#lockDir, "owner.json");
    this.#heartbeatMs = options.heartbeatMs ?? 5_000;
    this.#now = options.now ?? (() => new Date());
    this.#owner = owner;
    this.#timer = setInterval(() => void this.#heartbeat(), this.#heartbeatMs);
    this.#timer.unref?.();
  }

  static async acquire(options: AcquireWriterLeaseOptions): Promise<SessionWriterLease> {
    const now = options.now ?? (() => new Date());
    const pid = options.pid ?? process.pid;
    const lockDir = join(options.sessionDir, ".writer-lock");
    const ownerPath = join(lockDir, "owner.json");
    const recoveryDir = join(options.sessionDir, "recovery");
    await mkdir(options.sessionDir, { recursive: true });
    await mkdir(recoveryDir, { recursive: true });
    const sessionDir = await realpath(options.sessionDir);
    const started = options.processStartedAt ?? processStartedAtAsync;
    const startedAt = await started(pid);
    if (!startedAt || !Number.isSafeInteger(startedAt) || startedAt < 1) throw new SessionError("SESSION_WRITER_LOCKED", "Cannot identify writer.");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const stamp = now().toISOString();
      const owner: SessionWriterLeaseOwner = Object.freeze({ sessionId: options.sessionId, runtimeId: options.runtimeId, sessionDir, pid, startedAt, nonce: randomUUID(), acquiredAt: stamp, heartbeatAt: stamp });
      try {
        await mkdir(lockDir, { mode: 0o700 });
        await writeFile(ownerPath, `${JSON.stringify(owner)}\n`, { encoding: "utf8", flag: "wx", flush: true, mode: 0o600 });
        return new SessionWriterLease(options, owner);
      } catch (error) {
        const code = errorCode(error);
        if (code !== "EEXIST") throw error;
        const conflict = () => new SessionError("SESSION_WRITER_LOCKED", `Writer identity conflict for ${options.sessionId}.`);
        const existing = await readOwner(ownerPath).catch(() => { throw conflict(); });
        if (existing.sessionDir !== sessionDir || existing.sessionId !== options.sessionId ||
            !/^[0-9a-f-]{36}$/.test(existing.nonce) || !Number.isSafeInteger(existing.startedAt) ||
            existing.startedAt < 1 || existing.pid <= 0) throw conflict();
        if ((options.isProcessAlive ?? defaultProcessAlive)(existing.pid)) {
          const actual = await started(existing.pid);
          // A live process which started earlier than the alleged holder cannot be a
          // replacement. In particular a local JS clock can be later than OS start.
          if (!actual || !Number.isSafeInteger(actual) || actual <= existing.startedAt) throw new SessionError("SESSION_WRITER_LOCKED", `Session ${options.sessionId} owned by runtime ${existing.runtimeId}.`);
        }
        // Every contender moves the same nonce to the same nonempty destination. Even a
        // rename racing the recheck cannot displace the next writer after the first move.
        if (!sameOwner(existing, await readOwner(ownerPath).catch(() => null))) throw conflict();
        const stalePath = join(recoveryDir, `stale-lock-${existing.nonce}`);
        try {
          await rename(lockDir, stalePath);
        } catch (renameError) {
          if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(errorCode(renameError) ?? "")) continue;
          throw renameError;
        }
      }
    }
    throw new SessionError("SESSION_WRITER_LOCKED", `Could not acquire writer lease for ${options.sessionId}.`);
  }

  get owner(): SessionWriterLeaseOwner {
    return this.#owner;
  }

  /**
   * 只有确认锁已经不归自己（文件不在、或里面是别人的 nonce）才算丢失，丢失后不再恢复。
   * 读文件时的其它 I/O 错误只让这一次检查失败：把一次读失败当成丢失，会让选择存储在应用运行期间
   * 一直报 DURABILITY_BLOCKED，每条新消息都被暂停，直到重启。
   */
  async assertOwned(): Promise<void> {
    if (this.#disposed || this.#lost) throw new SessionError("SESSION_LEASE_LOST", "Session writer lease is no longer owned.");
    let current: SessionWriterLeaseOwner | null;
    try { current = await readOwner(this.#ownerPath); }
    catch (error) {
      if (errorCode(error) !== "ENOENT") throw new SessionError("SESSION_LEASE_LOST", "Session writer lease could not be verified.", error);
      current = null;
    }
    if (!sameOwner(this.#owner, current)) {
      this.#lost = true;
      this.#stopHeartbeat();
      throw new SessionError("SESSION_LEASE_LOST", "Session writer lease ownership changed.");
    }
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopHeartbeat();
    const current = await readOwner(this.#ownerPath).catch(() => null);
    if (sameOwner(this.#owner, current)) await rm(this.#lockDir, { recursive: true, force: true });
  }

  /**
   * 心跳只是给人看的时间戳：接管锁只看持有进程是否还活着，不看心跳新旧。所以一次心跳写失败
   * （睡眠唤醒后磁盘还没就绪、上一拍没写完下一拍又来）不能让租约丢失，等下一拍再写。
   * 同一时刻只跑一拍：两拍共用一个临时文件，重叠时后一拍的 rename 会 ENOENT。
   */
  async #heartbeat(): Promise<void> {
    if (this.#beating) return;
    this.#beating = true;
    try {
      await this.assertOwned();
      const next = Object.freeze({ ...this.#owner, heartbeatAt: this.#now().toISOString() });
      const temporary = `${this.#ownerPath}.${this.#owner.nonce}.tmp`;
      await writeFile(temporary, `${JSON.stringify(next)}\n`, { encoding: "utf8", flag: "w", mode: 0o600 });
      // 写临时文件期间租约已释放或确认丢失：不能再把自己的记录写回锁目录。
      if (this.#disposed || this.#lost) { await rm(temporary, { force: true }); return; }
      await rename(temporary, this.#ownerPath);
      this.#owner = next;
    } catch {
      // assertOwned 已在确认丢失时停掉心跳；其余失败留给下一拍。
    } finally {
      this.#beating = false;
    }
  }

  #stopHeartbeat(): void {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

async function readOwner(path: string): Promise<SessionWriterLeaseOwner> {
  const value = JSON.parse(await readFile(path, "utf8")) as SessionWriterLeaseOwner;
  if (typeof value.nonce !== "string" || typeof value.runtimeId !== "string" || !Number.isSafeInteger(value.pid)) throw new Error("Invalid writer lease owner record.");
  return value;
}

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== "ESRCH";
  }
}

function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : undefined;
}

function sameOwner(a: SessionWriterLeaseOwner, b: SessionWriterLeaseOwner | null): boolean {
  return !!b && a.nonce === b.nonce && a.pid === b.pid && a.startedAt === b.startedAt &&
    a.sessionDir === b.sessionDir && a.sessionId === b.sessionId && a.runtimeId === b.runtimeId;
}
