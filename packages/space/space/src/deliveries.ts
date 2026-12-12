import { randomUUID } from "node:crypto";
import { link, lstat, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { AppendOnlyJsonl } from "@actspace/append-store";
import { homePath } from "@actspace/shared";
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
type Placement = {
  staging: string;
  path: string;
  sessionId: string;
  agentId: string;
  callId: string;
  from: { hostId: string; memberId: string; sha256: string };
};
async function syncDirectory(dir: string) {
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}
const keyOf = (callId: string, path: string) => `${callId}\u0000${path}`;

export class SpaceDeliveries {
  readonly #log: AppendOnlyJsonl<DeliveryRow>;
  readonly #intent: string;
  #pending?: Placement;
  /** callId + 路径，去重用。大小 = 这个 Space 交付过的（调用, 文件）数，随记录文件一起增长，很小。 */
  readonly #received = new Map<string, DeliveryEntry>();
  received(id: string) { return this.#received.get(id); }
  readonly #seen = new Set<string>();
  /** 按绝对路径合并：每个路径只留最近一次交付。大小 = 交付过的不同文件数。 */
  readonly #latest = new Map<string, DeliveryEntry>();
  constructor(dataRoot: string, spaceId: string) {
    this.#intent = homePath(dataRoot, "spaces", spaceId, "pending-delivery.json");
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
    await this.#log.open((row) => this.#fold(row));
    const raw = await readFile(this.#intent, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (raw !== undefined) {
      this.#pending = JSON.parse(raw);
      await this.recover();
    }
  }
  // 收件在 Space 写队列内串行。落盘的意图只需覆盖当前一件，不用遍历历次交付。
  async #prepare(placement: Placement) {
    const tmp = this.#intent + ".tmp";
    await writeFile(tmp, JSON.stringify(placement), { mode: 0o600, flush: true });
    await rename(tmp, this.#intent);
    this.#pending = placement;
    await syncDirectory(dirname(this.#intent));
  }
  async place(input: Omit<Placement, "staging">, write: (staging: string) => Promise<void>) {
    const dir = dirname(input.path), name = basename(input.path);
    const ext = extname(name), stem = ext ? name.slice(0, -ext.length) : name;
    const staging = join(dir, `.${randomUUID()}.part`);
    await this.#prepare({ ...input, staging });
    try {
      await write(staging);
      for (let n = 1; ; n++) {
        const path = n === 1 ? input.path : join(dir, `${stem} (${n})${ext}`);
        if (n > 1) await this.#prepare({ ...input, staging, path });
        try { await link(staging, path); break; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      }
    } finally {
      await this.recover();
    }
    const row = this.#received.get(input.callId);
    if (!row) throw new Error("File placement was not committed");
    return row.path;
  }
  /** 暂存和最终文件仍为同一个 inode，才补记此前已占到的名字。登记确认前不删暂存。 */
  async recover() {
    if (!this.#pending) return;
    const { staging, path, sessionId, agentId, callId, from } = this.#pending;
    const dir = dirname(staging), received = join(dirname(this.#intent), "received");
    if (dirname(dir) !== received || dirname(path) !== dir || !/^\.[a-f0-9-]{36}\.part$/.test(basename(staging))
      || !(await lstat(received)).isDirectory() || !(await lstat(dir)).isDirectory())
      throw new Error("Invalid pending Space delivery");
    const inspect = (p: string) => lstat(p, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const [part, target] = await Promise.all([inspect(staging), inspect(path)]);
    if (part?.isFile() && target?.isFile() && part.dev === target.dev && part.ino === target.ino && !this.#received.has(callId)) {
      await syncDirectory(dir);
      await this.record(sessionId, agentId, [{ path, callId, at: new Date().toISOString() }], from);
    }
    await rm(staging, { force: true });
    await rm(this.#intent, { force: true });
    this.#pending = undefined;
  }
  close(): Promise<void> {
    return this.#log.close();
  }
  #fold(row: DeliveryRow): void {
    if (row.from) this.#received.set(row.callId,row);
    this.#seen.add(keyOf(row.callId, row.path));
    const current = this.#latest.get(row.path);
    // 同一时刻（毫秒）的两次交付取后写的。
    if (!current || Date.parse(row.at) >= Date.parse(current.at)) this.#latest.set(row.path, row);
  }
  /** 记下一个会话新看到的交付；已经记过的（同一次调用的同一个文件）跳过。返回新写了几行。 */
  async record(
    sessionId: string,
    agentId: string | undefined,
    files: readonly PresentedFile[],
    from?: { readonly hostId: string; readonly memberId: string; readonly sha256: string },
  ): Promise<number> {
    let written = 0;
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
          (row) => this.#fold(row),
        );
        written += 1;
      } catch (error) {
        this.#seen.delete(key);
        throw error;
      }
    }
    return written;
  }
  /** 每个路径最近一次交付，最近的在前。 */
  entries(): DeliveryEntry[] {
    return [...this.#latest.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.path.localeCompare(b.path));
  }
}
