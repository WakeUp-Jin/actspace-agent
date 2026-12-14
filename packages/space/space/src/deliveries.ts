import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { AppendOnlyJsonl } from "@actspace/append-store";
import { homePath } from "@actspace/shared";
import { HostError } from "@actspace/shared/host-protocol";
import type { PresentedFile } from "./session-state.js";

/**
 * 一个 Space 的交付记录（`spaces/<id>/deliveries.jsonl`）：成员和协调 Agent 每次成功的 `present` 交出的文件。
 * 只记文件在哪，不拷贝。库 = 这份记录按绝对路径合并（同一个文件交几次只算一项，谁和时间取最近那次）。
 * 用工具调用 id + 路径去重，所以同一次交付被看到多遍（重放、重试、补记）也不会多出行。
 */
export type DeliveryRow =
  | {
      readonly kind: "delivery";
      readonly sessionId: string;
      /** 成员才有；协调 Agent 的会话没有。 */
      readonly agentId?: string;
      readonly memberId?: string;
      readonly sha256?: string;
      /** 文件的绝对路径。 */
      readonly path: string;
      readonly at: string;
      readonly callId: string;
      /** 服务器发来的文件才有：哪台服务器。 */
      readonly from?: { readonly hostId: string };
    };
export type DeliveryEntry = Extract<DeliveryRow, { kind: "delivery" }>;

const FILE_NAME = "deliveries.jsonl";
type Delivery = {
  size: number;
  path: string;
  sessionId: string;
  agentId: string;
  callId: string;
  from: { hostId: string; memberId: string; sha256: string };
};
type Placement = Delivery & { staging: string; identity: string; ready: boolean };
function parseIntent(raw: string): Placement | undefined {
  let item: Placement;
  try { item = JSON.parse(raw); } catch { return undefined; }
  if (!item || typeof item.ready !== "boolean" || !Number.isSafeInteger(item.size) || item.size < 0
    || ![item.callId, item.sessionId, item.agentId, item.path, item.staging, item.identity,
      item.from?.hostId, item.from?.memberId, item.from?.sha256].every(value => typeof value === "string" && value.length > 0))
    return undefined;
  return item;
}
function identity(s: BigIntStats) { return [s.dev, s.ino, s.birthtimeNs].join(":"); }
// 排他占名时从描述符取身份。落盘后才重新打开写内容，写入前再核对一次。
function reserve(staging: string) {
  const fd = openSync(staging, "wx", 0o600);
  try { return identity(fstatSync(fd, { bigint: true })); } finally { closeSync(fd); }
}
async function owned(path: string, expected: string) {
  const stat = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  return stat?.isFile() && identity(stat) === expected ? stat : undefined;
}
function uncertain() { return new HostError("CONFLICT", "Unable to confirm file delivery"); }
async function syncDirectory(dir: string) {
  // Windows cannot fsync directory handles. File sync remains mandatory.
  if (process.platform === "win32") return;
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}
const keyOf = (callId: string, path: string) => `${callId}\u0000${path}`;

