import { createHash } from "node:crypto";
import { AppendOnlyJsonl } from "@actspace/append-store";
import { SessionWriterLease } from "@actspace/session-persistence-jsonl";
import { canonical } from "@actspace/composition";
import { HarnessControlError, type SelectionRecord } from "./contracts.js";
export const selectionHash = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

const STORE_ERROR_CODES = { locked: "STORE_LOCKED", recovery: "RECOVERY_BLOCKED", durability: "DURABILITY_BLOCKED" } as const;

/** The append log is authoritative. Never acknowledge a mutation before fsync. The log itself is an `AppendOnlyJsonl`; this class folds the records and validates revisions. */
export class SelectionStore {
  readonly records: SelectionRecord[] = [];
  readonly #log: AppendOnlyJsonl<SelectionRecord>;
  constructor(readonly root: string, readonly runtimeId: string) {
    this.#log = new AppendOnlyJsonl<SelectionRecord>({
      root,
      fileName: "selections.jsonl",
      validate: record => this.#validate(record),
      migrate: raw => {
        const record = raw as SelectionRecord;
        if ((record as unknown as { schemaVersion: number }).schemaVersion !== 1) return { record, migrated: false };
        const old = raw as unknown as { harnessId: string; revision: number; executionDigest: string; requestDigest: string; timestamp: string };
        return { record: { schemaVersion: 2, harnessId: old.harnessId, revision: old.revision, executionDigest: old.executionDigest, source: old.requestDigest, timestamp: old.timestamp }, migrated: true };
      },
      acquireLease: sessionDir => SessionWriterLease.acquire({ sessionDir, sessionId: "harness-selections", runtimeId }),
      // Keep the user-facing lock message this store has always shown (recovery tooling matches on it).
      createError: (kind, message, cause) => new HarnessControlError(STORE_ERROR_CODES[kind], kind === "locked" ? "Harness selection store is owned by another Host" : message, { cause }),
    });
  }
  get failure(): unknown { return this.#log.failure; }
  async open(): Promise<void> { await this.#log.open(record => { this.records.push(record); }); }
  async assertOwned(): Promise<void> { await this.#log.assertOwned(); }
  async append(record: SelectionRecord): Promise<void> { await this.#log.append(record, appended => { this.records.push(structuredClone(appended)); }); }
  latest(id: string): SelectionRecord | undefined { return [...this.records].reverse().find(r => r.harnessId === id); }
  async close(): Promise<void> { await this.#log.close(); }
  #validate(record: SelectionRecord): void {
    const previous = this.latest(record.harnessId)?.revision ?? 0;
    if (record.schemaVersion !== 2 || !record.harnessId || !record.executionDigest || !record.source || !Number.isFinite(Date.parse(record.timestamp)) || !Number.isSafeInteger(record.revision) || record.revision !== previous + 1) throw new HarnessControlError("RECOVERY_BLOCKED", "Malformed selection record");
  }
}
