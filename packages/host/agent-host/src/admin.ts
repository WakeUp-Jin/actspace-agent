import { randomUUID } from "node:crypto";
import { constants, watch, type FSWatcher, type Stats } from "node:fs";
import { mkdir, open, readdir, rm, lstat, realpath, readFile } from "node:fs/promises";
import { join } from "node:path";
import { processStartedAt, SessionWriterLease } from "@actspace/session-persistence-jsonl";
import { isRecord, type HostLockOwner, type HostReplacementRequest } from "@actspace/shared/host-protocol";
import { windowsAdminDirectory } from "./windows-admin-directory.js";
import { writeDurableJson } from "./storage.js";
export type AdminCommand = "status" | "pair-endpoint" | "pair" | "devices" | "revoke" | "stop" | "replace" | "model";
export interface AdminRequest {
  nonce: string; command: AdminCommand; deviceId?: string; force?: boolean; createdAt: number;
  endpoint?: { address: string; port: number };
  owner?: HostLockOwner; port?: number; challenge?: string;
}
const conflict = () => Object.assign(new Error("数据目录锁冲突，无法确认或替换持有者。"), { code: "SESSION_WRITER_LOCKED" });
function launch(value: unknown): value is HostLockOwner["launch"] {
  return value === "desktop" || value === "manual" || value === "command" || value === "systemd";
}
function same(a: HostLockOwner, b?: HostLockOwner) {
  return !!b && a.dataRoot === b.dataRoot && a.launch === b.launch && a.pid === b.pid && a.startedAt === b.startedAt && a.holderId === b.holderId;
}
export async function readHostOwner(dataRoot: string): Promise<HostLockOwner | undefined> {
  const root = await realpath(dataRoot);
  const path = join(root, "host-admin", ".writer-lock");
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  if (!info) return;
  if (!info.isDirectory()) throw conflict();
  let record: unknown;
  try {
    record = JSON.parse(await readFile(join(path, "owner.json"), "utf8"));
  } catch (error) {
    // Lease disposal removes owner.json before its directory. Only a missing
    // directory confirms release. An unreadable or incomplete lock still blocks.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await new Promise(resolve => setTimeout(resolve, 20));
      const gone = await lstat(path).then(() => false, (e: NodeJS.ErrnoException) => e.code === "ENOENT");
      if (gone) return;
    }
    throw conflict();
  }
  if (!isRecord(record) || record.sessionDir !== join(root, "host-admin") || record.sessionId !== "host" ||
    !launch(record.runtimeId) || typeof record.pid !== "number" || !Number.isSafeInteger(record.pid) || record.pid <= 0 ||
    typeof record.startedAt !== "number" || !Number.isSafeInteger(record.startedAt) || record.startedAt <= 0 ||
    typeof record.nonce !== "string" || !/^[a-f0-9-]{36}$/.test(record.nonce)) throw conflict();
  return { dataRoot: root, launch: record.runtimeId, pid: record.pid, startedAt: record.startedAt, holderId: record.nonce };
}
export async function verifyHostOwner(owner: HostLockOwner) {
  return same(owner, await readHostOwner(owner.dataRoot)) && processStartedAt(owner.pid) === owner.startedAt;
}
/** Parent retains this independent lease across child crashes and restarts. */
export async function acquireDesktopLauncher(dataRoot: string) {
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  return SessionWriterLease.acquire({ sessionDir: join(await realpath(dataRoot), "host-launcher"), sessionId: "desktop", runtimeId: randomUUID() });
}
type LaunchOptions = { launch?: HostLockOwner["launch"]; replace?: boolean; connected?: () => boolean; signal?: AbortSignal };
async function replaceHost(owner: HostLockOwner, signal?: AbortSignal) {
  if ((owner.launch !== "manual" && owner.launch !== "desktop") || !await verifyHostOwner(owner)) throw conflict();
  const request: HostReplacementRequest = { command: "replace", owner: { ...owner, launch: owner.launch } };
  const deadline = Date.now() + 15_000;
  const response = await requestHostAdmin(owner.dataRoot, request.command, { owner: request.owner });
  if (!isRecord(response) || response.accepted !== true) throw conflict();
  let forced = false;
  for (;;) {
    signal?.throwIfAborted();
    const current = await readHostOwner(owner.dataRoot);
    if (!current) return;
    if (!same(owner, current)) throw conflict();
    if (processStartedAt(owner.pid) !== owner.startedAt) return; // lease independently confirms stale ownership
    if (Date.now() >= deadline) {
      if (!forced) {
        if (owner.pid === process.pid || !await verifyHostOwner(owner)) throw conflict();
        process.kill(owner.pid, "SIGKILL");
        forced = true;
      } else if (Date.now() >= deadline + 2000) throw conflict();
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

// On Windows the queue is protected by its owner-only directory ACL, not POSIX mode bits.
function privateEntry(info: Stats): boolean {
  return process.platform === "win32"
    ? info.isDirectory() || info.nlink === 1
    : (info.mode & 0o077) === 0 && (!process.getuid || info.uid === process.getuid());
}

/** Private queue. Only this holder can authorize its own replacement. */
export class HostAdmin {
  #lease: SessionWriterLease | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #watcher: FSWatcher | undefined;
  #pending?: Promise<void>;
  #again = false;
  readonly root: string;
  constructor(dataRoot: string, private readonly dispatch: (request: AdminRequest) => Promise<unknown>, private readonly options: LaunchOptions = {}) { this.root = join(dataRoot, "host-admin"); }
  async open(): Promise<void> {
    if (process.platform === "win32") await windowsAdminDirectory(this.root, true);
    else await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (info.isSymbolicLink() || !info.isDirectory() || !privateEntry(info)) throw new Error("Host admin directory must be owned by current user with mode 0700");
    const kind = this.options.launch ?? "manual";
    const root = await realpath(join(this.root, ".."));
    const before = await readHostOwner(root);
    if (before && processStartedAt(before.pid) === before.startedAt) {
      if (kind === "desktop" && this.options.replace) await replaceHost(before, this.options.signal);
      else if (kind === "command" && before.launch !== "command") {
        throw Object.assign(new Error("服务正在运行，已占用这个数据目录。请先退出服务再重试。"), { code: "HOST_RUNNING" });
      } else throw conflict();
    }
    this.options.signal?.throwIfAborted();
    this.#lease = await SessionWriterLease.acquire({ sessionDir: this.root, sessionId: "host", runtimeId: kind });
  }
  get owner(): HostLockOwner {
    if (!this.#lease) throw conflict();
    const { sessionDir, nonce, pid, startedAt } = this.#lease.owner;
    return { dataRoot: join(sessionDir, ".."), launch: this.options.launch ?? "manual", pid, startedAt, holderId: nonce };
  }
  start(): void {
    if (!this.#lease) throw new Error("Acquire Host lease before starting admin queue");
    // A request that arrives during a look is found by one more look right after it.
    const look = () => {
      this.#again = true;
      this.#pending ??= (async () => { while (this.#again) { this.#again = false; await this.#poll().catch(() => {}); } })().finally(() => { this.#pending = undefined; });
    };
    // A request is seen when its file appears; the timer is for file systems that report no changes.
    // Only request files wake the queue: its answers change the directory too, and a look for each
    // would repeat without pause while an answer cannot be written.
    try {
      this.#watcher = watch(this.root, { persistent: false }, (_, name) => { if (name?.endsWith(".request.json")) look(); }).on("error", () => {});
    } catch { /* The timer alone. */ }
    this.#timer = setInterval(look, 1_000);
    this.#timer.unref();
    // For a request written before the queue started.
    look();
  }
  async assertOwned(): Promise<void> { if (!this.#lease) throw new Error("Host lease unavailable"); await this.#lease.assertOwned(); }
  async #poll(): Promise<void> {

      const names = (await readdir(this.root)).slice(0, 256).filter(name => /^[0-9a-f-]{36}\.(request|response)\.json$/.test(name));
      // An empty queue costs one listing: the lock is re-read before something is handled, not to learn there is nothing.
      if (names.length === 0) return;
      await this.assertOwned();
      for (const name of names) {
        const path = join(this.root, name);
        const entry = process.platform === "win32" ? await lstat(path) : undefined;
        if (entry && !entry.isFile()) continue;
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
        if (!handle) continue;
        let text: string;
        try {
          const info = await handle.stat();
          if (entry && (entry.dev !== info.dev || entry.ino !== info.ino)) continue;
          if (Date.now() - info.mtimeMs > 60_000) { await rm(path, { force: true }); continue; }
          if (!info.isFile() || !name.endsWith(".request.json") || info.size > 4096 || !privateEntry(info)) continue;
          text = await handle.readFile("utf8");
        } finally { await handle.close(); }
        const nonce = name.slice(0, 36);
        let response: unknown;
        try {
          const request: unknown = JSON.parse(text);
          if (!isRecord(request) || request.nonce !== nonce || !["status", "pair-endpoint", "pair", "devices", "revoke", "stop", "replace", "model"].includes(String(request.command)) || typeof request.createdAt !== "number" || Math.abs(Date.now() - request.createdAt) > 30_000 || (request.force !== undefined && typeof request.force !== "boolean") || (request.deviceId !== undefined && typeof request.deviceId !== "string")) throw new Error("Invalid admin request");
          if (!isAdminRequest(request)) throw new Error("Invalid admin request");
          if (request.command === "replace") {
            const owner = this.owner;
            if (!same(owner, request.owner) || owner.launch === "systemd" || owner.launch === "command" ||
              (owner.launch === "desktop" && this.options.connected?.() !== false) || !await verifyHostOwner(owner)) throw conflict();
          }
          response = { nonce, result: await this.dispatch(request) };
        } catch (error) { response = { nonce, error: error instanceof Error ? error.message : "Admin request failed" }; }
        await writeDurableJson(join(this.root, `${nonce}.response.json`), response);
        await rm(path, { force: true });
      }

  }
  async stopPolling(): Promise<void> { clearInterval(this.#timer); this.#watcher?.close(); await this.#pending; }
  async close(): Promise<void> { await this.stopPolling(); await this.#lease?.dispose(); this.#lease = undefined; }
}
function isAdminRequest(request: Record<string, unknown>): request is AdminRequest & Record<string, unknown> {
  if (request.endpoint !== undefined && (!isRecord(request.endpoint) || typeof request.endpoint.address !== "string" ||
    typeof request.endpoint.port !== "number" || !Number.isInteger(request.endpoint.port))) return false;
  return typeof request.command === "string" && (request.command !== "model" ||
    (typeof request.port === "number" && Number.isInteger(request.port) && request.port > 0 && request.port <= 65535 &&
      typeof request.challenge === "string" && /^[a-f0-9-]{36}$/.test(request.challenge)));
}
export async function requestHostAdmin(dataRoot: string, command: AdminCommand, options: Pick<AdminRequest, "deviceId" | "force" | "owner" | "port" | "challenge" | "endpoint"> = {}): Promise<unknown> {
  const root = join(dataRoot, "host-admin"), info = await lstat(root);
  if (info.isSymbolicLink() || !info.isDirectory() || !privateEntry(info)) throw new Error("Unsafe Host admin directory");
  if (process.platform === "win32") await windowsAdminDirectory(root, false);
  const nonce = randomUUID(), requestPath = join(root, `${nonce}.request.json`), responsePath = join(root, `${nonce}.response.json`);
  await writeDurableJson(requestPath, { nonce, command, ...options, createdAt: Date.now() });
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const entry = process.platform === "win32" ? await lstat(responsePath) : undefined;
        if (entry && !entry.isFile()) throw new Error("Unsafe admin response");
        const handle = await open(responsePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ELOOP") throw new Error("Unsafe admin response");
          throw error;
        });
        let text: string;
        try {
          const responseInfo = await handle.stat();
          if (entry && (entry.dev !== responseInfo.dev || entry.ino !== responseInfo.ino)) throw new Error("Unsafe admin response");
          if (!responseInfo.isFile() || responseInfo.size > 1024 * 1024 || !privateEntry(responseInfo)) throw new Error("Unsafe admin response");
          text = await handle.readFile("utf8");
        } finally { await handle.close(); }
        const response: unknown = JSON.parse(text);
        if (!isRecord(response) || response.nonce !== nonce) throw new Error("Invalid admin response");
        if (typeof response.error === "string") throw new Error(response.error);
        return response.result;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Host did not answer; start it before running management commands");
  } finally { await Promise.all([rm(requestPath, { force: true }), rm(responsePath, { force: true })]); }
}
