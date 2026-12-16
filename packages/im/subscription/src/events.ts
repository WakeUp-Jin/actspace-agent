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
  event?: ExternalEvent;
  delivered: boolean;
  reply?: StoredReply;
};

/** One replay on open; thereafter O(1) lookup/append. No event journal reads on receive/reply. */
export class SpaceEvents {
  readonly entries = new Map<string, EventEntry>();
  readonly pending = new Set<string>();
  readonly store: AppendOnlyJsonl<EventRow>;
  constructor(root: string, spaceId: string) {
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
