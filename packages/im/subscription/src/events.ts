import { AppendOnlyJsonl } from "@actspace/append-store";
import { homePath, type ExternalEvent, type ExternalEventRecord } from "@actspace/shared";

export type StoredReply = {
  id: string;
  text: string;
  attempt: number;
  state: "pending" | "sent" | "failed";
  retryAt?: number;
  error?: string;
  /** Retried with the same id after a crash, including final-failure notification. */
  notified?: boolean;
};
export type EventRow = ExternalEventRecord & {
  schemaVersion: 1;
  /** All matching subscriptions in this Space, ordered by creation; subscriptionId is the primary. */
  subscriptionIds: readonly string[];
  /** Only the first row carries the payload. It is required to redeliver after a restart. */
  event?: ExternalEvent;
  reply?: StoredReply;
};
export type EventEntry = {
  record: EventRow;
  /** The stored row has the account. Delivery receipts intentionally omit the payload. */
  account?: string;
  event?: ExternalEvent;
  delivered: boolean;
  reply?: StoredReply;
};

/** A channel retry can arrive after its target Space changed. Counts cover old duplicates and explicit fan-out. */
export class ChannelReceipts {
  readonly #counts = new Map<string, Map<string, number>>();

  has(account: string, eventId: string): boolean { return this.#counts.get(account)?.has(eventId) ?? false; }

  add(account: string, eventId: string): void {
    let ids = this.#counts.get(account);
    if (!ids) { ids = new Map(); this.#counts.set(account, ids); }
    ids.set(eventId, (ids.get(eventId) ?? 0) + 1);
  }

  forget(entries: ReadonlyMap<string, EventEntry>): void {
    for (const [id, { account }] of entries) {
      if (!account) continue;
      const ids = this.#counts.get(account);
      if (!ids) continue;
      const count = ids.get(id) ?? 0;
      if (count > 1) ids.set(id, count - 1);
      else ids.delete(id);
      if (!ids.size) this.#counts.delete(account);
    }
  }

  clear(): void { this.#counts.clear(); }
}

/** One replay on open; thereafter O(1) lookup/append. No event journal reads on receive/reply. */
export class SpaceEvents {
  readonly entries = new Map<string, EventEntry>();
  readonly pending = new Set<string>();
  readonly store: AppendOnlyJsonl<EventRow>;
  constructor(root: string, spaceId: string, private readonly receipts: ChannelReceipts) {
    this.store = new AppendOnlyJsonl({
      root: homePath(root, "spaces", spaceId), fileName: "events.jsonl",
      validate: row => {
        if (row.schemaVersion !== 1 || !row.eventId || !row.subscriptionId || !["stored", "delivered", "reply-pending", "replied", "reply-failed"].includes(row.stage)) {
          throw new Error("Invalid subscription event record");
        }
        if (row.stage === "stored" && (!row.event || row.event.id !== row.eventId)) throw new Error("Stored event is missing its payload");
      },
    });
  }
  /** Recover receipt times during the existing replay. Later delivery/reply rows do not count as new receipts. */
  async open(subscriptionIds: readonly string[]): Promise<ReadonlyMap<string, string | undefined>> {
    const received = new Map<string, string | undefined>(subscriptionIds.map(id => [id, undefined]));
    await this.store.open(row => {
      this.fold(row);
      if (row.stage !== "stored") return;
      for (const id of row.subscriptionIds ?? [row.subscriptionId]) {
        if (received.has(id)) received.set(id, row.at);
      }
    });
    return received;
  }
  async append(row: EventRow): Promise<void> { await this.store.append(row, durable => this.fold(durable)); }
  fold(row: EventRow): void {
    const key = row.eventId;
    const entry = this.entries.get(key) ?? { record: row, event: row.event, delivered: false };
    if (row.stage === "stored" && row.event?.account && !entry.account) {
      entry.account = row.event.account;
      this.receipts.add(entry.account, key);
    }
    entry.record = row;
    if (row.event) entry.event = row.event;
    if (row.stage === "delivered") entry.delivered = true;
    if (row.reply) entry.reply = row.reply;
    this.entries.set(key, entry);
    if (!entry.delivered || (entry.reply && !entry.reply.notified)) this.pending.add(key);
    else this.pending.delete(key);
    // Keep just the dedup/reply address index for delivered events; pending payloads survive retries.
    if (entry.delivered) entry.event = undefined;
  }
  row(entry: EventEntry, stage: EventRow["stage"], reply?: StoredReply): EventRow {
    const { event: _payload, reply: _reply, error: _error, ...base } = entry.record;
    return { ...base, stage, ...(reply ? { reply, ...(reply.error ? { error: reply.error } : {}) } : {}) };
  }
  close(): Promise<void> { return this.store.close(); }
}
