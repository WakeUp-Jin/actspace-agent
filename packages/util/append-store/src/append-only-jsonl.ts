import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonical } from "@actspace/composition";

/** One line of the log: `{seq, record, checksum}`. `seq` starts at 1 and has no gaps. */
export type AppendRow<T> = { readonly seq: number; readonly record: T; readonly checksum: string };

export type AppendStoreFailureKind = "locked" | "recovery" | "durability";

/** Optional single-writer guard (for example a session writer lease). */
export type AppendLease = {
  assertOwned(): Promise<void>;
  dispose(): Promise<void>;
};

export type AppendOnlyJsonlOptions<T> = {
  /** Directory that holds the log file (created when missing). */
  readonly root: string;
  /** Log file name inside `root`, for example `selections.jsonl`. */
  readonly fileName: string;
  /**
   * Checked before a record is replayed or appended; throw to reject it. The caller folds its own state
   * (`onRecord` runs after `validate`), so `validate` can compare against what was folded so far.
   */
  readonly validate?: (record: T, seq: number) => void;
  /** Rewrites a row read from an older log. `migrated: true` makes `open` rewrite the whole file atomically. */
  readonly migrate?: (raw: unknown) => { readonly record: T; readonly migrated: boolean };
  /** Optional lease taken on `open`. Without it the caller guarantees that only one writer owns the file. */
  readonly acquireLease?: (root: string) => Promise<AppendLease>;
  /** Builds the error thrown for a failure. Default: a plain `Error`. */
  readonly createError?: (kind: AppendStoreFailureKind, message: string, cause: unknown) => Error;
  /** fsync the file and its directory after each append. Default `true`; only tests switch it off. */
  readonly sync?: boolean;
};

export function appendRowChecksum(seq: number, record: unknown): string {
  return createHash("sha256").update(canonical({ seq, record })).digest("hex");
}

/**
 * Append-only JSONL log with sequence numbers and checksums. Writes are queued inside the service
 * (one at a time); a partial tail line is saved to `recovery/` and cut off on `open`. The current state is
 * folded by the caller from `onRecord`. Only one in-process service may write a given file.
 * A failed write or lost lease makes the store sticky-failed: every later call rethrows the failure.
 */
export class AppendOnlyJsonl<T> {
  #lease?: AppendLease;
  #failure?: Error;
  #tail: Promise<unknown> = Promise.resolve();
  #count = 0;
  #opened = false;
  constructor(private readonly options: AppendOnlyJsonlOptions<T>) {}

  get path(): string { return join(this.options.root, this.options.fileName); }
  /** Number of rows in the log (also the last `seq`). */
  get count(): number { return this.#count; }
  get failure(): Error | undefined { return this.#failure; }

  /** Replays the log into `onRecord` in order. A missing file is an empty log. */
  async open(onRecord?: (record: T, seq: number) => void): Promise<void> {
    const { root } = this.options;
    await mkdir(root, { recursive: true });
    await syncDirectory(dirname(root));
    if (this.options.acquireLease) {
      try { this.#lease = await this.options.acquireLease(root); }
      catch (cause) { throw this.#error("locked", "Append store is owned by another writer", cause); }
    }
    try {
      let bytes: string;
      try { bytes = await readFile(this.path, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.#opened = true; return; }
        throw error;
      }
      const completeEnd = bytes.lastIndexOf("\n") + 1;
      const complete = bytes.slice(0, completeEnd);
      const records: T[] = [];
      let migrated = false;
      for (const line of complete.length ? complete.slice(0, -1).split("\n") : []) {
        const row = JSON.parse(line) as AppendRow<unknown>;
        if (row.seq !== records.length + 1 || row.checksum !== appendRowChecksum(row.seq, row.record)) throw new Error("Append store checksum or sequence mismatch");
        let record = row.record as T;
        if (this.options.migrate) {
          const result = this.options.migrate(row.record);
          record = result.record;
          migrated ||= result.migrated;
        }
        this.options.validate?.(record, row.seq);
        records.push(record);
        this.#count = row.seq;
        onRecord?.(record, row.seq);
      }
      if (completeEnd !== bytes.length) {
        const recovery = join(root, "recovery");
        await mkdir(recovery, { recursive: true });
        const evidence = await open(join(recovery, `partial-${randomUUID()}.jsonl`), "wx", 0o600);
        try { await evidence.writeFile(bytes); await evidence.sync(); } finally { await evidence.close(); }
        await syncDirectory(recovery);
        await syncDirectory(root);
        const file = await open(this.path, "r+");
        try { await file.truncate(Buffer.byteLength(complete)); await file.sync(); } finally { await file.close(); }
      }
      if (migrated) {
        const converted = records.map((record, i) => JSON.stringify({ seq: i + 1, record, checksum: appendRowChecksum(i + 1, record) })).join("\n") + "\n";
        const temp = `${this.path}.migrating`;
        await writeFile(temp, converted, { mode: 0o600 });
        const file = await open(temp, "r+"); try { await file.sync(); } finally { await file.close(); }
        await rename(temp, this.path);
        await syncDirectory(root);
      }
      this.#opened = true;
    } catch (cause) { this.#failure = this.#error("recovery", "Append store log cannot be recovered", cause); throw this.#failure; }
  }

  /** Throws the sticky failure, or marks the store failed when the lease is lost or the store is closed. */
  async assertOwned(): Promise<void> {
    if (this.#failure) throw this.#failure;
    try {
      if (!this.#opened) throw new Error("Store is not open");
      await this.#lease?.assertOwned();
    } catch (cause) { this.#failure = this.#error("durability", "Append store ownership lost", cause); throw this.#failure; }
  }

  /**
   * Validates, writes and (unless `sync: false`) fsyncs one row. Calls are queued, so rows keep the call order.
   * `onAppended` runs after the row is durable (fold the in-memory state there). Resolves to the row's `seq`.
   */
  append(record: T, onAppended?: (record: T, seq: number) => void): Promise<number> {
    const next = this.#tail.then(async () => {
      await this.assertOwned();
      const seq = this.#count + 1;
      this.options.validate?.(record, seq);
      const row: AppendRow<T> = { seq, record, checksum: appendRowChecksum(seq, record) };
      try {
        const file = await open(this.path, "a", 0o600);
        try {
          await file.writeFile(JSON.stringify(row) + "\n");
          if (this.options.sync !== false) await file.sync();
        } finally { await file.close(); }
        if (this.options.sync !== false) await syncDirectory(this.options.root);
        await this.assertOwned();
        this.#count = seq;
        onAppended?.(record, seq);
        return seq;
      } catch (cause) {
        if (cause === this.#failure) throw cause;
        this.#failure = this.#error("durability", "Append store write failed", cause);
        throw this.#failure;
      }
    });
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    await this.#tail;
    await this.#lease?.dispose();
    this.#lease = undefined;
    this.#opened = false;
  }

  #error(kind: AppendStoreFailureKind, message: string, cause: unknown): Error {
    return this.options.createError?.(kind, message, cause) ?? new Error(message, { cause });
  }
}

async function syncDirectory(path: string): Promise<void> {
  // Windows cannot fsync directory handles. File sync remains mandatory.
  if (process.platform === "win32") return;
  const directory = await open(path, "r");
  try { await directory.sync(); } finally { await directory.close(); }
}
