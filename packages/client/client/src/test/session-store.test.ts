import { describe, expect, it } from "vitest";
import { ClientSessionStore } from "../sessions/session.js";
import { selectChatSession } from "../sessions/selectors.js";
import type { RuntimeLiveEvent, RuntimeSessionSnapshot } from "@actspace/shared/runtime-v2";

function snapshot(sessionId: string, throughJournalSeq: number): RuntimeSessionSnapshot {
  return {
    kind: "session-snapshot", schemaVersion: 1, sessionId, createdAt: "2026-08-30T00:00:00.000Z", updatedAt: "2026-08-30T00:00:00.000Z", workspaceRoot: null, throughJournalSeq, permissionMode: "default", accessState: "read-write",
    metadata: { title: null, pinned: false, archived: false }, messages: [], tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null }, activity: { turnCount: 0, completedTurnCount: 0, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  };
}

function envelope(sessionId: string, seq: number, title: string | null) {
  const value = snapshot(sessionId, seq);
  const metadata = { ...value.metadata, title };
  return { kind: "session-projection" as const, schemaVersion: 1 as const, sessionId, throughJournalSeq: seq, snapshot: { ...value, metadata }, values: { metadata }, activeMessageIds: [], deferredToolCalls: [], window: { events: [], fromSeq: seq + 1, throughJournalSeq: seq, beforeSeq: null, turnOffset: 0, requestOffset: 0 } };
}

function live(sessionId: string, liveSeq: number, kind: RuntimeLiveEvent["kind"] = "runtime-live"): RuntimeLiveEvent {
  return { kind, schemaVersion: 1, runtimeInstanceId: "runtime-1", liveSeq, throughJournalSeq: 0, sessionId, message: "progress" };
}

function journalEvent(seq: number) {
  return { recordKind: "event" as const, seq, type: "user/message", eventVersion: 1, criticality: "core" as const, time: "2026-10-06T00:00:00.000Z", source: { kind: "runtime" as const }, data: {}, surface: null, provenance: { emitter: "runtime" as const } };
}

/** One page of history: events [fromSeq, pageThrough], with the Session snapshot at `revision`. */
function page(sessionId: string, revision: number, fromSeq: number, pageThrough: number) {
  const base = envelope(sessionId, revision, null);
  const events = Array.from({ length: pageThrough - fromSeq + 1 }, (_, index) => journalEvent(fromSeq + index));
  return { ...base, window: { ...base.window, events, fromSeq, throughJournalSeq: pageThrough, beforeSeq: fromSeq > 0 ? fromSeq - 1 : null } } as unknown as Parameters<ClientSessionStore["applyEnvelope"]>[0];
}

