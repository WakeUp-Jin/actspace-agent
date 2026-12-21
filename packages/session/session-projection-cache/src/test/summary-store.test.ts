import { expect, it } from "vitest";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import type { SessionStorage } from "@actspace/session-storage";
import { MemorySessionStorage } from "@actspace/session-storage/testing";
import type { RuntimeGlobalSessionSummary } from "@actspace/shared/runtime-v2";
import { SessionSummaryStore } from "../index.js";

const summary = (sessionId: string, title: string) => ({ sessionId, title }) as unknown as RuntimeGlobalSessionSummary;

/** A backend that names Journal versions and keeps derived data; `versions` is what is "on disk" now. */
function backend() {
  const versions = new Map<string, string>();
  const derived = new Map<string, string>();
  const counts = { checks: 0, reads: 0, writes: 0 };
  let failWrites = 0;
  const storage = {
    fingerprint: async (sessionId: string) => { counts.checks++; return versions.get(sessionId) ?? null; },
    readDerived: async (name: string) => { counts.reads++; return derived.get(name) ?? null; },
    writeDerived: async (name: string, content: string) => { if (failWrites-- > 0) throw new Error("disk full"); counts.writes++; derived.set(name, content); },
  } as unknown as SessionStorage;
  const open = (key = "k1") => SessionSummaryStore.for(storage, () => key)!;
  const saved = () => JSON.parse(derived.get("session-summaries")!) as { version: number; key: string; sessions: { fingerprint: string; summary: { sessionId: string; title: string } }[] };
  return { storage, versions, derived, counts, open, saved, failNextWrite: () => { failWrites = 1; } };
}

it("hands a summary back only while the Journal is at the version it was folded from", async () => {
  const { versions, counts, open } = backend();
  const store = open();
  versions.set("a", "v1");
  expect(await store.current("a")).toBeUndefined();
  store.record("v1", summary("a", "one"));
  expect(await store.current("a")).toEqual(summary("a", "one"));
  expect(await store.current("a")).toEqual(summary("a", "one"));
  versions.set("a", "v2");
  expect(await store.current("a")).toBeUndefined();
  // A summary folded from another version says nothing about this one, even if the old version came back.
  versions.set("a", "v1");
  expect(await store.current("a")).toBeUndefined();
  store.record("v1", summary("a", "again"));
  expect(await store.current("a")).toEqual(summary("a", "again"));
  versions.delete("a");
  expect(await store.current("a")).toBeUndefined();
  // One backend check for each answer about a kept summary; a Session without one costs none.
  expect(counts.checks).toBe(5);
});

it("what one run saved, the next run hands back without the Journal being read", async () => {
  const { versions, counts, open, saved } = backend();
  versions.set("a", "v1"); versions.set("b", "v7");
  const first = open();
  first.record("v1", summary("a", "one"));
  first.record("v7", summary("b", "two"));
  await first.save();
  expect(saved()).toEqual({ version: 1, key: "k1", sessions: [{ fingerprint: "v1", summary: summary("a", "one") }, { fingerprint: "v7", summary: summary("b", "two") }] });

  const second = open();
  expect(await second.current("a")).toEqual(summary("a", "one"));
  versions.set("b", "v8");
  expect(await second.current("b")).toBeUndefined();
  // The stale one is dropped from the saved copy too.
  await second.save();
  expect(saved().sessions.map(entry => entry.summary.sessionId)).toEqual(["a"]);
  expect(counts.reads).toBe(2);
});

it("writes only when something changed", async () => {
  const { versions, counts, open } = backend();
  versions.set("a", "v1");
  const first = open();
  await first.save();
  expect(counts.writes).toBe(0);
  first.record("v1", summary("a", "one"));
  await Promise.all([first.save(), first.save()]);
  first.record("v1", summary("a", "one"));
  await first.save();
  expect(counts.writes).toBe(1);

  const second = open();
  expect(await second.current("a")).toEqual(summary("a", "one"));
  second.retain(["a"]);
  await second.save();
  expect(counts.writes).toBe(1);
});

it.each([
  ["folded under another key", (text: string) => text, "k2"],
  ["of another format", (text: string) => text.replace('"version":1', '"version":2'), "k1"],
  ["that is cut short", (text: string) => text.slice(0, text.length / 2), "k1"],
  ["that is not a summary list", () => JSON.stringify({ version: 1, key: "k1", sessions: { a: 1 } }), "k1"],
  ["that is not JSON", () => "\u0000\u0000", "k1"],
])("ignores a saved copy %s and replaces it on the next save", async (_name, damage, key) => {
  const { versions, derived, open, saved } = backend();
  versions.set("a", "v1"); versions.set("b", "v1");
  const first = open();
  first.record("v1", summary("a", "one"));
  await first.save();
  derived.set("session-summaries", damage(derived.get("session-summaries")!));

  const second = open(key);
  expect(await second.current("a")).toBeUndefined();
  second.record("v1", summary("b", "two"));
  await second.save();
  expect(saved()).toEqual({ version: 1, key, sessions: [{ fingerprint: "v1", summary: summary("b", "two") }] });
});

