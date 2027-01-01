import { advancesSessionActivity, surfaceNode } from "@actspace/shared/runtime-v2";
import type { RuntimeDesktopSessionProjection, RuntimeEventWindow, RuntimeJsonValue, RuntimeLiveEvent, RuntimeSessionSnapshot, RuntimeSessionUpdate } from "@actspace/shared/runtime-v2";
import { liveOverlayFromEvent, type ClientLiveOverlay } from "./live-overlay.js";
import { emptyClientSessionCell, type ClientSessionCell } from "./session-snapshot.js";

const TRANSACTION_BOUNDARIES: ReadonlySet<string> = new Set(["compaction/start", "compaction/end", "recovery/start", "recovery/committed"]);

/**
 * Whether the journal currently sits inside a compaction/recovery transaction (the last boundary event is a `/start`).
 * Windows are immutable, so the answer is memoized per window object: `applyJournalUpdate` seeds the next window from the
 * previous answer plus the one appended event (O(1)); only a window that came from elsewhere (a snapshot/page merge) is
 * scanned once, backwards, without copying.
 */
type PendingTransaction = boolean | "tool-recovery";
const pendingTransactionByWindow = new WeakMap<RuntimeEventWindow, PendingTransaction>();

function pendingTransactionFor(window: RuntimeEventWindow): PendingTransaction {
  const known = pendingTransactionByWindow.get(window);
  if (known !== undefined) return known;
  let pending: PendingTransaction = false;
  for (let index = window.events.length - 1; index >= 0; index--) {
    const type = window.events[index].type;
    if (type === "tool/recovery-outcome") { pending = "tool-recovery"; break; }
    if (TRANSACTION_BOUNDARIES.has(type)) { pending = type.endsWith("/start"); break; }
  }
  pendingTransactionByWindow.set(window, pending);
  return pending;
}

/** 切回时通常只读最后一页。逐条核对这页，修订号相同也可能有内容变化。 */
function matchesTail(previous: RuntimeEventWindow, incoming: RuntimeEventWindow) {
  const offset = previous.events.length - incoming.events.length;
  if (offset < 0 || incoming.fromSeq < previous.fromSeq || incoming.throughJournalSeq !== previous.throughJournalSeq) return false;
  return incoming.events.every((event, i) => sameContent(previous.events[offset + i], event));
}

/** Same JSON content. Shared references return at once, so comparing a merge against what it was merged from costs one pass over the list. */
function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as readonly unknown[];
    if (left.length !== other.length) return false;
    for (let index = 0; index < left.length; index++) if (!sameContent(left[index], other[index])) return false;
    return true;
  }
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!Object.hasOwn(b, key) || !sameContent(a[key], b[key])) return false;
  return true;
}

export type ClientSessionListener = (cell: ClientSessionCell, overlay: ClientLiveOverlay | null) => void;

/** Framework-neutral Session-bound projection store. */
export class ClientSessionStore {
  #selectedSessionId: string | null = null;
  readonly #cells = new Map<string, ClientSessionCell>();
  readonly #overlays = new Map<string, ClientLiveOverlay>();
  readonly #listeners = new Set<ClientSessionListener>();
  #batchDepth = 0;
  readonly #pendingEmits = new Set<string>();
  /** Sessions whose Journal was rewound: the next envelope replaces the cell instead of merging into the longer old one. */
  readonly #resetting = new Set<string>();

  get selectedSessionId(): string | null {
    return this.#selectedSessionId;
  }

  select(sessionId: string | null): ClientSessionCell | null {
    if (sessionId !== null && sessionId.length === 0) throw new TypeError("Selected Session id must be non-empty.");
    this.#selectedSessionId = sessionId;
    if (sessionId === null) return null;
    const cell = this.#cells.get(sessionId) ?? emptyClientSessionCell(sessionId);
    this.#cells.set(sessionId, Object.freeze({ ...cell, requestGeneration: cell.requestGeneration + 1, status: "loading" }));
    this.#emit(sessionId);
    return this.#cells.get(sessionId)!;
  }

