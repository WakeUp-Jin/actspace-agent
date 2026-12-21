import type { Stats } from "node:fs";
import { appendFile, mkdtemp, readdir, readFile, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCoreCodecRegistry, createSessionHeader, SessionJournal, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { JsonlSessionStorage } from "../storage.js";

// Count what really comes off the disk, so "a fingerprint costs one bounded read" is a measured property.
const reads = vi.hoisted(() => ({ calls: 0, bytes: 0 }));
// When set, every stat of an opened Journal answers this instead: what a reader sees when a write
// lands in the same timestamp tick as the previous read (size and timestamps do not move).
const heldStat = vi.hoisted(() => ({ value: null as Stats | null }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      return new Proxy(handle, { get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "readFile") return async (...a: unknown[]) => { const buffer = await (value as Function).apply(target, a) as Buffer; reads.calls++; reads.bytes += buffer.length; return buffer; };
        if (key === "read") return async (...a: unknown[]) => { const result = await (value as Function).apply(target, a) as { bytesRead: number }; reads.calls++; reads.bytes += result.bytesRead; return result; };
        if (key === "stat") return async () => heldStat.value ?? await target.stat();
        return typeof value === "function" ? value.bind(target) : value;
      } });
    },
  };
});

const registry = createCoreCodecRegistry();
let dataRoot: string;
let storage: JsonlSessionStorage;
let journal: SessionJournal;
beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "jsonl-fingerprint-"));
  storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  journal = new SessionJournal({ registry });
  reads.calls = 0; reads.bytes = 0;
  heldStat.value = null;
});
afterEach(async () => { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); });