it("skips saved entries that are not a fingerprint and a summary, and keeps the rest", async () => {
  const { versions, derived, open } = backend();
  versions.set("a", "v1"); versions.set("b", "v1");
  derived.set("session-summaries", JSON.stringify({ version: 1, key: "k1", sessions: [null, 7, { fingerprint: "v1" }, { summary: summary("b", "no fingerprint") }, { fingerprint: 3, summary: summary("b", "bad fingerprint") }, { fingerprint: "v1", summary: summary("a", "one") }] }));
  const store = open();
  expect(await store.current("a")).toEqual(summary("a", "one"));
  expect(await store.current("b")).toBeUndefined();
});

it("a summary recorded in this run wins over the saved one, whichever is seen first", async () => {
  const { versions, open, saved } = backend();
  versions.set("a", "v1");
  const first = open();
  first.record("v1", summary("a", "old"));
  await first.save();

  versions.set("a", "v2");
  const recordedBeforeLoad = open();
  recordedBeforeLoad.record("v2", summary("a", "new"));
  expect(await recordedBeforeLoad.current("a")).toEqual(summary("a", "new"));

  const recordedAfterLoad = open();
  expect(await recordedAfterLoad.current("a")).toBeUndefined();
  recordedAfterLoad.record("v2", summary("a", "new"));
  expect(await recordedAfterLoad.current("a")).toEqual(summary("a", "new"));
  await recordedAfterLoad.save();
  expect(saved().sessions).toEqual([{ fingerprint: "v2", summary: summary("a", "new") }]);
});

it("a run that never listed Sessions adds what it closed to what earlier runs kept", async () => {
  const { versions, open, saved } = backend();
  for (const id of ["a", "b", "c"]) versions.set(id, "v1");
  const first = open();
  first.record("v1", summary("a", "one"));
  first.record("v1", summary("b", "two"));
  await first.save();

  const second = open();
  second.record("v1", summary("c", "three"));
  await second.save();
  expect(saved().sessions.map(entry => entry.summary.sessionId).sort()).toEqual(["a", "b", "c"]);
});

it("forgets Sessions that no longer exist", async () => {
  const { versions, open, saved } = backend();
  for (const id of ["a", "b", "c"]) versions.set(id, "v1");
  const store = open();
  for (const id of ["a", "b", "c"]) store.record("v1", summary(id, id));
  await store.save();
  store.retain(["a", "c", "never-kept"]);
  expect(await store.current("b")).toBeUndefined();
  await store.save();
  expect(saved().sessions.map(entry => entry.summary.sessionId)).toEqual(["a", "c"]);
});

it("pairs a closing Session's summary with the version on disk, or keeps nothing", async () => {
  const { versions, open } = backend();
  const store = open();
  let asked = 0;
  // No version to vouch for: the summary is not even computed.
  await store.recordWritten("a", () => { asked++; return summary("a", "one"); });
  expect(asked).toBe(0);
  versions.set("a", "v1");
  // The caller finds that what it would summarize is no longer what was written.
  await store.recordWritten("a", () => { asked++; return undefined; });
  expect(await store.current("a")).toBeUndefined();
  await store.recordWritten("a", () => { asked++; return summary("a", "one"); });
  expect(asked).toBe(2);
  expect(await store.current("a")).toEqual(summary("a", "one"));
});

it("never fails its caller: a backend that throws reads as no summary, and a failed save is tried again", async () => {
  const { storage, versions, counts, open, saved, failNextWrite } = backend();
  versions.set("a", "v1");
  const store = open();
  store.record("v1", summary("a", "one"));
  failNextWrite();
  await expect(store.save()).resolves.toBeUndefined();
  expect(counts.writes).toBe(0);
  await store.save();
  expect(saved().sessions).toHaveLength(1);

  const broken = SessionSummaryStore.for({ ...storage, fingerprint: async () => { throw new Error("closed"); }, readDerived: async () => { throw new Error("closed"); } } as unknown as SessionStorage, () => "k1")!;
  broken.record("v1", summary("a", "one"));
  expect(await broken.current("a")).toBeUndefined();
  await expect(broken.recordWritten("a", () => summary("a", "one"))).resolves.toBeUndefined();
});

it("is absent for a backend that cannot name Journal versions or keep derived data", () => {
  expect(SessionSummaryStore.for(new MemorySessionStorage(createCoreCodecRegistry()), () => "k1")).toBeUndefined();
  const { storage } = backend();
  for (const missing of ["fingerprint", "readDerived", "writeDerived"]) expect(SessionSummaryStore.for({ ...storage, [missing]: undefined } as unknown as SessionStorage, () => "k1")).toBeUndefined();
});
