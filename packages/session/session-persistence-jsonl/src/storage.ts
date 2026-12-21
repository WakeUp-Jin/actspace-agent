import { JsonlEventHistory } from "./event-history.js";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homePath } from "@actspace/shared";
import { SessionError, SessionEventValidator, codecReadsHistory, validateSessionHeader, type EventCodecRegistry, type SessionHeaderV1 } from "@actspace/session-journal";
import type { SessionStorage, SessionStorageHandle, SessionStorageRefresh, SessionStorageSnapshot } from "@actspace/session-storage";
import { endsWithLineFeed, fingerprintJsonlSession, readJsonlSession, refreshJsonlSession, resumeFingerprint, type JournalResume, type SessionInspection } from "./jsonl-reader.js";
import { JsonlSessionWriter, type JsonlWriterHooks } from "./jsonl-writer.js";
import { derivedPath, sessionFileLayout } from "./layout.js";
import { retireJsonlSession, rewriteJsonlPrefix } from "./rewind.js";
import { JsonlQueryReader } from "./query-reader.js";
import { queryStamp } from "./query-stamp.js";
import { repairTornJsonlSession } from "./repair.js";
import { SessionWriterLease, type AcquireWriterLeaseOptions } from "./writer-lease.js";

export interface JsonlStorageOptions {
  readonly dataRoot: string;
  readonly runtimeId: string;
  readonly registry: EventCodecRegistry;
  readonly writerHooks?: JsonlWriterHooks;
  readonly lease?: Pick<AcquireWriterLeaseOptions, "heartbeatMs" | "now" | "isProcessAlive" | "pid">;
}