const header = (id: string) => createSessionHeader({ sessionId: id, createdAt: "2026-12-21T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
function titleEvent(title: string): SessionEventEnvelopeV1 {
  return journal.append({ type: "session/title-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { title }, surface: null });
}
const rows = (titles: readonly string[]) => titles.map(title => JSON.stringify(titleEvent(title)) + "\n").join("");
async function createSession(id: string, titles: readonly string[] = []): Promise<string> {
  journal = new SessionJournal({ registry });
  await (await storage.create(header(id))).close();
  const path = storage.journalPath(id);
  if (titles.length) await appendFile(path, rows(titles));
  return path;
}
const long = (count: number) => Array.from({ length: count }, (_, index) => `${index}${"x".repeat(500)}`);

it("costs one read of the last 4 KiB however large the Journal is, and names the version a full read saw", async () => {
  const sizes: number[] = [];
  for (const [id, count] of [["small", 200], ["large", 2_000]] as const) {
    const path = await createSession(id, long(count));
    const snapshot = await storage.inspect(id);
    sizes.push((await stat(path)).size);
    reads.calls = 0; reads.bytes = 0;
    const fingerprint = await storage.fingerprint(id);
    expect([reads.calls, reads.bytes]).toEqual([1, 4096]);
    expect(fingerprint).toBe(snapshot.fingerprint);
    expect(fingerprint).toEqual(expect.any(String));
  }
  // Control: the two Journals really differ in size by an order of magnitude.
  expect(sizes[1]).toBeGreaterThan(sizes[0]! * 9);
});

it("covers a Journal smaller than the window whole", async () => {
  const path = await createSession("tiny", ["a", "b"]);
  const snapshot = await storage.inspect("tiny");
  reads.calls = 0; reads.bytes = 0;
  expect(await storage.fingerprint("tiny")).toBe(snapshot.fingerprint);
  expect(reads.bytes).toBe((await stat(path)).size);
});

it("stays the same while the Journal does, across providers on the same data", async () => {
  await createSession("stable", ["a", "b"]);
  const first = await storage.fingerprint("stable");
  expect(await storage.fingerprint("stable")).toBe(first);
  const later = new JsonlSessionStorage({ dataRoot, runtimeId: "later", registry });
  try {
    expect(await later.fingerprint("stable")).toBe(first);
    expect((await later.inspect("stable")).fingerprint).toBe(first);
  } finally { await later.close(); }
});

it.each([
  ["an append", async (path: string) => { await appendFile(path, rows(["added"])); }],
  ["a truncation to an earlier event", async (path: string) => { const lines = (await readFile(path, "utf8")).split("\n"); await truncate(path, Buffer.byteLength(lines.slice(0, 2).join("\n") + "\n")); }],
  ["a same-size edit", async (path: string) => { await writeFile(path, (await readFile(path, "utf8")).replace("bbbb", "zzzz")); }],
  ["a same-size edit in the timestamp tick of the last read", async (path: string) => { heldStat.value = await stat(path); await writeFile(path, (await readFile(path, "utf8")).replace("bbbb", "zzzz")); }],
  ["another file renamed over it", async (path: string) => { await writeFile(`${path}.next`, await readFile(path)); await rename(`${path}.next`, path); }],
])("changes with %s, to what a full read of the new version carries", async (_name, change) => {
  const path = await createSession("changing", ["aaaa", "bbbb"]);
  const before = await storage.fingerprint("changing");
  expect(before).toBe((await storage.inspect("changing")).fingerprint);
  await change(path);
  const after = await storage.fingerprint("changing");
  expect(after).toEqual(expect.any(String));
  expect(after).not.toBe(before);
  expect(after).toBe((await storage.inspect("changing")).fingerprint);
});

it("is null when there is no version to vouch for, and a damaged Journal's snapshot carries none", async () => {
  expect(await storage.fingerprint("missing")).toBeNull();

  const empty = await createSession("empty");
  await truncate(empty, 0);
  expect(await storage.fingerprint("empty")).toBeNull();

  const torn = await createSession("torn", ["a"]);
  await appendFile(torn, '{"recordKind":"event","seq":1,');
  expect(await storage.fingerprint("torn")).toBeNull();
  expect(await storage.inspect("torn")).not.toHaveProperty("fingerprint");

  // Whole lines, so the file has a version; but a read that could not validate them vouches for nothing.
  const invalid = await createSession("invalid", ["a"]);
  await appendFile(invalid, "not json\n");
  expect(await storage.inspect("invalid")).toMatchObject({ integrity: "repair-required" });
  expect(await storage.inspect("invalid")).not.toHaveProperty("fingerprint");
});

it("with this provider's writer open, names what that writer left and nothing else", async () => {
  let armed = false;
  let entered!: () => void; let release!: () => void;
  const atSync = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const owning = new JsonlSessionStorage({ dataRoot, runtimeId: "owner", registry, writerHooks: { before: async operation => { if (armed && operation === "file-fsync") { entered(); await gate; } } } });
  try {
    const writer = await owning.create(header("owned"));
    const created = await owning.fingerprint("owned");
    expect(created).toBe((await owning.inspect("owned")).fingerprint);

    // A write on its way to the disk is waited for: the answer never names a half-written version.
    armed = true;
    const appending = writer.append([titleEvent("one")]);
    await atSync;
    let answered = false;
    const pending = owning.fingerprint("owned").then(value => { answered = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(answered).toBe(false);
    armed = false; release(); await appending;
    const written = await pending;
    expect(written).toEqual(expect.any(String));
    expect(written).not.toBe(created);
    expect(written).toBe((await owning.inspect("owned")).fingerprint);

    // The same bytes read through a reader of the same provider, which sees a prefix, carry no fingerprint.
    const reader = await owning.open("owned", "read");
    expect(await reader.read()).not.toHaveProperty("fingerprint");
    expect((await writer.read()).fingerprint).toBe(written);
    await reader.close();

    // Something else appended behind the writer: the provider no longer knows what the file holds.
    await appendFile(owning.journalPath("owned"), rows(["foreign"]));
    expect(await owning.fingerprint("owned")).toBeNull();
    await writer.close();
    // Closed, the file is just a file again.
    expect(await owning.fingerprint("owned")).toBe((await owning.inspect("owned")).fingerprint);
  } finally { release(); await owning.close(); }
});

it("keeps derived data under cache/, replaces it whole and leaves nothing else behind", async () => {
  expect(await storage.readDerived("session-summaries")).toBeNull();
  await storage.writeDerived("session-summaries", "first");
  await storage.writeDerived("session-summaries", "second");
  expect(await readFile(join(dataRoot, "cache", "session-summaries.json"), "utf8")).toBe("second");
  expect(await storage.readDerived("session-summaries")).toBe("second");
  expect(await readdir(join(dataRoot, "cache"))).toEqual(["session-summaries.json"]);
  expect(await readdir(dataRoot)).toEqual(["cache"]);
  if (process.platform !== "win32") expect((await stat(join(dataRoot, "cache", "session-summaries.json"))).mode & 0o777).toBe(0o600);

  // A copy that was deleted, as clearing the cache does, is just missing.
  await rm(join(dataRoot, "cache"), { recursive: true });
  expect(await storage.readDerived("session-summaries")).toBeNull();
});

it.each(["", "Upper", "../escape", "a/b", "a.b", "-a", "a".repeat(65)])("refuses %j as a derived data name", async name => {
  await expect(storage.writeDerived(name, "x")).rejects.toThrow(TypeError);
  await expect(storage.readDerived(name)).rejects.toThrow(TypeError);
  await expect(stat(join(dataRoot, "cache"))).rejects.toThrow();
});
