import type { RuntimeGlobalSessionSummary } from "@actspace/shared/runtime-v2";
import type { SessionStorage } from "@actspace/session-storage";

const NAME = "session-summaries";
const FORMAT = 1;

type Entry = { readonly fingerprint: string; readonly summary: RuntimeGlobalSessionSummary };
type Capable = SessionStorage & Required<Pick<SessionStorage, "fingerprint" | "readDerived" | "writeDerived">>;

/**
 * Session summaries kept across runs, so the first list after a start does not fold every Journal again.
 * A summary is paired with the fingerprint of the Journal version it was folded from and is handed back only
 * while the backend still reports that fingerprint. Nothing here is a source of truth: a summary that is missing,
 * unreadable, folded under another `key` or older than its Journal is folded again from the Journal.
 */
export class SessionSummaryStore {
  readonly #entries = new Map<string, Entry>();
  #loading: Promise<void> | undefined;
  #saving: Promise<void> = Promise.resolve();
  #dirty = false;

  private constructor(private readonly storage: Capable, private readonly key: () => string) {}

  /**
   * `key` names everything besides the Journal that decides a summary (which events are understood, how they are folded);
   * summaries kept under another key are ignored. Undefined when the backend cannot name Journal versions or keep
   * derived data: the caller then folds every Journal, as it always could.
   */
  static for(storage: SessionStorage, key: () => string): SessionSummaryStore | undefined {
    return storage.fingerprint && storage.readDerived && storage.writeDerived ? new SessionSummaryStore(storage as Capable, key) : undefined;
  }

  /** Keep `summary` for as long as the Journal stays at `fingerprint`. The caller vouches that the two describe the same events. */
  record(fingerprint: string, summary: RuntimeGlobalSessionSummary): void {
    if (this.#entries.get(summary.sessionId)?.fingerprint === fingerprint) return;
    this.#entries.set(summary.sessionId, { fingerprint, summary });
    this.#dirty = true;
  }

  /**
   * Pair a summary with the Journal version that is on disk now. `summary` runs once that version is known and
   * answers undefined when what it would summarize is no longer what was written.
   */
  async recordWritten(sessionId: string, summary: () => RuntimeGlobalSessionSummary | undefined): Promise<void> {
    const fingerprint = await this.storage.fingerprint(sessionId).catch(() => null);
    const written = fingerprint === null ? undefined : summary();
    if (written !== undefined) this.record(fingerprint!, written);
  }

  /** The kept summary, if the Journal is still the version it was folded from. One bounded backend check, no Journal read. */
  async current(sessionId: string): Promise<RuntimeGlobalSessionSummary | undefined> {
    await this.#load();
    const entry = this.#entries.get(sessionId);
    if (entry === undefined) return undefined;
    if (await this.storage.fingerprint(sessionId).catch(() => null) === entry.fingerprint) return entry.summary;
    if (this.#entries.get(sessionId) === entry) { this.#entries.delete(sessionId); this.#dirty = true; }
    return undefined;
  }

  /** Forget every Session that is not in `sessionIds`. */
  retain(sessionIds: readonly string[]): void {
    const existing = new Set(sessionIds);
    for (const sessionId of this.#entries.keys()) {
      if (!existing.has(sessionId)) { this.#entries.delete(sessionId); this.#dirty = true; }
    }
  }

  /** Write the summaries out if any changed. Never rejects: losing them only costs the next run a fold. */
  save(): Promise<void> {
    this.#saving = this.#saving.then(async () => {
      if (!this.#dirty) return;
      try {
        // A run that never listed Sessions holds only the ones it read or closed; what earlier runs kept stays.
        await this.#load();
        this.#dirty = false;
        await this.storage.writeDerived(NAME, JSON.stringify({ version: FORMAT, key: this.key(), sessions: [...this.#entries.values()] }));
      } catch { this.#dirty = true; }
    });
    return this.#saving;
  }

  /** Summaries recorded in this run win over what an earlier run kept: they are newer. */
  #load(): Promise<void> {
    return this.#loading ??= (async () => {
      try {
        const text = await this.storage.readDerived(NAME);
        const kept = text === null ? null : JSON.parse(text) as { version?: unknown; key?: unknown; sessions?: unknown };
        if (kept?.version !== FORMAT || kept.key !== this.key() || !Array.isArray(kept.sessions)) return;
        for (const entry of kept.sessions as Partial<Entry>[]) {
          const sessionId = entry?.summary?.sessionId;
          if (typeof sessionId !== "string" || typeof entry.fingerprint !== "string" || this.#entries.has(sessionId)) continue;
          this.#entries.set(sessionId, entry as Entry);
        }
      } catch { /* an unreadable copy is the same as none */ }
    })();
  }
}
