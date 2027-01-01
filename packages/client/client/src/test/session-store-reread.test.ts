import { describe, expect, it, vi } from "vitest";
import { ClientSessionStore } from "../sessions/session.js";
import type { RuntimeLiveEvent, RuntimeSessionSnapshot, RuntimeSessionUpdate } from "@actspace/shared/runtime-v2";

type Envelope = Parameters<ClientSessionStore["applyEnvelope"]>[0];

function journalEvent(seq: number) {
  return { recordKind: "event" as const, seq, type: "assistant/chunk", eventVersion: 1, criticality: "core" as const, time: "2026-10-06T00:00:00.000Z", source: { kind: "runtime" as const }, data: { text: `chunk ${seq}` }, surface: null, provenance: { emitter: "runtime" as const } };
}

/** What the service returns for a Session at `revision`: every event, message and tool up to it. */
function read(revision: number): Envelope {
  const metadata = { title: "Build", pinned: false, archived: false };
  const todos = [{ id: "t1", content: "ship", status: "pending" }];
  const snapshot = {
    kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: "2026-08-30T00:00:00.000Z", updatedAt: "2026-08-30T00:00:00.000Z", workspaceRoot: null, throughJournalSeq: revision, permissionMode: "default", accessState: "read-write",
    metadata, pendingInbox: [], todos, delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    messages: Array.from({ length: revision + 1 }, (_, index) => ({ kind: "assistant", messageId: `m${index}`, content: [{ type: "text", text: `message ${index}` }] })),
    tools: Array.from({ length: revision + 1 }, (_, index) => ({ callId: `c${index}`, name: "bash", status: "completed", input: { command: `echo ${index}` } })),
  } as unknown as RuntimeSessionSnapshot;
  // The service answers each read with fresh objects; the copy stands in for the IPC boundary.
  return structuredClone({
    kind: "session-projection", schemaVersion: 1, sessionId: "s", throughJournalSeq: revision, snapshot, values: { metadata, todos },
    activeMessageIds: snapshot.messages.map(message => message.messageId), deferredToolCalls: ["c0"],
    window: { events: Array.from({ length: revision + 1 }, (_, index) => journalEvent(index)), fromSeq: 0, throughJournalSeq: revision, beforeSeq: null, turnOffset: 0, requestOffset: 0 },
  }) as unknown as Envelope;
}

function update(seq: number): RuntimeSessionUpdate {
  return { sessionId: "s", throughJournalSeq: seq, values: {}, event: journalEvent(seq) } as unknown as RuntimeSessionUpdate;
}

function loaded(revision: number) {
  const store = new ClientSessionStore();
  store.applyEnvelope(read(revision));
  const published = vi.fn();
  store.subscribe(published);
  return { store, published };
}