/** Physical backend; file layout, fsync and cross-process writer ownership stay here. */
export class JsonlSessionStorage implements SessionStorage {
  readonly identity = Symbol("jsonl-session-storage");
  readonly #handles = new Set<SessionStorageHandle>();
  readonly #prepareDiscard = new WeakMap<SessionStorageHandle, () => Promise<void>>();
  #closed = false;
  #queryReader?: JsonlQueryReader;
  readonly #queryProofs = new Map<string, { idle(): Promise<void>; stamp?: string; token: string; owned(): Promise<void> }>();
  async querySources(sessionIds: readonly string[]) {
    this.#assertOpen();
    await Promise.all(sessionIds.map(id => this.#queryProofs.get(id)?.idle()));
    const sources = await (this.#queryReader ??= new JsonlQueryReader()).sources(sessionIds.map(sessionId => ({ sessionId, path: this.journalPath(sessionId) })));
    return Promise.all(sources.map(source => this.#withQueryProof(source)));
  }
  async querySource(sessionId: string) {
    this.#assertOpen();
    await this.#queryProofs.get(sessionId)?.idle();
    return this.#withQueryProof(await (this.#queryReader ??= new JsonlQueryReader()).source(this.journalPath(sessionId), sessionId));
  }
  async #withQueryProof(source: import("@actspace/session-storage").SessionQuerySource) {
    const proof = this.#queryProofs.get(source.header.sessionId);
    if (!proof?.stamp || proof.stamp !== source.stamp) return source;
    await proof.owned();
    return { ...source, appendOnlyToken: proof.token };
  }
  readEventBatch(sessionId: string, input: import("@actspace/session-storage").SessionEventBatchInput) {
    this.#assertOpen();
    return (this.#queryReader ??= new JsonlQueryReader()).read(this.journalPath(sessionId), sessionId, input);
  }
  readonly #opening = new Set<Promise<SessionStorageHandle>>();
  constructor(readonly options: JsonlStorageOptions) {}
  journalPath(sessionId: string): string { return sessionFileLayout(this.options.dataRoot, sessionId).journalPath; }

  async inspect(sessionId: string): Promise<SessionStorageSnapshot> {
    this.#assertOpen();
    return this.#fullInspect(sessionId);
  }

  /** Append-only fast path for snapshot caches: an unchanged file costs one bounded tail read, a grown file reads only its new bytes. */
  async refresh(sessionId: string, base: SessionStorageSnapshot): Promise<SessionStorageRefresh> {
    this.#assertOpen();
    const resume = this.#resumes.get(base);
    if (resume !== undefined) {
      // Single use: the advanced hash/validator must never be shared with another refresh of the same base.
      this.#resumes.delete(base);
      const result = await refreshJsonlSession(this.journalPath(sessionId), resume);
      if (result.kind === "unchanged") { this.#resumes.set(base, resume); return { kind: "unchanged", snapshot: base }; }
      if (result.kind === "appended") return { kind: "appended", snapshot: this.#snapshot(result.inspection, result.resume), fromEvent: result.fromEvent };
    }
    return { kind: "replaced", snapshot: await this.#fullInspect(sessionId) };
  }

  async #fullInspect(sessionId: string): Promise<SessionStorageSnapshot> {
    const { inspection, resume } = await readJsonlSession(sessionFileLayout(this.options.dataRoot, sessionId).journalPath, this.options.registry, sessionId);
    return this.#snapshot(inspection, resume);
  }

  /** Resume state is keyed by the snapshot object, so it lives exactly as long as a caller retains that snapshot. */
  readonly #resumes = new WeakMap<SessionStorageSnapshot, JournalResume>();
  #snapshot(inspection: SessionInspection, resume: JournalResume | null): SessionStorageSnapshot {
    const complete = inspection.tornTail === null && inspection.validation !== null;
    const snapshot: SessionStorageSnapshot = Object.freeze({ header: inspection.header, events: inspection.events,
      revision: inspection.contentDigest,
      integrity: complete ? "complete" as const : "repair-required" as const,
      ...(!complete ? { problem: inspection.diagnostics.map(item => item.message).join("; ") } : {}),
      ...(inspection.bytes !== undefined ? { bytes: inspection.bytes } : {}),
      ...(complete ? { validated: Object.freeze({ codecDigest: this.options.registry.digest, accessState: inspection.accessState, result: inspection.validation }) } : {}),
      ...(resume !== null && complete ? { fingerprint: resumeFingerprint(resume) } : {}),
    });
    if (resume !== null && complete) this.#resumes.set(snapshot, resume);
    return snapshot;
  }

  /** One stat and one read of the last bytes, whatever the Journal's size. */
  async fingerprint(sessionId: string): Promise<string | null> {
    this.#assertOpen();
    const proof = this.#queryProofs.get(sessionId);
    await proof?.idle();
    const found = await fingerprintJsonlSession(this.journalPath(sessionId));
    // With a writer open here, only the version that writer left counts; anything else was changed behind it.
    if (found === null || (proof !== undefined && proof.stamp !== found.stamp)) return null;
    return found.fingerprint;
  }

  /** Derived data lives under `cache/`: deleting that directory loses nothing a Journal cannot give back. */
  async readDerived(name: string): Promise<string | null> {
    this.#assertOpen();
    return readFile(derivedPath(this.options.dataRoot, name), "utf8").catch(() => null);
  }
  async writeDerived(name: string, content: string): Promise<void> {
    this.#assertOpen();
    const path = derivedPath(this.options.dataRoot, name);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(temporary, content, { mode: 0o600 });
      // No fsync: after a crash a damaged file reads as absent and the consumer derives it again.
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
  }

  async listSessionIds(): Promise<readonly string[]> {
    this.#assertOpen();
    const root = homePath(this.options.dataRoot, "sessions");
    // Listing must not create the directory: a run that never persists a Session leaves the data dir without `sessions/`.
    const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    return entries.filter(item => item.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.name)).map(item => item.name).sort();
  }

  create(header: SessionHeaderV1): Promise<SessionStorageHandle> {
    return this.#track(() => this.#create(header));
  }
  async #create(header: SessionHeaderV1): Promise<SessionStorageHandle> {
    this.#assertOpen(); validateSessionHeader(header);
    const layout = sessionFileLayout(this.options.dataRoot, header.sessionId);
    const lease = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: header.sessionId, runtimeId: this.options.runtimeId, ...this.options.lease });
    let writer: JsonlSessionWriter | undefined;
    try {
      writer = await JsonlSessionWriter.create(layout.journalPath, header, this.options.writerHooks);
      return this.#handle(await this.inspect(header.sessionId), "write", writer, lease, queryStamp(await stat(layout.journalPath)));
    } catch (error) {
      const cleanup = await Promise.allSettled([writer?.close(), lease.dispose()]);
      throwWithCleanup(error, cleanup);
    }
  }

  open(sessionId: string, access: "read" | "write"): Promise<SessionStorageHandle> {
    return this.#track(() => this.#open(sessionId, access));
  }
  async #open(sessionId: string, access: "read" | "write"): Promise<SessionStorageHandle> {
    this.#assertOpen();
    // Acquire before inspection so a previous writer cannot append between replay and open.
    const layout = sessionFileLayout(this.options.dataRoot, sessionId);
    // Repair takes its own lease and verifies the digest. Inspect under our lease afterwards.
    // A Journal that ends in a complete line has no torn tail to repair, so it is not read here at all.
    if (access === "write" && !await endsWithLineFeed(layout.journalPath)) {
      const { inspection } = await readJsonlSession(layout.journalPath, this.options.registry, sessionId);
      if (inspection.tornTail && inspection.validation && inspection.header) {
        await repairTornJsonlSession({ inspection, registry: this.options.registry, runtimeId: this.options.runtimeId });
      }
    }
    const lease = access === "write" ? await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId, runtimeId: this.options.runtimeId, ...this.options.lease }) : undefined;
    let writer: JsonlSessionWriter | undefined;
    try {
      this.#assertOpen();
      // The one read of the Journal: it also yields the history's byte index and serves the handle's first `read()`.
      const { inspection, resume, recordEnds } = await readJsonlSession(layout.journalPath, this.options.registry, sessionId, { recordEnds: true });
      const snapshot = this.#snapshot(inspection, resume);
      if (snapshot.header === null || snapshot.integrity !== "complete") throw new SessionError("SESSION_CORRUPT", snapshot.problem ?? "Session requires repair.");
      if (access === "write") writer = await JsonlSessionWriter.open(layout.journalPath, this.options.writerHooks);
      return this.#handle(snapshot, access, writer, lease, writer ? queryStamp(await stat(layout.journalPath)) : undefined, recordEnds);
    } catch (error) { throwWithCleanup(error, await Promise.allSettled([writer?.close(), lease?.dispose()])); }
  }

  async discard(handle: SessionStorageHandle): Promise<void> {
    if (!this.#handles.has(handle) || handle.access !== "write") throw new Error("Cannot discard a session without its writer.");
    if (process.platform === "win32") await this.#prepareDiscard.get(handle)!();
    await handle.assertOwned();
    const layout = sessionFileLayout(this.options.dataRoot, handle.header.sessionId);
    const retired = join(layout.root, `.discard-${randomUUID()}`);
    // Rename while owned. A later creator at the original ID cannot be removed by cleanup.
    await rename(layout.sessionDir, retired);
    try { await handle.close(); } finally { await rm(retired, { recursive: true, force: true }); }
  }

  /** The Session must be closed in this process; the writer lease rejects any other holder. */
  async rewritePrefix(sessionId: string, input: import("@actspace/session-storage").SessionPrefixRewrite): Promise<{ readonly archive: string }> {
    this.#assertOpen();
    this.#assertNoHandle(sessionId);
    return rewriteJsonlPrefix(this.options, sessionId, input);
  }

  async retireInto(sessionId: string, parentSessionId: string, label: string): Promise<void> {
    this.#assertOpen();
    this.#assertNoHandle(sessionId);
    await retireJsonlSession(this.options, sessionId, parentSessionId, label);
  }

  #assertNoHandle(sessionId: string): void {
    if ([...this.#handles].some(handle => handle.header.sessionId === sessionId)) throw new SessionError("SESSION_WRITER_LOCKED", `Session ${sessionId} is still open in this process.`);
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#queryReader?.close();
    await Promise.allSettled([...this.#opening]);
    const results = await Promise.allSettled([...this.#handles].map(handle => handle.close()));
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map(r => r.reason), "Failed to close session storage.");
  }

  #track(open: () => Promise<SessionStorageHandle>): Promise<SessionStorageHandle> {
    // Register before acquisition starts, so provider close joins provisional ownership.
    const pending = Promise.resolve().then(open);
    this.#opening.add(pending);
    void pending.then(() => this.#opening.delete(pending), () => this.#opening.delete(pending));
    return pending;
  }

  #assertOpen(): void { if (this.#closed) throw new SessionError("SESSION_CLOSED", "Storage is closed."); }

  #handle(snapshot: SessionStorageSnapshot, access: "read" | "write", writer?: JsonlSessionWriter, lease?: SessionWriterLease, initialStamp?: string, recordEnds?: number[]): SessionStorageHandle {
    this.#assertOpen();
    if (!snapshot.header) throw new SessionError("SESSION_CORRUPT", "Missing session header.");
    const header = snapshot.header;
    const validator = new SessionEventValidator(this.options.registry);
    validator.append(snapshot.events);
    const history = new JsonlEventHistory(this.journalPath(header.sessionId), snapshot.events.length, recordEnds);
    let lastSeq = snapshot.events.at(-1)?.seq ?? -1;
    // A writer was just read under its own lease, so its first `read()` gets that snapshot instead of reading the file again.
    let opened = access === "write" ? snapshot : undefined;
    // Release event bodies after validation. Explicit reads reload the authoritative file.
    snapshot = { ...snapshot, events: [] };
    let closed = false; let blocked = false;
    let mutation = Promise.resolve(); let closing: Promise<void> | undefined;
    const assertOpen = () => { if (closed) throw new SessionError("SESSION_CLOSED", "Storage handle is closed."); };
    const assertOwned = async () => { assertOpen(); if (access !== "write") throw new SessionError("SESSION_BROWSE_ONLY", "Read-only storage handle."); await lease!.assertOwned(); };
    const serialize = (operation: () => Promise<void>) => { const job = mutation.then(operation); mutation = job.catch(() => undefined); return job; };
    const proof = { idle: () => mutation, stamp: initialStamp, token: randomUUID(), owned: assertOwned };
    if (writer) this.#queryProofs.set(header.sessionId, proof);
    const handle: SessionStorageHandle = {
      header, access, history,
      read: async () => {
        await mutation; assertOpen();
        if (opened) { const first = opened; opened = undefined; return first; }
        const read = await this.inspect(header.sessionId);
        if (read.integrity !== "complete") throw new SessionError("SESSION_CORRUPT", read.problem ?? "Session requires repair.");
        if (access === "read") {
          // The reader's view is a prefix; the fingerprint names the whole file.
          const { fingerprint: _whole, ...prefix } = read;
          return { ...prefix, events: read.events.slice(0, lastSeq + 1), revision: snapshot.revision };
        }
        return read;
      },
      assertOwned,
      append: events => {
        opened = undefined;
        const copied = structuredClone(events);
        return serialize(async () => {
          await assertOwned(); if (blocked) throw new SessionError("SESSION_DURABILITY_FAILED", "Storage writer is blocked.");
          const needsHistory = copied.some(event => codecReadsHistory(this.options.registry.get(event.type)));
          const previous = needsHistory ? (await this.inspect(header.sessionId)).events : [];
          const before = queryStamp(await stat(writer!.journalPath));
          if (before !== proof.stamp) { blocked = true; proof.stamp = undefined; throw new SessionError("SESSION_CORRUPT", "Journal changed outside its owned writer."); }
          validator.append(copied, () => previous);
          try {
            await writer!.append(copied);
            if (proof.stamp) proof.stamp = queryStamp(await stat(writer!.journalPath));
            history.appended(copied);
            lastSeq = copied.at(-1)?.seq ?? lastSeq;
          }
          catch (error) { blocked = true; proof.stamp = undefined; throw error; }
        });
      },
      flush: () => serialize(async () => { await assertOwned(); if (blocked) throw new SessionError("SESSION_DURABILITY_FAILED", "Storage writer is blocked."); }),
      close: () => closing ??= serialize(async () => {
        closed = true; opened = undefined;
        const results = await Promise.allSettled([Promise.resolve().then(() => history.close()), writer?.close(), lease?.dispose()]);
        this.#handles.delete(handle);
        if (this.#queryProofs.get(handle.header.sessionId) === proof) this.#queryProofs.delete(handle.header.sessionId);
        const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failures.length) throw new AggregateError(failures.map(r => r.reason), "Storage handle cleanup failed.");
      }),
    };
    if (writer && process.platform === "win32") {
      // Windows cannot move a directory containing open files. Drain queued writes
      // and close the journal, but retain the lease until the rename completes.
      this.#prepareDiscard.set(handle, () => serialize(async () => {
        await assertOwned();
        blocked = true;
        await writer.close();
        history.close();
      }));
    }
    this.#handles.add(handle); return handle;
  }
}

function throwWithCleanup(error: unknown, results: PromiseSettledResult<unknown>[]): never {
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failures.length) throw new AggregateError([error, ...failures.map(r => r.reason)], "Storage operation and cleanup failed.");
  throw error;
}
