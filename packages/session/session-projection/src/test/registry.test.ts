import { describe, expect, it } from "vitest";
import { createCoreCodecRegistry, SessionJournal, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { SessionProjectionRegistry } from "../registry.js";

const source = { ownerPluginId: "@actspace/core" } as const;

function eventJournal(): SessionEventEnvelopeV1[] {
  const journal = new SessionJournal({ registry: createCoreCodecRegistry(), now: () => "2026-08-30T00:00:00.000Z" });
  journal.append({ type: "turn/start", eventVersion: 1, source, data: { turnId: "turn-1" }, surface: null });
  journal.append({ type: "user/message", eventVersion: 1, source, data: { messageId: "user-1", content: "hello" }, surface: { kind: "append" } });
  journal.append({ type: "turn/end", eventVersion: 1, source, data: { turnId: "turn-1" }, surface: null });
  return [...journal.events];
}

describe("SessionProjectionRegistry", () => {
  it("folds restored tails without intermediate views and rejects gaps atomically", () => {
    let views = 0;
    const make = () => {
      const registry = new SessionProjectionRegistry();
      registry.register({ key: "count", stateVersion: 1, init: () => 0,
        apply: state => state + 1, view: state => { views++; return state; } });
      return registry;
    };
    const sequential = make();
    const events = eventJournal();
    sequential.apply("s", events[0]);
    const batch = make();
    batch.restore("s", sequential.checkpoint("s"));
    const before = views;
    batch.replayTail("s", events.slice(1));
    expect(views).toBe(before);
    events.slice(1).forEach(event => { sequential.apply("s", event); });
    expect(batch.checkpoint("s")).toEqual(sequential.checkpoint("s"));
    expect(batch.snapshot("s")).toEqual(sequential.snapshot("s"));
    const checkpoint = batch.checkpoint("s");
    expect(() => batch.replayTail("s", [{ ...events[0], seq: 4 }])).toThrow("gap");
    expect(batch.checkpoint("s")).toEqual(checkpoint);
  });

  it("keeps incomplete transactions pending across a checkpoint and commits their tail together", () => {
    const make = () => {
      const registry = new SessionProjectionRegistry();
      registry.register({ key: "types", stateVersion: 1, init: () => [] as string[], apply: (state, event) => [...state, event.type], view: state => state });
      return registry;
    };
    const base = eventJournal()[0];
    const events = ["compaction/start", "compaction/summary", "compaction/end"].map((type, seq) => ({ ...base, type, seq, data: { compactionId: "c" } }));
    const sequential = make();
    events.slice(0, 2).forEach(event => { sequential.apply("s", event); });
    const batch = make(); batch.restore("s", sequential.checkpoint("s"));
    expect(batch.snapshot("s").values.types).toEqual([]);
    batch.replayTail("s", events.slice(2));
    sequential.apply("s", events[2]);
    expect(batch.checkpoint("s")).toEqual(sequential.checkpoint("s"));
    expect(batch.snapshot("s").values.types).toEqual(events.map(event => event.type));
  });

  it("checkpoints internal state and rejects asynchronous views", () => {
    const registry = new SessionProjectionRegistry();
    registry.register({ key: "count", stateVersion: 1, init: () => ({ count: 0, secretState: 4 }), apply: state => ({ ...state, count: state.count + 1 }), view: state => state.count });
    registry.sync("s", eventJournal());
    const checkpoint = registry.checkpoint("s");
    (checkpoint.rows.count.state as { count: number }).count = 99;
    expect(registry.snapshot("s").values.count).toBe(3);
    const restored = new SessionProjectionRegistry();
    restored.register({ key: "count", stateVersion: 1, init: () => ({ count: 0, secretState: 4 }), apply: state => state, view: state => state.count });
    restored.restore("s", registry.checkpoint("s"));
    expect(restored.snapshot("s")).toEqual(registry.snapshot("s"));
    const invalid = new SessionProjectionRegistry();
    invalid.register({ key: "bad", stateVersion: 1, init: () => 0, apply: state => state, view: (() => Promise.resolve(1)) as never });
    expect(() => invalid.snapshot("s")).toThrow("plain JSON");
  });

  it("replays per-session cells, ignores unrelated events by reference, and publishes one change", () => {
    const registry = new SessionProjectionRegistry();
    registry.register({
      key: "count",
      stateVersion: 1,
      init: () => 0,
      apply: (state, event) => event.type === "user/message" ? state + 1 : state,
      view: (state) => state,
    });
    const changes: unknown[] = [];
    registry.onChanged("session-1", (change) => changes.push(change));
    const events = eventJournal();
    registry.sync("session-1", [events[0]]);
    expect(registry.apply("session-1", events[1])).not.toBeNull();
    expect(registry.apply("session-1", events[2])).toBeNull();
    expect(registry.snapshot("session-1")).toMatchObject({ sessionId: "session-1", throughJournalSeq: 2, values: { count: 1 } });
    expect(changes).toHaveLength(1);
  });

  it("supports late registration and rejects non-contiguous event input", () => {
    const registry = new SessionProjectionRegistry();
    const events = eventJournal();
    registry.sync("session-1", events);
    registry.register({
      key: "messages",
      stateVersion: 1,
      init: () => [] as string[],
      apply: (state, event) => event.type === "user/message" ? [...state, "user-1"] : state,
      view: (state) => state,
    });
    expect(registry.snapshot("session-1").values.messages).toEqual(["user-1"]);
    expect(() => registry.sync("session-1", [events[1]])).toThrow("contiguous");
  });

  it("rejects mutating reducers without advancing or contaminating committed state", () => {
    const registry = new SessionProjectionRegistry();
    registry.register({ key: "count", stateVersion: 1, init: () => ({ count: 0 }), apply: state => { state.count++; throw new Error("broken reducer"); }, view: state => state });
    registry.ensureSession("s");
    expect(() => registry.apply("s", eventJournal()[0])).toThrow();
    expect(registry.snapshot("s")).toMatchObject({ throughJournalSeq: -1, values: { count: { count: 0 } } });
  });

  it("fails duplicate keys and event gaps without mutating the cell", () => {
    const registry = new SessionProjectionRegistry();
    registry.register({ key: "count", stateVersion: 1, init: () => 0, apply: (state) => state + 1, view: (state) => state });
    expect(() => registry.register({ key: "count", stateVersion: 1, init: () => 0, apply: (state) => state, view: (state) => state })).toThrow("Duplicate projection key");
    const events = eventJournal();
    registry.sync("session-1", [events[0]]);
    expect(registry.apply("session-1", events[0])).toBeNull();
    expect(() => registry.apply("session-1", { ...events[0], time: "2026-08-30T00:00:01.000Z" })).toThrow("resync");
    expect(registry.snapshot("session-1").throughJournalSeq).toBe(0);
  });
});

describe("a reducer with applyMany", () => {
  // 记下每次是怎么叫到这个 reducer 的：`many:1,2` 是一次拿到 seq 1、2 两条，`one:1` 是逐条。
  function recording(calls: string[], accepts?: (event: SessionEventEnvelopeV1) => boolean) {
    const registry = new SessionProjectionRegistry(accepts);
    const definition = {
      key: "types", stateVersion: 1, init: () => [] as readonly string[], view: (state: readonly string[]) => state,
      apply: (state: readonly string[], event: SessionEventEnvelopeV1) => { calls.push(`one:${event.seq}`); return [...state, event.type]; },
      applyMany: (state: readonly string[], events: readonly SessionEventEnvelopeV1[]) => {
        calls.push(`many:${events.map(event => event.seq).join(",")}`);
        return events.length === 0 ? state : [...state, ...events.map(event => event.type)];
      },
    };
    return { registry, definition };
  }

  it("gets a replayed run in one call: on sync, on a restored tail, and when registered late", () => {
    const events = eventJournal();
    const calls: string[] = [];
    const live = recording(calls);
    live.registry.register(live.definition);
    for (const event of events) live.registry.apply("s", event);
    expect(calls).toEqual(["one:0", "one:1", "one:2"]);

    calls.length = 0;
    const synced = recording(calls);
    synced.registry.register(synced.definition);
    synced.registry.sync("s", events);
    expect(calls).toEqual(["many:0,1,2"]);
    expect(synced.registry.checkpoint("s")).toEqual(live.registry.checkpoint("s"));

    calls.length = 0;
    const prefix = recording([]);
    prefix.registry.register(prefix.definition);
    prefix.registry.sync("s", events.slice(0, 1));
    const tail = recording(calls);
    tail.registry.register(tail.definition);
    tail.registry.restore("s", prefix.registry.checkpoint("s"));
    tail.registry.replayTail("s", events.slice(1));
    expect(calls).toEqual(["many:1,2"]);
    expect(tail.registry.checkpoint("s")).toEqual(live.registry.checkpoint("s"));

    calls.length = 0;
    const late = recording(calls);
    late.registry.sync("s", events);
    late.registry.register(late.definition);
    expect(calls).toEqual(["many:0,1,2"]);
    expect(late.registry.snapshot("s").values.types).toEqual(live.registry.snapshot("s").values.types);
  });

  it("gets only the events a per-event fold would get: committed transactions, accepted types", () => {
    const base = eventJournal()[0];
    const types = ["turn/start", "compaction/start", "compaction/summary", "compaction/end", "user/message", "compaction/start", "compaction/summary"];
    const events = types.map((type, seq) => ({ ...base, type, seq, data: { compactionId: seq < 4 ? "done" : "open" } }));
    const calls: string[] = [];
    const { registry, definition } = recording(calls, event => event.type !== "user/message");
    registry.register(definition);
    registry.sync("s", events);
    // seq 4 不被接受；seq 5、6 是还没结束的事务，留在 pending 里。
    expect(calls).toEqual(["many:0,1,2,3"]);
    expect(registry.checkpoint("s").pending.map(event => event.seq)).toEqual([5, 6]);
    calls.length = 0;
    registry.replayTail("s", [{ ...base, type: "compaction/end", seq: 7, data: { compactionId: "open" } }]);
    expect(calls).toEqual(["many:5,6,7"]);
  });

  it("has its result frozen before the next reducer call sees it", () => {
    const seen: boolean[] = [];
    const registry = new SessionProjectionRegistry();
    registry.register<{ readonly nested: { readonly count: number } }>({
      key: "nested", stateVersion: 1, init: () => ({ nested: { count: 0 } }), view: state => state,
      apply: (state, _event) => { seen.push(Object.isFrozen(state) && Object.isFrozen(state.nested)); return { nested: { count: state.nested.count + 1 } }; },
      applyMany: (state, events) => ({ nested: { count: state.nested.count + events.length } }),
    });
    const events = eventJournal();
    registry.sync("s", events.slice(0, 2));
    registry.apply("s", events[2]);
    expect(seen).toEqual([true]);
    expect(registry.snapshot("s").values.nested).toEqual({ nested: { count: 3 } });
  });

  it("leaves the cell untouched when it throws, and is rejected at registration when it is not a function", () => {
    const events = eventJournal();
    const registry = new SessionProjectionRegistry();
    registry.register({ key: "count", stateVersion: 1, init: () => 0, view: state => state, apply: state => state + 1,
      applyMany: (state, run) => { if (run.some(event => event.type === "turn/end")) throw new Error("broken bulk reducer"); return state + run.length; } });
    registry.sync("s", events.slice(0, 1));
    const before = registry.checkpoint("s");
    expect(() => registry.replayTail("s", events.slice(1))).toThrow("broken bulk reducer");
    expect(registry.checkpoint("s")).toEqual(before);
    expect(() => new SessionProjectionRegistry().register({ key: "bad", stateVersion: 1, init: () => 0, view: state => state, apply: state => state, applyMany: "yes" as never })).toThrow("applyMany");
  });
});

it("decides which events a replay folds once per event, not once per event for every reducer", () => {
  let asked = 0;
  const registry = new SessionProjectionRegistry(() => { asked += 1; return true; });
  for (const key of ["a", "b", "c", "d"]) registry.register({ key, stateVersion: 1, init: () => 0, apply: state => state + 1, view: state => state });
  const events = eventJournal();
  registry.sync("s", events);
  expect(asked).toBe(events.length);
  expect(registry.snapshot("s").values).toEqual({ a: 3, b: 3, c: 3, d: 3 });
});

it("sealed runtime cells retain no replay bodies and require resync for evicted duplicate proofs", () => {
  const registry = new SessionProjectionRegistry();
  registry.register({ key: "count", stateVersion: 1, init: () => 0, apply: state => state + 1, view: state => state });
  registry.seal();
  const base = eventJournal()[0];
  for (let seq = 0; seq < 1000; seq++) registry.apply("s", { ...base, seq });
  expect(registry.retainedEventCount("s")).toBe(0);
  expect(registry.snapshot("s").values.count).toBe(1000);
  expect(registry.apply("s", { ...base, seq: 999 })).toBeNull();
  expect(() => registry.apply("s", { ...base, seq: 999, time: "different" })).toThrow("resync");
  expect(() => registry.apply("s", base)).toThrow("resync");
  expect(() => registry.register({ key: "late", stateVersion: 1, init: () => 0, apply: state => state, view: state => state })).toThrow("sealing");
});
