import { randomUUID } from "node:crypto";
import { scopeContext, type AgentScope } from "@actspace/scope";
import type { CordisContext, HarnessMountObserver } from "@actspace/cordis-adapter";
import { mountHarness, type HarnessMount, type HarnessMountRequest } from "./harness-mount.js";

export type HarnessErrorCode = "CLOSED" | "NO_CURRENT" | "BASELINE_CONFLICT" | "INVALID_CANDIDATE" | "PREPARE_FAILED";
export class HarnessError extends Error {
  constructor(readonly code: HarnessErrorCode, readonly harnessId: string, message: string, options?: ErrorOptions) { super(message, options); this.name = "HarnessError"; }
}
export interface HarnessCandidate {
  readonly harnessId: string;
  readonly generationId: string;
  readonly expectedRevision: number;
  readonly executionDigest: string;
}
export interface HarnessLease {
  readonly commit?: string;
  readonly harnessId: string;
  readonly generationId: string;
  readonly revision: number;
  readonly executionDigest: string;
  readonly scope: AgentScope;
  readonly context: CordisContext;
  getService<T>(name: string): T | undefined;
  release(): Promise<void>;
}
/** Optional per-mount observation (e.g. Harness statistics); the manager only reports the mount's lifecycle to it. */
export interface HarnessMountObservation {
  readonly observer: HarnessMountObserver;
  /** The mount was selected under this revision. */
  activated(revision: number, inventory?: readonly { readonly id: string; readonly origin?: string; readonly provides: readonly string[] }[]): void;
  /** Preparation failed after the observer saw some plugins. */
  failed(): void;
  /** The mount was thrown away without being selected. */
  discarded(): void;
}
export type HarnessMountObservationFactory = (identity: { readonly harnessId: string; readonly expectedRevision: number }) => HarnessMountObservation;
type Generation = {
  candidate: HarnessCandidate; mount: HarnessMount;
  state: "ready" | "current" | "retired" | "disposed" | "cleanup-failed";
  users: number; cleanup?: Promise<void>; error?: unknown; observation?: HarnessMountObservation;
};

/** Selection and ownership only: task admission, cancellation and persistence belong to the caller. */
export class HarnessGenerations {
  readonly #records = new Set<Generation>();
  readonly #ownedRecords = new WeakMap<HarnessCandidate, Generation>();
  readonly #current = new Map<string, { record: Generation; revision: number }>();
  readonly #preparing = new Set<Promise<HarnessCandidate>>();
  #closed = false;
  #closing?: Promise<void>;
  readonly #waiters = new Set<() => void>();
  constructor(private readonly parent: CordisContext, private readonly options: { readonly onIdle?: (harnessId: string) => void; readonly observe?: HarnessMountObservationFactory } = {}) {}