export class SpaceDeliveries {
  readonly #log: AppendOnlyJsonl<DeliveryRow>;
  readonly #intents: string;
  // 损坏的意图未必能读出交付号，按文件名定位，null 表示保留原件并拒绝重放。
  readonly #pending = new Map<string, Placement | null>();
  #intent(id: string) {
    return join(this.#intents, createHash("sha256").update(id).digest("hex") + ".json");
  }
  #pendingFor(id: string) {
    const item = this.#pending.get(this.#intent(id));
    if (item === null) throw uncertain();
    return item;
  }
  /** callId + 路径，去重用。大小 = 这个 Space 交付过的（调用, 文件）数，随记录文件一起增长，很小。 */
  readonly #received = new Map<string, DeliveryEntry>();
  received(id: string) {
    if (this.#pendingFor(id)?.ready && !this.#received.has(id)) throw uncertain();
    return this.#received.get(id);
  }
  readonly #seen = new Set<string>();
  /** 按绝对路径合并：每个路径只留最近一次交付。大小 = 交付过的不同文件数。 */
  readonly #latest = new Map<string, DeliveryEntry>();
  constructor(dataRoot: string, spaceId: string, private readonly onLibraryChanged: () => void) {
    this.#intents = homePath(dataRoot, "spaces", spaceId, "pending-deliveries");
    this.#log = new AppendOnlyJsonl<DeliveryRow>({
      root: homePath(dataRoot, "spaces", spaceId),
      fileName: FILE_NAME,
      validate: (row) => {
        if (row.kind !== "delivery" || !row.sessionId || !row.path || !row.callId || !Number.isFinite(Date.parse(row.at)))
          throw new Error("Invalid delivery record.");
      },
    });
  }
  async open(): Promise<void> {
    await this.#log.open((row) => { this.#fold(row); });
    // 只读未完成的意图。证据不足的交付保留原件，不阻塞别的交付号。
    await mkdir(this.#intents, { recursive: true });
    for (const name of await readdir(this.#intents)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const path = join(this.#intents, name);
      const item = parseIntent(await readFile(path, "utf8"));
      if (!item || this.#intent(item.callId) !== path) {
        this.#pending.set(path, null);
        continue;
      }
      this.#pending.set(path, item);
      await this.#recover(item);
    }
  }
  async #prepare(placement: Placement) {
    const intent = this.#intent(placement.callId);
    const tmp = intent + ".tmp";
    await writeFile(tmp, JSON.stringify(placement), { mode: 0o600, flush: true });
    await rename(tmp, intent);
    this.#pending.set(intent, placement);
    await syncDirectory(this.#intents);
  }
  async place(input: Delivery, write: (handle: FileHandle) => Promise<void>) {
    const dir = dirname(input.path), name = basename(input.path);
    const ext = extname(name), stem = ext ? name.slice(0, -ext.length) : name;
    const staging = join(dir, `.${randomUUID()}.part`);
    const placement = { ...input, staging, identity: reserve(staging), ready: false };
    await this.#prepare(placement);
    try {
      const file = await open(staging, constants.O_WRONLY | constants.O_NOFOLLOW);
      try {
        if (identity(await file.stat({ bigint: true })) !== placement.identity) throw uncertain();
        await write(file);
        await file.sync();
      } finally { await file.close(); }
      for (let n = 1; ; n++) {
        const path = n === 1 ? input.path : join(dir, `${stem} (${n})${ext}`);
        await this.#prepare({ ...placement, path, ready: true });
        if (!await owned(staging, placement.identity)) throw uncertain();
        try { await link(staging, path); break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      }
    } finally {
      await this.recover(input.callId);
    }
    const row = this.#received.get(input.callId);
    if (!row) throw new Error("File placement was not committed");
    return row.path;
  }
  async recover(id: string) {
    const item = this.#pendingFor(id);
    if (item && !await this.#recover(item)) throw uncertain();
  }
  /** 成品身份独立于暂存名。只有原暂存仍在且没有其他硬链接，才允许重新放置。 */
  async #recover(item: Placement) {
    const { staging, path, identity: expected, sessionId, agentId, callId, from } = item;
    const dir = dirname(staging), received = join(dirname(this.#intents), "received");
    if (dirname(dir) !== received || dirname(path) !== dir || !/^\.[a-f0-9-]{36}\.part$/.test(basename(staging))
      || !expected || !(await lstat(received).catch(() => null))?.isDirectory()
      || !(await lstat(dir).catch(() => null))?.isDirectory()) return false;
    if (item.ready && !this.#received.has(callId)) {
      if (await owned(path, expected)) {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
        if (!file) return false;
        try {
          const stat = await file.stat({ bigint: true });
          if (identity(stat) !== expected || stat.size !== BigInt(item.size)) return false;
          const hash = createHash("sha256");
          for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
          if (hash.digest("hex") !== from.sha256.toLowerCase() || !await owned(path, expected)) return false;
        } finally { await file.close(); }
        await syncDirectory(dir);
        await this.record(sessionId, agentId, [{ path, callId, at: new Date().toISOString() }], from);
      } else {
        if ((await owned(staging, expected))?.nlink !== 1n) return false;
        await this.#prepare({ ...item, ready: false });
      }
    }
    if (await owned(staging, expected)) await rm(staging, { force: true });
    const intent = this.#intent(callId);
    await rm(intent, { force: true });
    this.#pending.delete(intent);
    return true;
  }
  close(): Promise<void> {
    return this.#log.close();
  }
  #fold(row: DeliveryRow): boolean {
    if (row.from) this.#received.set(row.callId,row);
    this.#seen.add(keyOf(row.callId, row.path));
    const current = this.#latest.get(row.path);
    // 同一时刻（毫秒）的两次交付取后写的。
    if (current && Date.parse(row.at) < Date.parse(current.at)) return false;
    this.#latest.set(row.path, row);
    return true;
  }
  /** 记下一个会话新看到的交付；已经记过的（同一次调用的同一个文件）跳过。返回新写了几行。 */
  async record(
    sessionId: string,
    agentId: string | undefined,
    files: readonly PresentedFile[],
    from?: { readonly hostId: string; readonly memberId: string; readonly sha256: string },
  ): Promise<number> {
    let written = 0;
    let changed = false;
    try {
      for (const file of files) {
        const key = keyOf(file.callId, file.path);
        if (this.#seen.has(key)) continue;
        // 先占位再写：同一批里或并发的重复项不会写两遍；写失败要放回去，让下一次再试。
        this.#seen.add(key);
        try {
          await this.#log.append(
            {
              kind: "delivery",
              sessionId,
              ...(agentId ? { agentId } : {}),
              path: file.path,
              at: file.at,
              callId: file.callId,
              ...(from ? { from: { hostId: from.hostId }, memberId: from.memberId, sha256: from.sha256 } : {}),
            },
            (row) => { if (this.#fold(row)) changed = true; },
          );
          written += 1;
        } catch (error) {
          this.#seen.delete(key);
          throw error;
        }
      }
    } finally {
      // 后一行写失败时，前面已持久化的交付仍然可见。整批最多通知一次。
      if (changed) this.onLibraryChanged();
    }
    return written;
  }
  /** 每个路径最近一次交付，最近的在前。 */
  entries(): DeliveryEntry[] {
    return [...this.#latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.path.localeCompare(b.path));
  }
}
