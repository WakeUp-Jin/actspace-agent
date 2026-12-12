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
const keyOf = (callId: string, path: string) => `${callId}\u0000${path}`;

export class SpaceDeliveries {
  readonly #log: AppendOnlyJsonl<DeliveryRow>;
  /** callId + 路径，去重用。大小 = 这个 Space 交付过的（调用, 文件）数，随记录文件一起增长，很小。 */
  readonly #received = new Map<string, DeliveryEntry>();
  received(id: string) { return this.#received.get(id); }
  readonly #seen = new Set<string>();
  /** 按绝对路径合并：每个路径只留最近一次交付。大小 = 交付过的不同文件数。 */
  readonly #latest = new Map<string, DeliveryEntry>();
  constructor(dataRoot: string, spaceId: string) {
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