  prepare(harnessId: string, expectedRevision: number, request: HarnessMountRequest): Promise<HarnessCandidate> {
    this.#assertOpen(harnessId);
    if (!harnessId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new HarnessError("INVALID_CANDIDATE", harnessId, "Invalid Harness identity or revision");
    const promise = (async () => {
      let mount: HarnessMount;
      const observation = this.#observe(harnessId, expectedRevision);
      try { mount = await mountHarness(this.parent, request, observation?.observer); }
      catch (cause) { try { observation?.failed(); } catch { /* statistics never affect preparation */ } throw new HarnessError("PREPARE_FAILED", harnessId, `Harness preparation failed: ${harnessId}`, { cause }); }
      const candidate = Object.freeze({ harnessId, expectedRevision, generationId: randomUUID(), executionDigest: mount.executionDigest });
      const record: Generation = { candidate, mount, state: "ready", users: 0, ...(observation ? { observation } : {}) };
      this.#records.add(record);
      this.#ownedRecords.set(candidate, record);
      if (this.#closed) {
        record.state = "retired";
        try { await this.#collect(record); }
        catch (cause) { throw new HarnessError("CLOSED", harnessId, "Harness closed during preparation; cleanup failed", { cause }); }
        throw new HarnessError("CLOSED", harnessId, "Harness closed during preparation");
      }
      return candidate;
    })();
    this.#preparing.add(promise);
    void promise.then(() => { this.#preparing.delete(promise); this.#notify(); }, () => { this.#preparing.delete(promise); this.#notify(); });
    return promise;
  }

  /** Restore durable selection before admitting any leases. */
  restore(candidate: HarnessCandidate, revision: number): void {
    this.#assertOpen(candidate.harnessId);
    const record = this.#owned(candidate);
    if (this.#current.has(candidate.harnessId) || record.state !== "ready" || !Number.isSafeInteger(revision) || revision < 1) throw new HarnessError("INVALID_CANDIDATE", candidate.harnessId, "Invalid restored selection");
    record.state = "current";
    this.#current.set(candidate.harnessId, { record, revision });
    this.#observed(record, revision);
  }

  /**
   * Changes the current generation of `harnessId` to `request` without a new generation: the
   * generation id stays, leases already held see the changed entries, and the revision moves on by
   * one. `expectedRevision` must be the current revision. On failure the generation keeps its
   * previous entries and digest.
   */
  async replaceInPlace(harnessId: string, expectedRevision: number, request: HarnessMountRequest): Promise<{ readonly revision: number; readonly generationId: string; readonly executionDigest: string }> {
    this.#assertOpen(harnessId);
    const current = this.#current.get(harnessId);
    if (!current) throw new HarnessError("NO_CURRENT", harnessId, "No active Harness composition");
    if (current.revision !== expectedRevision) throw new HarnessError("BASELINE_CONFLICT", harnessId, "Harness baseline changed; read the current revision and try again");
    const { record } = current;
    try { await record.mount.update(request); }
    catch (cause) { throw new HarnessError("PREPARE_FAILED", harnessId, `Harness in-place update failed: ${harnessId}`, { cause }); }
    if (this.#current.get(harnessId)?.record !== record) throw new HarnessError("BASELINE_CONFLICT", harnessId, "Harness changed during the in-place update");
    const revision = expectedRevision + 1;
    const candidate = Object.freeze({ harnessId, expectedRevision: expectedRevision, generationId: record.candidate.generationId, executionDigest: record.mount.executionDigest });
    record.candidate = candidate;
    this.#ownedRecords.set(candidate, record);
    this.#current.set(harnessId, { record, revision });
    this.#observed(record, revision);
    return Object.freeze({ revision, generationId: candidate.generationId, executionDigest: candidate.executionDigest });
  }

  acquire(harnessId: string, generationId?: string): HarnessLease {
    this.#assertOpen(harnessId);
    const pinned = generationId ? [...this.#records].find(r => r.candidate.harnessId === harnessId && r.candidate.generationId === generationId && (r.state === "current" || (r.state === "retired" && r.users > 0))) : undefined;
    const selection = generationId ? (pinned ? { record: pinned, revision: pinned.candidate.expectedRevision + 1 } : undefined) : this.#current.get(harnessId);
    if (!selection) throw new HarnessError("NO_CURRENT", harnessId, "No active Harness composition");
    const { record, revision } = selection;
    const scope = record.mount.scope.child(`lease:${randomUUID()}`);
    const context = scopeContext(record.mount.context, scope.scopeKey, scope.disposer);
    record.users++;
    let releasing: Promise<void> | undefined;
    return Object.freeze({ harnessId, generationId: record.candidate.generationId, executionDigest: record.candidate.executionDigest, revision, scope, context,
      getService: <T>(name: string): T | undefined => { scope.assertActive(); return record.mount.getService<T>(name); },
      release: () => releasing ??= (async () => {
        const errors: unknown[] = [];
        try { await scope.dispose(); } catch (error) { errors.push(error); }
        record.users--;
        if (record.users === 0 && !this.#closed) this.options.onIdle?.(harnessId);
        try { await this.#collect(record); } catch (error) { errors.push(error); }
        this.#notify();
        if (errors.length) throw new AggregateError(errors, "Harness lease cleanup failed");
      })(),
    });
  }

  users(harnessId = "main"): number { return this.#current.get(harnessId)?.record.users ?? 0; }
  running(harnessId = "main"): HarnessMountRequest | undefined { return this.#current.get(harnessId)?.record.mount.request; }

  identityForScope(scope: AgentScope): { harnessId: string; generationId: string } {
    scope.assertActive();
    for (let cursor: AgentScope | undefined = scope; cursor; cursor = cursor.parent) {
      const record = [...this.#records].find(r => r.mount.scope === cursor && r.users > 0 && (r.state === "current" || r.state === "retired"));
      if (record) return { harnessId: record.candidate.harnessId, generationId: record.candidate.generationId };
    }
    throw new Error("Parent scope has no live Harness lease");
  }

  /**
   * Takes the current generation of `harnessId` out of service and disposes it, so a later `prepare` +
   * `restore` can mount it again. Only a generation nobody holds can retire: with a live lease this
   * returns `false` and changes nothing. `false` also when `harnessId` has no current generation.
   */
  async retire(harnessId: string): Promise<boolean> {
    this.#assertOpen(harnessId);
    const current = this.#current.get(harnessId);
    if (!current || current.record.users > 0) return false;
    this.#current.delete(harnessId);
    current.record.state = "retired";
    await this.#collect(current.record);
    return true;
  }

  discard(candidate: HarnessCandidate): Promise<void> {
    const record = this.#owned(candidate);
    if (record.state === "current") throw new HarnessError("INVALID_CANDIDATE", candidate.harnessId, "Cannot discard a current composition");
    if (record.state === "ready") { record.state = "retired"; this.#discarded(record); }
    return this.#collect(record) ?? Promise.resolve();
  }

  inspect(): readonly { harnessId: string; generationId: string; state: Generation["state"]; users: number; error?: unknown }[] {
    return [...this.#records.values()].map(record => ({ harnessId: record.candidate.harnessId, generationId: record.candidate.generationId, state: record.state, users: record.users, ...(record.error === undefined ? {} : { error: record.error }) }));
  }

  /** Stop admission, then wait for holders; never cancels a task or forcibly releases its lease. */
  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    for (const record of this.#records.values()) if (record.state === "current" || record.state === "ready") { record.state = "retired"; void this.#collect(record); }
    this.#current.clear();
    return this.#closing = (async () => {
      await Promise.allSettled([...this.#preparing]);
      while ([...this.#records.values()].some(record => record.users > 0)) await new Promise<void>(resolve => this.#waiters.add(resolve));
      await Promise.allSettled([...this.#records.values()].map(record => this.#collect(record)));
      const errors = [...this.#records.values()].filter(record => record.state === "cleanup-failed").map(record => record.error);
      if (errors.length) throw new AggregateError(errors, "Harness manager cleanup failed");
    })();
  }
  #observe(harnessId: string, expectedRevision: number): HarnessMountObservation | undefined {
    try { return this.options.observe?.({ harnessId, expectedRevision }); } catch { return undefined; }
  }
  /** `harnessId@revision` pairs already reported as activated: a Harness unloaded when idle and loaded again under the same revision must not write its manifest rows a second time. */
  readonly #reported = new Set<string>();
  #observed(record: Generation, revision: number): void {
    if (record.observation === undefined) return;
    const key = `${record.candidate.harnessId}@${revision}`;
    if (this.#reported.has(key)) return;
    this.#reported.add(key);
    this.#report(record, revision);
  }
  #report(record: Generation, revision: number): void { try { record.observation?.activated(revision, record.mount.request.composition.entries.filter(entry => entry.enabled && entry.state !== "skipped").map(entry => {
    const source = record.mount.request.artifacts.get(entry.pluginId)?.manifest.plugin.source;
    return { id: entry.entryId, provides: entry.provides, origin: source?.reference.startsWith("evolution:") ? "evolved" : source?.kind === "builtin" ? "builtin" : "user" };
  })); } catch { /* statistics never affect selection */ } }
  #discarded(record: Generation): void { try { record.observation?.discarded(); } catch { /* ignored */ } }
  #collect(record: Generation): Promise<void> | undefined {
    if (record.cleanup) return record.cleanup;
    if (record.state !== "retired" || record.users !== 0) return;
    record.cleanup = Promise.resolve().then(() => record.mount.dispose());
    // Keep rejection observed even when activation triggers background collection.
    void record.cleanup.then(() => { record.state = "disposed"; this.#records.delete(record); this.#notify(); }, error => { record.state = "cleanup-failed"; record.error = error; this.#notify(); });
    return record.cleanup;
  }
  #owned(candidate: HarnessCandidate): Generation {
    const record = this.#ownedRecords.get(candidate);
    if (!record) throw new HarnessError("INVALID_CANDIDATE", candidate.harnessId, "Candidate belongs to another manager");
    return record;
  }
  #assertOpen(id: string): void { if (this.#closed) throw new HarnessError("CLOSED", id, "Harness manager is closed"); }
  #notify(): void { for (const wake of this.#waiters) wake(); this.#waiters.clear(); }
}