describe("ClientSessionStore", () => {
  it.each([8, 30, 45])("replaces a missed rewind even if the new Journal has reached seq %i", revision => {
    const store = new ClientSessionStore();
    const initial = page("s", 30, 0, 30);
    store.applyEnvelope({ ...initial, deferredToolCalls: ["old-tool"] });
    const update = page("s", revision, revision - 2, revision);
    const rewritten = { ...update, snapshot: { ...update.snapshot, historyGeneration: 1 } };
    expect(store.applyEnvelope(rewritten)).toBe(true);
    expect(store.get("s").window).toEqual(update.window);
    expect(store.get("s").deferredToolCalls).toEqual([]);
    expect(store.get("s").snapshot?.historyGeneration).toBe(1);
    const current = store.get("s");
    expect(store.applyEnvelope(page("s", 80, 0, 80))).toBe(false);
    expect(store.applySnapshot(snapshot("s", 80))).toBe(false);
    expect(store.get("s")).toBe(current);
    store.reset("s");
    expect(store.applyEnvelope(initial)).toBe(false);
    expect(store.isResetting("s")).toBe(true);
    expect(store.applyEnvelope(rewritten)).toBe(true);
    expect(store.isResetting("s")).toBe(false);
  });

  it("advances across a shutdown seed without making a read conversation look new", () => {
    const store = new ClientSessionStore();
    const initial = envelope("s", 0, null);
    store.applyEnvelope(initial);
    const seed = { ...journalEvent(1), type: "session/end-seed", data: { sessionId: "s", lastSeq: 0 } };
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 1, event: seed, values: {} })).toBe(true);
    expect(store.get("s").snapshot).toMatchObject({ throughJournalSeq: 1, updatedAt: initial.snapshot.updatedAt });
    const next = { ...journalEvent(2), time: "2026-10-07T02:00:00.000Z" };
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 2, event: next, values: {} })).toBe(true);
    expect(store.get("s").snapshot?.updatedAt).toBe(next.time);
  });

  it("updates the full saved model selection, retains omissions and honors explicit null", () => {
    const store = new ClientSessionStore();
    const initial = envelope("s", 0, null);
    const high = { model: "a/one", connectionId: "a", thinkingEnabled: true, reasoningEffort: "high" } as const;
    const low = { model: "b/two", connectionId: "b", thinkingEnabled: true, reasoningEffort: "low" } as const;
    store.applyEnvelope({ ...initial, snapshot: { ...initial.snapshot, modelSelection: high }, values: { modelSelection: high } });
    const choices = [low, undefined, { model: low.model, connectionId: low.connectionId, thinkingEnabled: false }, null];
    for (const [i, selection] of choices.entries()) {
      const seq = i + 1;
      const event = selection === undefined ? journalEvent(seq) : { ...journalEvent(seq), type: "session/model-set", data: { selection } };
      expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: seq, event, values: selection === undefined ? {} : { modelSelection: selection } })).toBe(true);
      expect(store.get("s").snapshot?.modelSelection).toEqual(selection === undefined ? low : selection);
    }
  });

  it("updates snapshot workspaceRoot from a committed workspace-set delta, preserving unrelated and stale updates", () => {
    const store = new ClientSessionStore();
    const base = envelope("s", 0, null);
    const oldRoot = "/Users/example/old-root";
    const newRoot = "/Users/example/项目 资料/checkout-web";
    store.applyEnvelope({ ...base, snapshot: { ...base.snapshot, workspaceRoot: oldRoot }, values: { workspaceRoot: oldRoot } });
    const workspaceEvent = (seq: number, workspaceRoot: string) => ({ ...journalEvent(seq), type: "session/workspace-set", data: { workspaceRoot } });

    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 1, event: workspaceEvent(1, newRoot), values: { workspaceRoot: newRoot } })).toBe(true);
    expect(store.get("s").projectionValues.workspaceRoot).toBe(newRoot);
    expect(store.get("s").snapshot?.workspaceRoot).toBe(newRoot);
    expect(selectChatSession(store.get("s"))?.meta.workspaceRoot).toBe(newRoot);

    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 2, event: journalEvent(2), values: {} })).toBe(true);
    expect(store.get("s").snapshot?.workspaceRoot).toBe(newRoot);
    expect(selectChatSession(store.get("s"))?.meta.workspaceRoot).toBe(newRoot);

    // A duplicate / behind-cursor update is accepted as idempotent but must not overwrite the newer root.
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 1, event: workspaceEvent(1, "/Users/example/stale-root"), values: { workspaceRoot: "/Users/example/stale-root" } })).toBe(true);
    expect(store.get("s").snapshot?.workspaceRoot).toBe(newRoot);
    expect(store.get("s").projectionValues.workspaceRoot).toBe(newRoot);
    expect(selectChatSession(store.get("s"))?.meta.workspaceRoot).toBe(newRoot);

    // A gapped update is rejected and leaves the committed root untouched.
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 4, event: workspaceEvent(4, "/Users/example/gap-root"), values: { workspaceRoot: "/Users/example/gap-root" } })).toBe(false);
    expect(store.get("s").snapshot?.workspaceRoot).toBe(newRoot);
    expect(selectChatSession(store.get("s"))?.meta.workspaceRoot).toBe(newRoot);
  });

  it("replaces a rewound Session wholesale on the next envelope, ignoring stale reads and Journal updates in between", () => {
    const store = new ClientSessionStore();
    store.select("s");
    store.applyEnvelope(page("s", 30, 0, 30), store.get("s").requestGeneration);
    const inFlight = store.get("s").requestGeneration;
    store.reset("s");
    expect(store.isResetting("s")).toBe(true);
    // The old content stays visible; a read started before the reset and Journal updates of the old seqs are dropped.
    expect(store.get("s").snapshot?.throughJournalSeq).toBe(30);
    expect(store.applyEnvelope(page("s", 31, 0, 31), inFlight)).toBe(false);
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 31, event: journalEvent(31), values: {} } as never)).toBe(false);
    // The rewound Journal is shorter; it replaces the window instead of merging into the longer one.
    expect(store.applyEnvelope(page("s", 8, 0, 8), store.get("s").requestGeneration)).toBe(true);
    expect(store.isResetting("s")).toBe(false);
    expect(store.get("s").window!.events.map(event => event.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(store.get("s").snapshot?.throughJournalSeq).toBe(8);
    expect(store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: 9, event: journalEvent(9), values: {} } as never)).toBe(true);
    // Resetting a Session the store never held is a no-op.
    store.reset("unknown");
    expect(store.isResetting("unknown")).toBe(false);
  });

  it("evicts a Session's cell and overlay, but never the selected Session", () => {
    const store = new ClientSessionStore();
    store.applySnapshot(snapshot("session-1", 3), { runtimeInstanceId: "runtime-1" });
    store.applyLiveEvent(live("session-1", 0));
    store.select("session-2");
    store.applySnapshot(snapshot("session-2", 1), { runtimeInstanceId: "runtime-1" });
    let notifications = 0;
    store.subscribe(() => { notifications += 1; });

    expect(store.evict("session-1")).toBe(true);
    expect(store.get("session-1")).toMatchObject({ snapshot: null, window: null, status: "idle", lastLiveSeq: -1 });
    expect(store.getOverlay("session-1")).toBeNull();
    expect(store.evict("session-2")).toBe(false);
    expect(store.get("session-2").snapshot?.throughJournalSeq).toBe(1);
    expect(store.cellIds()).toEqual(["session-2"]);
    expect(store.peek("session-1")).toBeNull();
    expect(store.peek("session-2")).toBe(store.get("session-2"));
    expect(notifications).toBe(0);

    // An evicted Session accepts live events from scratch again.
    store.applySnapshot(snapshot("session-1", 3), { runtimeInstanceId: "runtime-1" });
    expect(store.applyLiveEvent(live("session-1", 0))).toBe(true);
  });

  it("prepends an earlier history page in seq order, and keeps accepting live updates", () => {
    const store = new ClientSessionStore();
    expect(store.applyEnvelope(page("paged", 19, 10, 19))).toBe(true);
    expect(store.applyEnvelope(page("paged", 19, 0, 9))).toBe(true);
    const window = store.get("paged").window!;
    expect(window.events.map(event => event.seq)).toEqual(Array.from({ length: 20 }, (_, seq) => seq));
    expect(window).toMatchObject({ fromSeq: 0, throughJournalSeq: 19, beforeSeq: null });

    expect(store.applyJournalUpdate({ sessionId: "paged", throughJournalSeq: 20, values: {}, event: journalEvent(20) })).toBe(true);
    expect(store.get("paged").window!.events.map(event => event.seq).slice(-2)).toEqual([19, 20]);
  });

  it("keeps a live update that landed before an older earlier-page response", () => {
    const store = new ClientSessionStore();
    store.applyEnvelope(page("paged", 19, 10, 19));
    store.applyJournalUpdate({ sessionId: "paged", throughJournalSeq: 20, values: {}, event: journalEvent(20) });
    // The earlier page was requested at revision 19 and arrives after seq 20 was applied.
    expect(store.applyEnvelope(page("paged", 19, 0, 9))).toBe(true);
    const cell = store.get("paged");
    expect(cell.window!.events.map(event => event.seq)).toEqual(Array.from({ length: 21 }, (_, seq) => seq));
    expect(cell.window).toMatchObject({ fromSeq: 0, throughJournalSeq: 20, beforeSeq: null });
    expect(cell.snapshot?.throughJournalSeq).toBe(20);
  });

  it("coalesces a durable snapshot and its projections into one notification", () => {
    const store = new ClientSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications += 1; });

    store.batch(() => {
      store.applySnapshot(snapshot("session-1", 3), { runtimeInstanceId: "runtime-1" });
      store.applyProjectionValue({ sessionId: "session-1", key: "composer", throughJournalSeq: 3, value: { kind: "composer", schemaVersion: 1, sessionId: "session-1", throughJournalSeq: 3, phase: "active" } });
      store.applyProjectionValue({ sessionId: "session-1", key: "trajectory", throughJournalSeq: 3, value: { kind: "trajectory", schemaVersion: 1, sessionId: "session-1", throughJournalSeq: 3, nodes: [] } });
    });

    expect(notifications).toBe(1);
    expect(store.get("session-1").projectionValues.composer).toMatchObject({ phase: "active" });
    expect(store.get("session-1").projectionValues.trajectory).toMatchObject({ throughJournalSeq: 3 });
  });

  it("keeps a ready snapshot ready during a background refresh request", () => {
    const store = new ClientSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications += 1; });
    store.applySnapshot(snapshot("session-1", 0), { runtimeInstanceId: "runtime-1" });
    const generation = store.beginRequest("session-1", { preserveReady: true, notify: false });

    expect(generation).toBe(1);
    expect(store.get("session-1").status).toBe("ready");
    expect(notifications).toBe(1);
  });

  it("keeps one selected Session and rejects stale snapshots", () => {
    const store = new ClientSessionStore();
    store.select("session-1");
    const generation = store.beginRequest("session-1");
    expect(store.applySnapshot(snapshot("session-1", 4), { requestGeneration: generation, runtimeInstanceId: "runtime-1" })).toBe(true);
    expect(store.applySnapshot(snapshot("session-1", 3), { requestGeneration: generation, runtimeInstanceId: "runtime-1" })).toBe(false);
    expect(store.get("session-1").snapshot?.throughJournalSeq).toBe(4);
  });

  it("projects a durable mode change into the live snapshot", () => {
    const store = new ClientSessionStore();
    store.applyEnvelope({ ...envelope("session-1", 0, null), snapshot: { ...snapshot("session-1", 0), agentMode: "chat", agentModeRevision: 1 } });
    const applied = store.applyJournalUpdate({
      sessionId: "session-1", throughJournalSeq: 1,
      event: { recordKind: "event", seq: 1, type: "agent/mode-set", eventVersion: 1, criticality: "core", time: "2026-09-28T00:00:00.000Z", source: { kind: "runtime" }, data: { mode: "plan", revision: 2 }, surface: null, provenance: { emitter: "runtime" } },
      values: { agentMode: { mode: "plan", revision: 2 } },
    });
    expect(applied).toBe(true);
    expect(store.get("session-1").snapshot).toMatchObject({ agentMode: "plan", agentModeRevision: 2 });
  });

  it("does not treat other Sessions' live sequence numbers as a gap", () => {
    const store = new ClientSessionStore();
    store.applySnapshot(snapshot("session-1", 0), { runtimeInstanceId: "runtime-1" });
    expect(store.applyLiveEvent(live("session-1", 0))).toBe(true);
    expect(store.getOverlay("session-1")?.message).toBe("progress");
    expect(store.applyLiveEvent(live("session-1", 2))).toBe(true);
    expect(store.get("session-1").liveGap).toBe(false);
    expect(store.getOverlay("session-1")?.message).toBe("progress");
  });

  it("accepts revision-bound read-only projection values without replacing the durable snapshot", () => {
    const store = new ClientSessionStore();
    store.applySnapshot(snapshot("session-1", 3), { runtimeInstanceId: "runtime-1" });
    expect(store.applyProjectionValue({ sessionId: "session-1", key: "trajectory", throughJournalSeq: 3, value: { kind: "trajectory", schemaVersion: 1, sessionId: "session-1", throughJournalSeq: 3, nodes: [] } })).toBe(true);
    expect(store.get("session-1").projectionValues.trajectory).toMatchObject({ kind: "trajectory", throughJournalSeq: 3 });
    expect(store.get("session-1").snapshot?.throughJournalSeq).toBe(3);
  });

  it("accepts equal revision idempotently and requests resync on equal revision conflict", () => {
    const store = new ClientSessionStore();
    expect(store.applyEnvelope(envelope("session-1", 2, "A"))).toBe(true);
    expect(store.applyEnvelope(envelope("session-1", 2, "A"))).toBe(true);
    expect(store.applyEnvelope(envelope("session-1", 2, "B"))).toBe(false);
    expect(store.get("session-1")).toMatchObject({ status: "stale", liveGap: true });
    expect(store.get("session-1").snapshot?.metadata.title).toBe("A");
  });

  it("retains projection values from the initial empty-journal envelope", () => {
    const store = new ClientSessionStore();
    expect(store.applyEnvelope(envelope("session-empty", -1, "Empty"))).toBe(true);
    expect(store.get("session-empty").projectionValues.metadata).toMatchObject({ title: "Empty" });
    expect(store.get("session-empty").projectionRevisions.metadata).toBe(-1);
  });
});

