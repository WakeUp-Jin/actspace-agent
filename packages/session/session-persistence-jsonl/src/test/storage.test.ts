import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { JsonlSessionStorage } from "../storage.js";
import { storageContract } from "../../../session-storage/src/test/contract.js";
storageContract("JSONL", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-contract-"));
  return { storage: new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry: createCoreCodecRegistry() }), cleanup: () => rm(dataRoot, { recursive: true, force: true }) };
});

import { expect, it, vi } from "vitest";
import { access } from "node:fs/promises";
import { createSessionHeader, SessionJournal } from "@actspace/session-journal";
it("joins provisional writer acquisition before provider close returns", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-close-"));
  const registry = createCoreCodecRegistry();
  let entered!: () => void; let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry, writerHooks: { before: async operation => { if (operation === "header-write") { entered(); await blocked; } } } });
  try {
    const creating = storage.create(createSessionHeader({ sessionId: "closing", createdAt: new Date().toISOString(), lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
    const rejected = expect(creating).rejects.toThrow("Storage is closed");
    await started;
    let closed = false;
    const closing = storage.close().then(() => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false);
    release(); await rejected; await closing;
    await expect(access(join(dataRoot, "sessions", "closing", ".writer-lock", "owner.json"))).rejects.toThrow();
  } finally { release?.(); await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("writer proof is removed after an unknown same-size overwrite", async () => {
  const { readFile, writeFile } = await import("node:fs/promises");
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-query-proof-"));
  const registry = createCoreCodecRegistry();
  const { JsonlSessionStorage: BuiltStorage } = await import(new URL("../../dist/storage.js", import.meta.url).href);
  const storage = new BuiltStorage({ dataRoot, runtimeId: "test", registry });
  try {
    await storage.create(createSessionHeader({ sessionId: "proof", createdAt: "2026-10-11T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
    const first = await storage.querySource("proof");
    expect(first.appendOnlyToken).toBeTruthy();
    const path = storage.journalPath("proof");
    await writeFile(path, (await readFile(path, "utf8")).replace('"profileId":"test"', '"profileId":"rest"'));
    const changed = await storage.querySource("proof");
    expect(changed.appendOnlyToken).toBeUndefined();
    expect(changed.stamp).not.toBe(first.stamp);
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("query descriptors wait for the real writer fsync while old durable cursors remain bounded", async () => {
  const { readFile } = await import("node:fs/promises");
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-durable-query-"));
  const registry = createCoreCodecRegistry();
  const { JsonlSessionStorage: BuiltStorage } = await import(new URL("../../dist/storage.js", import.meta.url).href);
  let armed = false;
  let entered!: () => void;
  let release!: () => void;
  const atSync = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const storage = new BuiltStorage({ dataRoot, runtimeId: "test", registry, writerHooks: {
    before: async (operation: string) => { if (armed && operation === "file-fsync") { entered(); await gate; } },
  } });
  try {
    const writer = await storage.create(createSessionHeader({ sessionId: "durable", createdAt: "2026-10-12T00:00:00.000Z", lineage: null,
      createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
    const before = await storage.querySource("durable");
    const cursor = (await storage.readEventBatch("durable", { throughSeq: before.throughSeq })).cursor;
    const event = new SessionJournal({ registry }).append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" },
      data: { messageId: "pending", content: "pending durability" }, surface: { kind: "append" } });
    armed = true;
    const append = writer.append([event]);
    await atSync;
    // Bytes really reached the file, but the writer has not acknowledged fsync.
    expect(await readFile(storage.journalPath("durable"), "utf8")).toContain("pending durability");
    let singleResolved = false, batchResolved = false;
    const single = storage.querySource("durable").then(value => { singleResolved = true; return value; });
    const batch = storage.querySources(["durable"]).then(value => { batchResolved = true; return value; });
    const old = await storage.readEventBatch("durable", { throughSeq: before.throughSeq, cursor });
    expect(old.events).toEqual([]);
    expect(singleResolved).toBe(false);
    expect(batchResolved).toBe(false);
    release(); await append;
    const after = await single;
    expect((await batch)[0]).toEqual(after);
    expect(after.throughSeq).toBe(event.seq);
    expect(after.appendOnlyToken).toBe(before.appendOnlyToken);
    expect((await storage.readEventBatch("durable", { throughSeq: after.throughSeq, cursor })).events).toEqual([event]);
  } finally { release(); await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("reads indexed ranges from legacy JSONL containing empty lines and non-ASCII text", async () => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-legacy-range-"));
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  const header = createSessionHeader({ sessionId: "legacy", createdAt: "2026-10-18T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const journal = new SessionJournal({ registry });
  journal.append({ type: "session/title-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { title: "中文🌱" }, surface: null });
  try {
    await mkdir(join(dataRoot, "sessions", "legacy"), { recursive: true });
    await writeFile(storage.journalPath("legacy"), `\n${JSON.stringify(header)}\n\n${JSON.stringify(journal.events[0])}\n\n`);
    const writer = await storage.open("legacy", "write");
    expect(writer.history!.readEvents(0, 1)).toEqual(journal.events);
    const next = journal.append({ type: "session/title-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { title: "second" }, surface: null });
    await writer.append([next]); await writer.flush();
    expect(writer.history!.readEvents(0, 2)).toEqual(journal.events);
    await writer.close();
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("inspection carries a content digest instead of the raw Journal bytes, and repair re-verifies it", async () => {
  const { createHash } = await import("node:crypto");
  const { readFile, writeFile, appendFile } = await import("node:fs/promises");
  const { inspectJsonlSession } = await import("../jsonl-reader.js");
  const { repairTornJsonlSession } = await import("../repair.js");
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-inspection-digest-"));
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  try {
    const handle = await storage.create(createSessionHeader({ sessionId: "digest", createdAt: "2026-10-11T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
    await handle.close();
    const path = storage.journalPath("digest");
    const inspection = await inspectJsonlSession(path, registry, "digest");
    expect(inspection).not.toHaveProperty("rawBytes");
    expect(inspection.contentDigest).toBe(createHash("sha256").update(await readFile(path)).digest("hex"));
    expect((await storage.inspect("digest")).revision).toBe(inspection.contentDigest);

    await appendFile(path, '{"partial":');
    const torn = await inspectJsonlSession(path, registry, "digest");
    await writeFile(path, `${await readFile(path, "utf8")}x`);
    await expect(repairTornJsonlSession({ inspection: torn, registry, runtimeId: "repair" })).rejects.toThrow("changed after inspection");
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("loads the Session history before a write only for codecs that declare readsHistory", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-reads-history-"));
  const owner = "@test/relations";
  const seen: number[] = [];
  const registry = createCoreCodecRegistry([
    { type: `plugin/${owner}/local`, ownerPluginId: owner, currentVersion: 1, criticality: "required", validate: () => undefined, validateRelations: ({ candidate }) => { if (candidate.surface !== null) throw new Error("no surface"); } },
    { type: `plugin/${owner}/history`, ownerPluginId: owner, currentVersion: 1, criticality: "required", readsHistory: true, validate: () => undefined, validateRelations: ({ previous }) => { seen.push(previous.length); } },
  ]);
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  try {
    const writer = await storage.create(createSessionHeader({ sessionId: "relations", createdAt: "2026-11-05T00:00:00.000Z", lineage: null,
      createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
    const journal = new SessionJournal({ registry });
    const next = (kind: string) => journal.append({ type: `plugin/${owner}/${kind}`, eventVersion: 1, source: { ownerPluginId: owner }, data: {}, surface: null });
    const inspect = vi.spyOn(storage, "inspect");
    for (let index = 0; index < 3; index++) await writer.append([next("local")]);
    expect(inspect).not.toHaveBeenCalled();
    await writer.append([next("history")]);
    expect(inspect).toHaveBeenCalledTimes(1);
    // Once in the in-memory journal that built the event, once in the storage writer: both see the full history.
    expect(seen).toEqual([3, 3]);
    await writer.close();
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("rewind keeps the whole old Journal in recovery and retired children under the parent", async () => {
  const { readFile, stat } = await import("node:fs/promises");
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-rewind-"));
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  const header = (sessionId: string) => createSessionHeader({ sessionId, createdAt: "2026-11-07T00:00:00.000Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  try {
    const journal = new SessionJournal({ registry });
    const writer = await storage.create(header("parent"));
    await writer.append(["a", "b", "c"].map(id => journal.append({ type: "user/message", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: { messageId: id, content: id }, surface: { kind: "append" } })));
    await writer.flush(); await writer.close();
    const before = await readFile(storage.journalPath("parent"), "utf8");
    const { archive } = await storage.rewritePrefix("parent", { expectedLastSeq: 2, cutSeq: 1, closing: [], label: "rewind-1" });
    expect(await readFile(join(dataRoot, "sessions", "parent", archive), "utf8")).toBe(before);
    expect((await readFile(storage.journalPath("parent"), "utf8")).trim().split("\n")).toHaveLength(2);
    const child = await storage.create(header("child")); await child.close();
    await storage.retireInto("child", "parent", "rewind-1");
    const retired = join(dataRoot, "sessions", "parent", "recovery", "rewind-1", "sessions", "child");
    expect((await stat(join(retired, "journal.jsonl"))).isFile()).toBe(true);
    await expect(stat(join(retired, ".writer-lock"))).rejects.toThrow();
    // The parent's own lease is free again.
    const reopened = await storage.open("parent", "write"); await reopened.close();
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("lists no Sessions without creating the sessions directory", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "storage-list-"));
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry: createCoreCodecRegistry() });
  try {
    expect(await storage.listSessionIds()).toEqual([]);
    await expect(access(join(dataRoot, "sessions"))).rejects.toThrow();
  } finally { await storage.close(); await rm(dataRoot, { recursive: true, force: true }); }
});

it("requires a complete lease, replaces a reused pid, and refuses an unverifiable process", async () => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const { SessionWriterLease } = await import("../writer-lease.js");
  const sessionDir = await mkdtemp(join(tmpdir(), "lease-proof-"));
  const options = { sessionDir, sessionId: "s", runtimeId: "one", pid: 77, isProcessAlive: () => true };
  const path = join(sessionDir, ".writer-lock");
  try {
    const old = await SessionWriterLease.acquire({ ...options, processStartedAt: () => 1000 });
    try {
      await expect(SessionWriterLease.acquire({ ...options, pid: 78, processStartedAt: id => id === 78 ? 2000 : undefined }))
        .rejects.toMatchObject({code:"SESSION_WRITER_LOCKED"});
      const fresh = await SessionWriterLease.acquire({ ...options, processStartedAt: () => 2000 });
      try {
        await old.dispose();
        expect(JSON.parse(await readFile(join(path,"owner.json"),"utf8"))).toMatchObject({ pid:77, startedAt:2000 });
      } finally { await fresh.dispose(); }
    } finally { await old.dispose(); }
    await mkdir(path);
    await expect(SessionWriterLease.acquire({ ...options, processStartedAt: () => 2000 })).rejects.toMatchObject({ code:"SESSION_WRITER_LOCKED" });
  } finally { await rm(sessionDir,{recursive:true,force:true}); }
});
