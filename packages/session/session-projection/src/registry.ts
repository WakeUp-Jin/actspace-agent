import { createHash } from "node:crypto";
import { effectiveSessionEvents, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type {
  ProjectionChange,
  RuntimeJsonValue,
  RuntimeProjectionKey,
  SessionProjectionSnapshot,
} from "@actspace/shared/runtime-v2";

export type ProjectionDefinition<State, Value extends RuntimeJsonValue = RuntimeJsonValue> = {
  readonly key: RuntimeProjectionKey;
  readonly stateVersion: number;
  readonly init: () => State;
  readonly apply: (state: State, event: SessionEventEnvelopeV1) => State;
  /**
   * Optional: fold a run of events in one call. It must return what folding `apply` over `events` from `state`
   * returns, and throw where that fold would throw. The registry calls it where it replays events without
   * publishing the views in between (`sync`, `replayTail`, rebuilding on `register`), so a reducer whose `apply`
   * copies its whole state pays for one copy per run instead of one per event. Live appends still go through `apply`.
   */
  readonly applyMany?: (state: State, events: readonly SessionEventEnvelopeV1[]) => State;
  readonly view: (state: State) => Value;
};

export type ProjectionCheckpoint = {
  readonly throughJournalSeq: number;
  readonly pending: readonly SessionEventEnvelopeV1[];
  readonly rows: Readonly<Record<string, { readonly stateVersion: number; readonly state: RuntimeJsonValue }>>;
};

export type ProjectionSnapshotListener = (change: ProjectionChange) => void;

type ProjectionCell = {
  events: SessionEventEnvelopeV1[];
  fingerprints: Map<number, string>;
  states: Map<string, unknown>;
  lastSeq: number;
  listeners: Set<ProjectionSnapshotListener>;
  pending: readonly SessionEventEnvelopeV1[];
  restored: boolean;
};

/**
 * Host-side registry for pure projection definitions.
 *
 * The registry deliberately has no persistence or provider dependency. A
 * caller feeds it a committed Journal prefix through `sync` and then appends
 * committed events through `apply`. This keeps Journal durability as the
 * source of truth while still allowing lazy per-session projection cells.
 */
export class SessionProjectionRegistry {
  readonly #definitions = new Map<string, ProjectionDefinition<unknown>>();
  #sealed = false;
  readonly #cells = new Map<string, ProjectionCell>();

  constructor(private readonly accepts: (event: SessionEventEnvelopeV1) => boolean = () => true) {}

  register<State, Value extends RuntimeJsonValue = RuntimeJsonValue>(definition: ProjectionDefinition<State, Value>): () => void {
    if (this.#sealed) throw new Error("Register projection definitions before sealing the runtime registry.");
    validateDefinition(definition as unknown as ProjectionDefinition<unknown>);
    if (this.#definitions.has(definition.key)) throw new TypeError(`Duplicate projection key ${definition.key}.`);

    const normalized = definition as ProjectionDefinition<unknown>;
    const rebuilt = new Map<string, unknown>();
    for (const [sessionId, cell] of this.#cells) {
      if (cell.restored) throw new Error("Register projection definitions before restoring sessions.");
      rebuilt.set(sessionId, fold(normalized, effectiveSessionEvents(cell.events).filter(this.accepts)));
    }
    this.#definitions.set(definition.key, normalized);
    for (const [sessionId, cell] of this.#cells) cell.states.set(definition.key, rebuilt.get(sessionId));

    return () => {
      if (this.#definitions.get(definition.key) !== normalized) return;
      this.#definitions.delete(definition.key);
      for (const cell of this.#cells.values()) cell.states.delete(definition.key);
    };
  }

  ensureSession(sessionId: string, events: readonly SessionEventEnvelopeV1[] = []): void {
    validateSessionId(sessionId);
    const existing = this.#cells.get(sessionId);
    if (existing !== undefined) {
      if (events.length > 0) this.sync(sessionId, events);
      return;
    }
    const cell = this.#createCell();
    this.#cells.set(sessionId, cell);
    if (events.length > 0) this.sync(sessionId, events);
  }

  sync(sessionId: string, events: readonly SessionEventEnvelopeV1[]): SessionProjectionSnapshot {
    validateSessionId(sessionId);
    validateEventSequence(events);
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    const nextStates = new Map<string, unknown>();
    const effective = effectiveSessionEvents(events);
    const accepted = effective.filter(this.accepts);
    for (const definition of this.#definitions.values()) nextStates.set(definition.key, fold(definition, accepted));
    cell.events = this.#sealed ? [] : [...events];
    cell.fingerprints = new Map(events.slice(-512).map(event => [event.seq, fingerprint(event)]));
    cell.states = nextStates;
    cell.lastSeq = events.length === 0 ? -1 : (events[events.length - 1]?.seq ?? -1);
    cell.pending = events.slice(effective.length);
    cell.restored = false;
    this.#cells.set(sessionId, cell);
    return this.snapshot(sessionId);
  }

  apply(sessionId: string, event: SessionEventEnvelopeV1): ProjectionChange | null {
    validateSessionId(sessionId);
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    if (event.seq <= cell.lastSeq) {
      const prior = cell.events.find(candidate => candidate.seq === event.seq);
      if ((prior && sameEvent(prior, event)) || cell.fingerprints.get(event.seq) === fingerprint(event)) return null;
      throw new Error(`Projection sequence conflict for ${sessionId} at seq ${event.seq}; resync required.`);
    }
    if (event.seq !== cell.lastSeq + 1) throw new Error(`Projection event gap for ${sessionId}: expected ${cell.lastSeq + 1}, received ${event.seq}.`);

    const nextStates = new Map(cell.states);
    const changedKeys: RuntimeProjectionKey[] = [];
    const changedValues: Record<string, RuntimeJsonValue> = {};
    const candidate = [...cell.pending, event];
    const effective = effectiveSessionEvents(candidate);
    for (const definition of this.#definitions.values()) {
      const previous = cell.states.get(definition.key);
      let next = previous;
      for (const accepted of effective) if (this.accepts(accepted)) next = immutableState(definition.apply(next, accepted));
      if (next !== previous) {
        nextStates.set(definition.key, next);
        changedKeys.push(definition.key);
        changedValues[definition.key] = sharedView(definition.view(next));
      }
    }

    if (!this.#sealed) cell.events.push(event);
    this.#remember(cell, [event]);
    cell.pending = candidate.slice(effective.length);
    cell.states = nextStates;
    cell.lastSeq = event.seq;
    this.#cells.set(sessionId, cell);
    if (changedKeys.length === 0) return null;

    const change: ProjectionChange = Object.freeze({
      kind: "projection-change",
      revision: Object.freeze({
        schemaVersion: 1,
        sessionId,
        throughJournalSeq: event.seq,
      }),
      changedKeys: Object.freeze(changedKeys),
      values: Object.freeze(changedValues),
    });
    for (const listener of [...cell.listeners]) listener(change);
    return change;
  }

  /** Restore a contiguous tail without constructing or publishing intermediate views. */
  replayTail(sessionId: string, events: readonly SessionEventEnvelopeV1[]): void {
    validateSessionId(sessionId);
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    for (let index = 0; index < events.length; index++) {
      const expected = cell.lastSeq + index + 1;
      if (events[index].seq !== expected) throw new Error(`Projection event gap for ${sessionId}: expected ${expected}, received ${events[index].seq}.`);
    }
    const candidate = [...cell.pending, ...events];
    const effective = effectiveSessionEvents(candidate);
    const accepted = effective.filter(this.accepts);
    const states = new Map(cell.states);
    for (const definition of this.#definitions.values()) states.set(definition.key, fold(definition, accepted, states.get(definition.key)));
    // Commit only after every reducer succeeds, including transaction buffering.
    cell.states = states;
    if (!this.#sealed) for (const event of events) cell.events.push(event);
    this.#remember(cell, events);
    cell.pending = candidate.slice(effective.length);
    cell.lastSeq = events.at(-1)?.seq ?? cell.lastSeq;
    this.#cells.set(sessionId, cell);
  }

  snapshot(sessionId: string): SessionProjectionSnapshot {
    validateSessionId(sessionId);
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    this.#cells.set(sessionId, cell);
    const values: Record<string, RuntimeJsonValue> = {};
    for (const definition of this.#definitions.values()) {
      values[definition.key] = sharedView(definition.view(cell.states.get(definition.key)));
    }
    return Object.freeze({
      kind: "session-projection",
      schemaVersion: 1,
      sessionId,
      throughJournalSeq: cell.lastSeq,
      values: Object.freeze(values),
    });
  }

  onChanged(sessionId: string, listener: ProjectionSnapshotListener): () => void {
    validateSessionId(sessionId);
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    cell.listeners.add(listener);
    this.#cells.set(sessionId, cell);
    return () => cell.listeners.delete(listener);
  }

  disposeSession(sessionId: string): void {
    this.#cells.delete(sessionId);
  }

  throughSeq(sessionId: string): number { return this.#cells.get(sessionId)?.lastSeq ?? -1; }

  value(sessionId: string, key: string): RuntimeJsonValue | undefined {
    const definition = this.#definitions.get(key);
    const cell = this.#cells.get(sessionId);
    return definition && cell ? sharedView(definition.view(cell.states.get(key))) : undefined;
  }

  checkpoint(sessionId: string): ProjectionCheckpoint {
    const cell = this.#cells.get(sessionId) ?? this.#createCell();
    const rows: Record<string, { stateVersion: number; state: RuntimeJsonValue }> = {};
    for (const [key, definition] of this.#definitions) {
      rows[key] = { stateVersion: definition.stateVersion, state: detached(cell.states.get(key) as RuntimeJsonValue) };
    }
    return { throughJournalSeq: cell.lastSeq, pending: structuredClone(cell.pending), rows };
  }

  restore(sessionId: string, checkpoint: ProjectionCheckpoint): void {
    validateSessionId(sessionId);
    if (!Number.isSafeInteger(checkpoint.throughJournalSeq) || checkpoint.throughJournalSeq < -1 || !Array.isArray(checkpoint.pending)) throw new Error("Invalid projection checkpoint.");
    const cell = this.#createCell();
    for (const [key, definition] of this.#definitions) {
      const row = checkpoint.rows[key];
      if (!row || row.stateVersion !== definition.stateVersion) throw new Error(`Projection checkpoint version mismatch: ${key}.`);
      const state = immutableState(detached(row.state));
      sharedView(definition.view(state));
      cell.states.set(key, state);
    }
    for (let index = 0; index < checkpoint.pending.length; index++) {
      if (checkpoint.pending[index].seq !== checkpoint.throughJournalSeq - checkpoint.pending.length + index + 1) throw new Error("Invalid pending projection transaction.");
    }
    cell.lastSeq = checkpoint.throughJournalSeq;
    cell.pending = structuredClone(checkpoint.pending);
    cell.restored = true;
    cell.listeners = this.#cells.get(sessionId)?.listeners ?? new Set();
    this.#cells.set(sessionId, cell);
  }

  /** Production definitions are assembled once. Drop replay bodies after that boundary. */
  seal(): void {
    this.#sealed = true;
    for (const cell of this.#cells.values()) cell.events = [];
  }

  retainedEventCount(sessionId: string): number {
    const cell = this.#cells.get(sessionId);
    return cell ? cell.events.length + cell.pending.length : 0;
  }

  #remember(cell: ProjectionCell, events: readonly SessionEventEnvelopeV1[]): void {
    for (const event of events) {
      cell.fingerprints.set(event.seq, fingerprint(event));
      if (cell.fingerprints.size > 512) cell.fingerprints.delete(cell.fingerprints.keys().next().value!);
    }
  }

  get stateVersions(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this.#definitions].map(([key, definition]) => [key, definition.stateVersion]));
  }

  #createCell(): ProjectionCell {
    const states = new Map<string, unknown>();
    for (const definition of this.#definitions.values()) states.set(definition.key, immutableState(definition.init()));
    return { events: [], fingerprints: new Map(), states, lastSeq: -1, listeners: new Set(), pending: [], restored: false };
  }
}

/**
 * Replay without publishing the states in between. A reducer with `applyMany` gets the whole run and one freeze
 * pass; the others get one freeze pass per event, which walks the state's top level each time it is a new object.
 */
function fold(definition: ProjectionDefinition<unknown>, events: readonly SessionEventEnvelopeV1[], from: unknown = immutableState(definition.init())): unknown {
  if (definition.applyMany !== undefined) return immutableState(definition.applyMany(from, events));
  let state = from;
  for (const event of events) state = immutableState(definition.apply(state, event));
  return state;
}

function validateDefinition(definition: ProjectionDefinition<unknown>): void {
  if (typeof definition.key !== "string" || definition.key.length === 0) throw new TypeError("Projection key must be a non-empty string.");
  if (!Number.isSafeInteger(definition.stateVersion) || definition.stateVersion < 1) throw new TypeError(`Projection ${definition.key} stateVersion must be >= 1.`);
  if (typeof definition.init !== "function" || typeof definition.apply !== "function" || typeof definition.view !== "function") throw new TypeError(`Projection ${definition.key} must define init, apply and view.`);
  if (definition.applyMany !== undefined && typeof definition.applyMany !== "function") throw new TypeError(`Projection ${definition.key} applyMany must be a function when it is set.`);
}

function validateSessionId(sessionId: string): void {
  if (typeof sessionId !== "string" || sessionId.length === 0) throw new TypeError("Projection sessionId must be a non-empty string.");
}

function validateEventSequence(events: readonly SessionEventEnvelopeV1[]): void {
  for (let index = 0; index < events.length; index += 1) {
    if (events[index].seq !== index) throw new Error(`Projection Journal prefix must be contiguous at seq ${index}.`);
  }
}

/**
 * Views leave the registry deep-frozen and shared, never copied: a view can be large (surface grows with
 * the conversation) and copying it per change dominated main-process allocation. Readers must not
 * mutate; a write now throws instead of corrupting the next reader.
 */
function sharedView(value: RuntimeJsonValue): RuntimeJsonValue {
  assertJson(value);
  return immutableState(value);
}

/** Checkpoint rows leave and enter the registry as independent copies (they are persisted and restored). */
function detached(value: RuntimeJsonValue): RuntimeJsonValue {
  assertJson(value);
  if (value === null || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value)) as RuntimeJsonValue;
}

function assertJson(value: unknown, seen = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value !== "object" || seen.has(value) || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw new TypeError("Projection state and view must be synchronous plain JSON.");
  seen.add(value);
  for (const item of Object.values(value)) assertJson(item, seen);
  seen.delete(value);
}

/** Reducers must return new state; freezing prevents a failed reducer corrupting a committed cell. */
function immutableState<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutableState(child);
    Object.freeze(value);
  }
  return value;
}

function sameEvent(left: SessionEventEnvelopeV1, right: SessionEventEnvelopeV1): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function fingerprint(event: SessionEventEnvelopeV1): string { return createHash("sha256").update(JSON.stringify(event)).digest("hex"); }