  beginRequest(sessionId: string, options: { readonly preserveReady?: boolean; readonly notify?: boolean } = {}): number {
    const cell = this.#cell(sessionId);
    const status = options.preserveReady && cell.snapshot !== null ? cell.status : "loading";
    const next = Object.freeze({ ...cell, requestGeneration: cell.requestGeneration + 1, status, error: null });
    this.#cells.set(sessionId, next);
    if (options.notify !== false) this.#emit(sessionId);
    return next.requestGeneration;
  }

  /** Apply a snapshot and its revision-bound projections as one renderer update. */
  batch<T>(fn: () => T): T {
    this.#batchDepth += 1;
    try {
      return fn();
    } finally {
      this.#batchDepth -= 1;
      if (this.#batchDepth === 0 && this.#pendingEmits.size > 0) {
        const sessionIds = [...this.#pendingEmits];
        this.#pendingEmits.clear();
        for (const sessionId of sessionIds) this.#emitNow(sessionId);
      }
    }
  }

  applySnapshot(snapshot: RuntimeSessionSnapshot, options: { readonly requestGeneration?: number; readonly runtimeInstanceId?: string } = {}): boolean {
    const cell = this.#cell(snapshot.sessionId);
    if (options.requestGeneration !== undefined && options.requestGeneration !== cell.requestGeneration) return false;
    const history = snapshot.historyGeneration ?? 0;
    const previous = cell.snapshot?.historyGeneration ?? 0;
    if (history < previous || (cell.snapshot && history === previous && snapshot.throughJournalSeq < cell.snapshot.throughJournalSeq)) return false;
    if (history > previous || (options.runtimeInstanceId !== undefined && cell.runtimeInstanceId !== null && options.runtimeInstanceId !== cell.runtimeInstanceId)) {
      this.#overlays.delete(snapshot.sessionId);
    }
    this.#cells.set(snapshot.sessionId, Object.freeze({
      ...(history > previous ? emptyClientSessionCell(snapshot.sessionId) : cell),
      requestGeneration: cell.requestGeneration,
      lastLiveSeq: cell.lastLiveSeq,
      snapshot,
      status: "ready",
      error: null,
      runtimeInstanceId: options.runtimeInstanceId ?? cell.runtimeInstanceId,
      liveGap: false,
    }));
    const overlay = this.#overlays.get(snapshot.sessionId);
    if (overlay !== undefined && overlay.throughJournalSeq <= snapshot.throughJournalSeq) {
      this.#overlays.delete(snapshot.sessionId);
    }
    this.#emit(snapshot.sessionId);
    return true;
  }

  applyLiveEvent(event: RuntimeLiveEvent): boolean {
    const cell = this.#cell(event.sessionId);
    if (cell.runtimeInstanceId !== null && cell.runtimeInstanceId !== event.runtimeInstanceId) {
      this.#cells.set(event.sessionId, Object.freeze({ ...cell, runtimeInstanceId: event.runtimeInstanceId, lastLiveSeq: event.liveSeq, liveGap: true, status: "stale" as const }));
      this.#overlays.delete(event.sessionId);
      this.#emit(event.sessionId);
      return false;
    }
    if (event.liveSeq <= cell.lastLiveSeq) return false;
    // liveSeq is process-wide; other sessions can legitimately occupy the intervening seqs.
    const gap = event.kind === "journal-update" && event.update !== undefined && cell.window !== null && event.update.event.seq > cell.window.throughJournalSeq + 1;
    const nextCell = Object.freeze({ ...cell, runtimeInstanceId: event.runtimeInstanceId, lastLiveSeq: event.liveSeq, liveGap: gap || event.kind === "resync-required", status: gap || event.kind === "resync-required" ? "stale" as const : cell.status });
    this.#cells.set(event.sessionId, nextCell);
    if (gap || event.kind === "resync-required") this.#overlays.delete(event.sessionId);
    else if (event.kind === "journal-update" && event.update) return this.applyJournalUpdate(event.update);
    else this.#overlays.set(event.sessionId, liveOverlayFromEvent(event));
    this.#emit(event.sessionId);
    return !gap && event.kind !== "resync-required";
  }

  /**
   * The Session's Journal was rewound (agent-edit-resend-rewind.md §5.4): its seqs restart below what this cell holds.
   * Reads already in flight are discarded and Journal updates are refused until the next envelope, which replaces the
   * snapshot, window and values outright. The old content stays visible until then.
   */
  reset(sessionId: string): void {
    const cell = this.#cells.get(sessionId);
    if (cell === undefined) return;
    this.#resetting.add(sessionId);
    this.#overlays.delete(sessionId);
    this.#cells.set(sessionId, Object.freeze({ ...cell, requestGeneration: cell.requestGeneration + 1 }));
  }

  isResetting(sessionId: string): boolean { return this.#resetting.has(sessionId); }

  /**
   * Merge one read of a Session. A read at or behind the revision the cell already holds usually brings nothing new
   * (reopening a tab, a resync while live events kept the cell current): the published snapshot, window and values then
   * keep their references, and when no field of the cell changed nothing is published at all.
   */
  applyEnvelope(envelope: RuntimeDesktopSessionProjection, requestGeneration?: number): boolean {
    const cell = this.#cell(envelope.sessionId);
    if (requestGeneration !== undefined && requestGeneration !== cell.requestGeneration) return false;
    if (envelope.snapshot.sessionId !== envelope.sessionId || envelope.snapshot.throughJournalSeq !== envelope.throughJournalSeq) throw new Error("Session projection revision mismatch.");
    // A reconnect can miss session/rewound entirely. Never merge windows across histories,
    // even when the replacement has already grown past the previous last seq.
    const history = envelope.snapshot.historyGeneration ?? 0;
    const previous = cell.snapshot?.historyGeneration ?? 0;
    if (history < previous) return false;
    if (this.#resetting.delete(envelope.sessionId) || history > previous) {
      const values: Record<string, RuntimeJsonValue> = {};
      const revisions: Record<string, number> = {};
      for (const [key, value] of Object.entries(envelope.values)) if (value !== undefined) { values[key] = value; revisions[key] = envelope.throughJournalSeq; }
      this.#overlays.delete(envelope.sessionId);
      this.#cells.set(envelope.sessionId, Object.freeze({ ...cell, snapshot: envelope.snapshot, window: envelope.window, deferredToolCalls: [...envelope.deferredToolCalls], watermarks: envelope.watermarks ?? null,
        projectionValues: Object.freeze(values), projectionRevisions: Object.freeze(revisions), status: "ready" as const, error: null, liveGap: false }));
      this.#emit(envelope.sessionId);
      return true;
    }
    const older = cell.snapshot !== null && envelope.throughJournalSeq < cell.snapshot.throughJournalSeq;
    const sameRevision = cell.snapshot !== null && envelope.throughJournalSeq === cell.snapshot.throughJournalSeq;
    if (sameRevision && Object.keys(cell.projectionValues).length > 0 && JSON.stringify(envelope.values) !== JSON.stringify(cell.projectionValues)) {
      this.#cells.set(envelope.sessionId, Object.freeze({ ...cell, status: "stale", liveGap: true }));
      this.#emit(envelope.sessionId);
      return false;
    }
    const priorWindow = cell.window;
    const incoming = envelope.window;
    let window = incoming;
    if (sameRevision && priorWindow && matchesTail(priorWindow, incoming)) {
      window = priorWindow;
    } else if (priorWindow && incoming.fromSeq <= priorWindow.throughJournalSeq + 1 && incoming.throughJournalSeq >= priorWindow.fromSeq - 1) {
      const bySeq = new Map(priorWindow.events.map(event => [event.seq, event]));
      for (const event of incoming.events) if (!older || !bySeq.has(event.seq)) bySeq.set(event.seq, event);
      const earliest = incoming.fromSeq < priorWindow.fromSeq ? incoming : priorWindow;
      window = { ...earliest, events: [...bySeq.values()].sort((a, b) => a.seq - b.seq), throughJournalSeq: Math.max(incoming.throughJournalSeq, priorWindow.throughJournalSeq) };
    }
    // Only a read that does not advance the cell can be a repeat of what it holds.
    const settled = older || sameRevision;
    if (settled && sameContent(priorWindow, window)) window = priorWindow!;
    const overlayBefore = this.#overlays.get(envelope.sessionId);
    const emitPending = this.#pendingEmits.has(envelope.sessionId);
    this.batch(() => {
      const prior = cell.snapshot, incomingSnapshot = envelope.snapshot;
      // 完整重读时，顺序和活跃消息都相同就可以直接比较新快照，不建两张索引。
      const aligned = sameRevision && prior && prior.messages.length === incomingSnapshot.messages.length && prior.tools.length === incomingSnapshot.tools.length &&
        incomingSnapshot.messages.every((m, i) => m.messageId === prior.messages[i]!.messageId && m.messageId === envelope.activeMessageIds[i]) &&
        incomingSnapshot.tools.every((t, i) => t.callId === prior.tools[i]!.callId);
      let merged = incomingSnapshot;
      if (!aligned) {
        const active = new Set(envelope.activeMessageIds);
        const messages = new Map(prior?.messages.map(message => [message.messageId, message]));
        for (const message of incomingSnapshot.messages) if (!older || !messages.has(message.messageId)) messages.set(message.messageId, message);
        const tools = new Map(prior?.tools.map(tool => [tool.callId, tool]));
        for (const tool of incomingSnapshot.tools) if (!older || !tools.has(tool.callId)) tools.set(tool.callId, tool);
        merged = { ...(older ? prior! : incomingSnapshot), messages: [...messages.values()].filter(message => older || active.has(message.messageId)), tools: [...tools.values()] };
      }
      const snapshot = settled && sameContent(cell.snapshot, merged) ? cell.snapshot! : merged;
      this.applySnapshot(snapshot, { requestGeneration });
      const current = this.#cell(envelope.sessionId);
      const deferred = [...new Set([...cell.deferredToolCalls, ...envelope.deferredToolCalls])];
      const watermarks = envelope.watermarks ?? current.watermarks;
      this.#cells.set(envelope.sessionId, Object.freeze({ ...current, window, watermarks: sameContent(current.watermarks, watermarks) ? current.watermarks : watermarks,
        deferredToolCalls: deferred.length === cell.deferredToolCalls.length ? cell.deferredToolCalls : deferred }));
      if (!older) {
        const values: Record<string, RuntimeJsonValue> = {};
        const revisions: Record<string, number> = {};
        for (const [key, value] of Object.entries(envelope.values)) {
          if (value === undefined) continue;
          const currentRevision = current.projectionRevisions[key];
          const newer = currentRevision !== undefined && currentRevision >= envelope.throughJournalSeq;
          values[key] = newer ? current.projectionValues[key] : value;
          revisions[key] = newer ? currentRevision : envelope.throughJournalSeq;
        }
        this.#cells.set(envelope.sessionId, Object.freeze({ ...this.#cell(envelope.sessionId),
          projectionValues: sameContent(current.projectionValues, values) ? current.projectionValues : Object.freeze(values),
          projectionRevisions: sameContent(current.projectionRevisions, revisions) ? current.projectionRevisions : Object.freeze(revisions) }));
      }
      const next = this.#cell(envelope.sessionId);
      const unchanged = this.#overlays.get(envelope.sessionId) === overlayBefore
        && (Object.keys(next) as (keyof ClientSessionCell)[]).every(key => next[key] === cell[key]);
      if (!unchanged) { this.#emit(envelope.sessionId); return; }
      this.#cells.set(envelope.sessionId, cell);
      if (!emitPending) this.#pendingEmits.delete(envelope.sessionId);
    });
    return true;
  }

  applyJournalUpdate(update: RuntimeSessionUpdate): boolean {
    const cell = this.#cell(update.sessionId);
    if (!cell.window || !cell.snapshot || this.#resetting.has(update.sessionId)) return false;
    const event = update.event;
    if (event.seq <= cell.window.throughJournalSeq) return true;
    if (event.seq !== cell.window.throughJournalSeq + 1 || update.throughJournalSeq !== event.seq) return false;
    const snapshot = cell.snapshot;
    const pendingTransaction = pendingTransactionFor(cell.window);
    // A commit publishes all buffered tools atomically, but this delta can carry only one tool.
    // Ask both observers to reload the committed snapshot before advancing the cursor.
    if (event.type === "recovery/committed" && pendingTransaction === "tool-recovery") return false;
    const node = !pendingTransaction && event.surface?.kind === "append" ? surfaceNode(event) : null;
    const messages = node ? snapshot.messages.concat([{ kind: node.kind, messageId: node.messageId, content: node.content, ...(node.kind === "tool-result" ? { callId: node.callId } : {}) }]) : snapshot.messages;
    const values: Record<string, RuntimeJsonValue | undefined> = { ...cell.projectionValues, ...update.values };
    const tools = update.tool ? withToolUpdated(snapshot.tools, update.tool) : snapshot.tools;
    const updatedAt = advancesSessionActivity(event.type) ? event.time : snapshot.updatedAt;
    const nextSnapshot = { ...snapshot, throughJournalSeq: event.seq, updatedAt, messages, tools,
      metadata: (values.metadata ?? snapshot.metadata) as RuntimeSessionSnapshot["metadata"],
      workspaceRoot: (update.values.workspaceRoot !== undefined ? update.values.workspaceRoot : snapshot.workspaceRoot) as RuntimeSessionSnapshot["workspaceRoot"],
      ...(update.values.modelSelection === undefined ? {} : { modelSelection: update.values.modelSelection as RuntimeSessionSnapshot["modelSelection"] }),
      todos: (values.todos ?? snapshot.todos) as RuntimeSessionSnapshot["todos"],
      usage: (values.providerUsage ?? snapshot.usage) as RuntimeSessionSnapshot["usage"],
      activity: (values.sessionStats ?? snapshot.activity) as RuntimeSessionSnapshot["activity"],
      delegations: (values.delegations ?? snapshot.delegations) as RuntimeSessionSnapshot["delegations"],
      pendingInbox: (values.pendingInbox ?? snapshot.pendingInbox) as RuntimeSessionSnapshot["pendingInbox"],
      agentMode: (values.agentMode as { mode?: RuntimeSessionSnapshot["agentMode"] } | undefined)?.mode ?? snapshot.agentMode,
      agentModeRevision: (values.agentMode as { revision?: number } | undefined)?.revision ?? snapshot.agentModeRevision,
      permissionMode: (values.permissionMode ?? snapshot.permissionMode) as RuntimeSessionSnapshot["permissionMode"],
    };
    const revisions = { ...cell.projectionRevisions };
    for (const key of Object.keys(update.values)) revisions[key] = event.seq;
    // Published arrays are never mutated (consumers compare array identity/length across renders), so appending is one native copy.
    const nextWindow: RuntimeEventWindow = { ...cell.window, events: cell.window.events.concat([event]), throughJournalSeq: event.seq };
    pendingTransactionByWindow.set(nextWindow, event.type === "tool/recovery-outcome" ? "tool-recovery"
      : TRANSACTION_BOUNDARIES.has(event.type) ? event.type.endsWith("/start") : pendingTransaction);
    this.#cells.set(update.sessionId, Object.freeze({ ...cell, snapshot: nextSnapshot, projectionValues: values as Record<string, RuntimeJsonValue>, projectionRevisions: revisions,
      window: nextWindow,
      liveGap: false, status: "ready" }));
    this.#emit(update.sessionId);
    return true;
  }

  applyProjectionValue(input: { readonly sessionId: string; readonly key: string; readonly throughJournalSeq: number; readonly value: RuntimeJsonValue }): boolean {
    const cell = this.#cell(input.sessionId);
    if (!Number.isSafeInteger(input.throughJournalSeq) || input.throughJournalSeq < -1) throw new TypeError("Projection seq must be an integer >= -1.");
    if (this.#resetting.has(input.sessionId)) return false;
    if (cell.snapshot !== null && input.throughJournalSeq < cell.snapshot.throughJournalSeq) return false;
    if (input.throughJournalSeq < (cell.projectionRevisions[input.key] ?? -1)) return false;
    const nextValues = Object.freeze({ ...cell.projectionValues, [input.key]: input.value });
    const nextRevisions = Object.freeze({ ...cell.projectionRevisions, [input.key]: input.throughJournalSeq });
    this.#cells.set(input.sessionId, Object.freeze({ ...cell, projectionValues: nextValues, projectionRevisions: nextRevisions }));
    this.#emit(input.sessionId);
    return true;
  }

  markError(sessionId: string, error: unknown, requestGeneration?: number): boolean {
    const cell = this.#cell(sessionId);
    if (requestGeneration !== undefined && requestGeneration !== cell.requestGeneration) return false;
    this.#cells.set(sessionId, Object.freeze({ ...cell, status: "error", error: error instanceof Error ? error.message : String(error) }));
    this.#emit(sessionId);
    return true;
  }

  get(sessionId: string): ClientSessionCell {
    return this.#cell(sessionId);
  }

  /** The stored cell, or null when the Session holds none; unlike `get`, never fabricates an empty cell. */
  peek(sessionId: string): ClientSessionCell | null {
    return this.#cells.get(sessionId) ?? null;
  }

  /**
   * Drop a Session's cell and live overlay; a later `get` returns an empty cell and the next open reloads it.
   * Does not notify: callers evict only Sessions nobody is observing (never the selected one).
   */
  evict(sessionId: string): boolean {
    if (sessionId === this.#selectedSessionId) return false;
    this.#resetting.delete(sessionId);
    this.#overlays.delete(sessionId);
    this.#pendingEmits.delete(sessionId);
    return this.#cells.delete(sessionId);
  }

  /** Session ids that currently hold a cell; for LRU bookkeeping and memory checks. */
  cellIds(): string[] {
    return [...this.#cells.keys()];
  }

  getOverlay(sessionId: string): ClientLiveOverlay | null {
    return this.#overlays.get(sessionId) ?? null;
  }

  subscribe(listener: ClientSessionListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #cell(sessionId: string): ClientSessionCell {
    if (sessionId.length === 0) throw new TypeError("Session id must be non-empty.");
    return this.#cells.get(sessionId) ?? emptyClientSessionCell(sessionId);
  }

  #emit(sessionId: string): void {
    if (this.#batchDepth > 0) {
      this.#pendingEmits.add(sessionId);
      return;
    }
    this.#emitNow(sessionId);
  }

  #emitNow(sessionId: string): void {
    const cell = this.#cells.get(sessionId)!;
    const overlay = this.#overlays.get(sessionId) ?? null;
    for (const listener of [...this.#listeners]) listener(cell, overlay);
  }
}

/** The updated tool moves to the end of the list (its latest activity); other tools keep their order. */
function withToolUpdated(tools: RuntimeSessionSnapshot["tools"], tool: RuntimeSessionSnapshot["tools"][number]): RuntimeSessionSnapshot["tools"] {
  let at = -1;
  for (let index = tools.length - 1; index >= 0; index--) if (tools[index].callId === tool.callId) { at = index; break; }
  if (at === -1) return tools.concat([tool]);
  const next = tools.slice(0, at).concat(tools.slice(at + 1));
  next.push(tool);
  return next;
}