describe("reading a Session again", () => {
  it("publishes nothing however many times an unchanged Session is read again", () => {
    const { store, published } = loaded(200);
    const cell = store.get("s");
    for (let round = 0; round < 25; round++) expect(store.applyEnvelope(read(200))).toBe(true);
    expect(published).not.toHaveBeenCalled();
    expect(store.get("s")).toBe(cell);
  });

  it("keeps the published objects when the read arrives behind live updates", () => {
    const { store, published } = loaded(50);
    store.applyJournalUpdate(update(51));
    store.applyJournalUpdate(update(52));
    const cell = store.get("s");
    published.mockClear();
    expect(store.applyEnvelope(read(50))).toBe(true);
    expect(published).not.toHaveBeenCalled();
    expect(store.get("s")).toBe(cell);
    expect(cell.window?.throughJournalSeq).toBe(52);
  });

  it("clears a stale mark with one notification and the same content objects", () => {
    const { store, published } = loaded(20);
    const before = store.get("s");
    const resync: RuntimeLiveEvent = { kind: "resync-required", schemaVersion: 1, runtimeInstanceId: "runtime-1", liveSeq: 1, throughJournalSeq: -1, sessionId: "s", message: "resync" };
    store.applyLiveEvent(resync);
    expect(store.get("s").status).toBe("stale");
    published.mockClear();
    expect(store.applyEnvelope(read(20))).toBe(true);
    const after = store.get("s");
    expect(published).toHaveBeenCalledTimes(1);
    expect(after).toMatchObject({ status: "ready", liveGap: false });
    expect(after.snapshot).toBe(before.snapshot);
    expect(after.window).toBe(before.window);
    expect(after.projectionValues).toBe(before.projectionValues);
    expect(after.deferredToolCalls).toBe(before.deferredToolCalls);
  });

  it("still takes a change the service made without advancing the Journal", () => {
    const { store, published } = loaded(20);
    const before = store.get("s");
    const changed = read(20);
    const next = { ...changed, snapshot: { ...changed.snapshot, updatedAt: "2026-09-01T00:00:00.000Z" }, deferredToolCalls: ["c0", "c1"] } as Envelope;
    expect(store.applyEnvelope(next)).toBe(true);
    const after = store.get("s");
    expect(published).toHaveBeenCalledTimes(1);
    expect(after.snapshot?.updatedAt).toBe("2026-09-01T00:00:00.000Z");
    expect(after.deferredToolCalls).toEqual(["c0", "c1"]);
    expect(after.window).toBe(before.window);
  });

  it("keeps earlier pages the cell already merged when the latest page is read again", () => {
    const { store, published } = loaded(30);
    const cell = store.get("s");
    const latest = read(30);
    const tail = { ...latest, window: { ...latest.window, events: latest.window.events.slice(20), fromSeq: 20, beforeSeq: 19 } } as Envelope;
    expect(store.applyEnvelope(tail)).toBe(true);
    expect(published).not.toHaveBeenCalled();
    expect(store.get("s")).toBe(cell);
    expect(store.get("s").window?.events).toHaveLength(31);
  });

  it("replaces the content when the read is ahead of the cell", () => {
    const { store, published } = loaded(20);
    const before = store.get("s");
    expect(store.applyEnvelope(read(22))).toBe(true);
    const after = store.get("s");
    expect(published).toHaveBeenCalledTimes(1);
    expect(after.snapshot).not.toBe(before.snapshot);
    expect(after.snapshot?.messages).toHaveLength(23);
    expect(after.window?.events).toHaveLength(23);
  });

  it("leaves a notification another change in the same batch is waiting for", () => {
    const { store, published } = loaded(20);
    store.batch(() => {
      store.applyProjectionValue({ sessionId: "s", key: "extra", throughJournalSeq: 20, value: 1 });
      const repeat = read(20);
      store.applyEnvelope({ ...repeat, values: { ...repeat.values, extra: 1 } } as Envelope);
    });
    expect(published).toHaveBeenCalledTimes(1);
  });
});

it("reuses a matching tail without indexing earlier events and still accepts same-revision edits", () => {
  const { store, published } = loaded(2000);
  const cell = store.get("s");
  const latest = read(2000);
  const tail = { ...latest, window: { ...latest.window, events: latest.window.events.slice(-5), fromSeq: 1996, beforeSeq: 1995 } } as Envelope;
  const spy = vi.spyOn(cell.window!.events, "map");
  try {
    expect(store.applyEnvelope(tail)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
    expect(store.get("s")).toBe(cell);
  } finally { spy.mockRestore(); }
  const changed = { ...tail, window: { ...tail.window, events: [
    ...tail.window.events.slice(0, -1), { ...journalEvent(2000), data: { text: "edited" } },
  ] }, activeMessageIds: tail.activeMessageIds.slice(1) } as Envelope;
  expect(store.applyEnvelope(changed)).toBe(true);
  expect(store.get("s").window?.events.at(-1)?.data).toEqual({ text: "edited" });
  expect(store.get("s").snapshot?.messages).toHaveLength(2000);
  expect(published).toHaveBeenCalledOnce();
});
