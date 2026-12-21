import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCoreCodecRegistry, createSessionHeader, SessionJournal, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { collectRecordEnds, JsonlEventHistory } from "../event-history.js";
import { JsonlSessionStorage } from "../storage.js";

// 打开一个会话来写，存储层从日志文件里读了多少字节（perf-backlog S11）。异步的整份读、按位置读，和事件历史用的同步读都数。
const reads = vi.hoisted(() => ({ bytes: 0 }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (!String(args[0]).endsWith("journal.jsonl")) return handle;
      return new Proxy(handle, { get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "readFile") return async (...a: unknown[]) => { const buffer = await (value as Function).apply(target, a) as Buffer; reads.bytes += buffer.length; return buffer; };
        if (key === "read") return async (...a: unknown[]) => { const result = await (value as Function).apply(target, a) as { bytesRead: number }; reads.bytes += result.bytesRead; return result; };
        return typeof value === "function" ? value.bind(target) : value;
      } });
    },
  };
});
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readSync: (...args: Parameters<typeof actual.readSync>) => { const count = actual.readSync(...args); reads.bytes += count; return count; } };
});

const registry = createCoreCodecRegistry();
let dataRoot: string;
let storage: JsonlSessionStorage;
let journal: SessionJournal;
beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "jsonl-open-reads-"));
  storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  journal = new SessionJournal({ registry });
});
afterEach(async () => { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); });

function titleEvent(title: string): SessionEventEnvelopeV1 {
  return journal.append({ type: "session/title-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { title }, surface: null });
}
/** A closed Session with `count` events of about 600 bytes each. Returns the Journal path. */
async function createSession(id: string, count: number): Promise<string> {
  const header = createSessionHeader({ sessionId: id, createdAt: "2026-12-21T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const handle = await storage.create(header);
  await handle.close();
  const path = storage.journalPath(id);
  await appendFile(path, Array.from({ length: count }, (_, index) => JSON.stringify(titleEvent(`${index}${"x".repeat(500)}`)) + "\n").join(""));
  return path;
}

it("opening a writer reads the Journal once: its first read() and the history index need no further read", async () => {
  const path = await createSession("once", 400);
  const size = (await stat(path)).size;
  expect(size).toBeGreaterThan(200_000);
  reads.bytes = 0;
  const handle = await storage.open("once", "write");
  const snapshot = await handle.read();
  expect(snapshot.events).toHaveLength(400);
  // One whole read under the writer lease, plus the last byte: that is how a torn tail is looked for before the lease.
  expect(reads.bytes).toBe(size + 1);
  expect(handle.history!.readEvents(0, 400)).toEqual(snapshot.events);
});

it("a read-only handle reads the Journal once to open, and again on every read()", async () => {
  const path = await createSession("read-only", 400);
  const size = (await stat(path)).size;
  reads.bytes = 0;
  const handle = await storage.open("read-only", "read");
  expect(reads.bytes).toBe(size);
  expect((await handle.read()).events).toHaveLength(400);
  expect(reads.bytes).toBe(2 * size);
  expect((await handle.read()).events).toHaveLength(400);
  expect(reads.bytes).toBe(3 * size);
});

it("a writer's first read() equals a fresh inspect; later reads reload the file", async () => {
  const path = await createSession("reload", 3);
  const handle = await storage.open("reload", "write");
  const first = await handle.read();
  expect(first).toEqual(await storage.inspect("reload"));
  reads.bytes = 0;
  expect(await handle.read()).toEqual(first);
  expect(reads.bytes).toBe((await stat(path)).size);
  const next = titleEvent("appended");
  await handle.append([next]);
  const after = await handle.read();
  expect(after.events).toEqual([...first.events, next]);
  expect(after.revision).not.toBe(first.revision);
});

it("an append queued before the first read() is visible to it", async () => {
  await createSession("queued", 3);
  const handle = await storage.open("queued", "write");
  const next = titleEvent("queued");
  const appending = handle.append([next]);
  const snapshot = await handle.read();
  await appending;
  expect(snapshot.events).toHaveLength(4);
  expect(snapshot.events.at(-1)).toEqual(next);
});

it("blank lines before, between and after records: the history index from the opening read locates every event", async () => {
  const path = await createSession("blank", 5);
  const lines = (await readFile(path, "utf8")).trimEnd().split("\n");
  await writeFile(path, `\n${lines[0]}\n\n\n${lines.slice(1, 3).join("\n\n")}\n${lines.slice(3).join("\n")}\n\n\n`);
  const expected = (await storage.inspect("blank")).events;
  expect(expected).toHaveLength(5);
  const handle = await storage.open("blank", "write");
  expect(handle.history!.readEvents(0, 5)).toEqual(expected);
  for (let seq = 0; seq < 5; seq++) expect(handle.history!.readEvents(seq, seq + 1)).toEqual([expected[seq]]);
  const next = titleEvent("after-blank");
  await handle.append([next]);
  expect(handle.history!.readEvents(5, 6)).toEqual([next]);
  expect((await handle.read()).events).toEqual([...expected, next]);
});

it("a byte index that does not match the file or the expected event count is refused", async () => {
  const path = await createSession("index", 3);
  const ends: number[] = [];
  collectRecordEnds(ends, await readFile(path), 0, 0);
  expect(ends).toHaveLength(4);
  new JsonlEventHistory(path, 3, [...ends]).close();
  expect(() => new JsonlEventHistory(path, 2, [...ends])).toThrow(/byte index/);
  await appendFile(path, `${JSON.stringify(titleEvent("later"))}\n`);
  expect(() => new JsonlEventHistory(path, 3, [...ends])).toThrow(/byte index/);
});

it("a torn final line is still found and repaired before the writer opens", async () => {
  const path = await createSession("torn", 3);
  const complete = await readFile(path, "utf8");
  await appendFile(path, '{"recordKind":"event","seq":3,');
  const handle = await storage.open("torn", "write");
  expect((await handle.read()).events).toHaveLength(3);
  expect(await readFile(path, "utf8")).toBe(complete);
});