it("requests an authoritative snapshot when recovery commits buffered tool results", () => {
  const store = new ClientSessionStore();
  store.applyEnvelope(envelope("s", -1, null));
  const apply = (seq: number, type: string) => store.applyJournalUpdate({ sessionId: "s", throughJournalSeq: seq, values: {},
    event: { ...journalEvent(seq), type, data: { repairId: "r", callId: "c", outcome: "not-started" } } });
  expect(apply(0, "recovery/start")).toBe(true);
  expect(apply(1, "tool/recovery-outcome")).toBe(true);
  expect(apply(2, "turn/end")).toBe(true);
  expect(apply(3, "recovery/committed")).toBe(false);
  expect(store.get("s").snapshot?.throughJournalSeq).toBe(2);
});

it("accepts message surfaces after recovery/committed", () => {
  const store = new ClientSessionStore(); store.applyEnvelope(envelope("recovered", -1, null));
  for (const [seq, type] of ["recovery/start", "recovery/committed", "user/message"].entries()) {
    expect(store.applyJournalUpdate({ sessionId: "recovered", throughJournalSeq: seq, values: {}, event: {
      recordKind: "event", seq, type, eventVersion: 1, criticality: "core", time: "2026-10-04T00:00:00.000Z", source: { kind: "runtime" }, provenance: { emitter: "runtime" },
      data: type === "user/message" ? { messageId: "next", content: "after recovery" } : {},
      surface: type === "user/message" ? { kind: "append" } : null,
    } })).toBe(true);
  }
  expect(store.get("recovered").snapshot?.messages).toEqual([expect.objectContaining({ messageId: "next", content: "after recovery" })]);
});
