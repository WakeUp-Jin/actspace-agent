import { createHash } from "node:crypto";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { CheckpointPolicy, createCoreCodecRegistry, SessionDurabilityFailure } from "@actspace/session-journal";
import type { SessionEventCandidateV1 } from "@actspace/session-journal";
import { SessionStore } from "../session-store.js";
import { sessionFileLayout } from "@actspace/session-persistence-jsonl";
import { SessionWriterLease } from "@actspace/session-persistence-jsonl";
import type { JsonlWriteOperation } from "@actspace/session-persistence-jsonl";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "actspace-session-v2-"));
  roots.push(root);
  return root;
}

function candidate(type: string, data: RuntimeJsonValue, extra: Partial<SessionEventCandidateV1> = {}): SessionEventCandidateV1 {
  return { type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null, ...extra };
}

function headerInput(registry: ReturnType<typeof createCoreCodecRegistry>, sessionId = "session-1") {
  return {
    sessionId,
    createdAt: "2026-08-22T12:00:00.000Z",
    lineage: null,
    createdWith: {
      profileId: "base",
      runtimeContractVersion: "1",
      manifestDigest: "manifest-sha256",
      plugins: [{ id: "@actspace/core", version: "2.0.0" }],
      codecSetDigest: registry.digest,
    },
  } as const;
}

describe("raw JSONL Session persistence", () => {
  it("publishes Header then durably appends LF-delimited events", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: { maxWriteBytes: 7 } });
    const session = await store.create(headerInput(registry), {  });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("turn/end", { turnId: "turn-1", reason: "completed" }));
    await session.flush();

    const bytes = await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath);
    expect(bytes.at(-1)).toBe(0x0a);
    expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(bytes.toString("utf8").trimEnd().split("\n")).toHaveLength(3);

    const inspection = await store.inspect("session-1");
    expect(inspection.accessState).toBe("read-write");
    expect(inspection.events.map((event) => event.seq)).toEqual([0, 1]);
    await session.close();
    expect(await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath, "utf8")).not.toContain("context-state.json");
  });

  it("fires the session event hook after Journal acceptance and before the append write completes", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const order: string[] = [];
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: { afterWriteChunk: (operation) => { if (operation === "append-write") order.push("write"); } } });
    const session = await store.create(headerInput(registry, "post-commit"), {

      onEvent: () => { order.push("event"); },
    });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.flush();
    expect(order).toEqual(["event", "write"]);
    await session.close();
  });

  it("separates accepted session/event from the awaited session/flush checkpoint", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const order: string[] = [];
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: { afterWriteChunk: (operation) => { if (operation === "append-write") order.push("durable-write"); } } });
    const session = await store.create(headerInput(registry, "flush-event-boundary"), {

      onEvent: () => { order.push("session/event"); },
      onFlush: () => { order.push("session/flush"); },
    });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.flush();
    expect(order).toEqual(["session/event", "durable-write", "session/flush"]);
    await session.close();
  });

  it("contains observer failures without blocking durable persistence", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const failures: unknown[] = [];
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "observer-failure"), {
      onEvent: () => { throw new Error("observer failed"); },
      onBackgroundFailure: (error) => { failures.push(error); },
    });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.flush();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(failures).toHaveLength(1);
    expect(session.durabilityState).toBe("healthy");
    expect(session.durableSeq).toBe(0);
    await session.close();
  });

  it("serializes close after already-submitted append and makes repeated close idempotent", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "close-race"));
    const append = session.append(candidate("turn/start", { turnId: "turn-1" }));
    const firstClose = session.close();
    const secondClose = session.close();
    expect(secondClose).toBe(firstClose);
    await append;
    await firstClose;
    const inspection = await store.inspect("close-race");
    expect(inspection.events).toHaveLength(1);
    await expect(session.append(candidate("turn/end", { turnId: "turn-1" }))).rejects.toThrow("closed");
  });

  it("fails closed when append durability fails and retains the accepted batch", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    let failAppend = true;
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: {
        before(operation) {
          if (operation === "append-write" && failAppend) {
            failAppend = false;
            throw new Error("injected append failure");
          }
        },
      } });
    const session = await store.create(headerInput(registry), {

    });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await expect(session.flush()).rejects.toThrow("Journal append failed");
    expect(session.durabilityState).toBe("blocked");
    expect(session.acceptedSeq).toBe(0);
    expect(session.durableSeq).toBe(-1);
    await expect(session.append(candidate("turn/end", { turnId: "turn-1" }))).rejects.toThrow("blocked");
    await expect(session.close()).rejects.toThrow();

    const inspection = await store.inspect("session-1");
    expect(inspection.events).toHaveLength(0);
    const nextLease = await SessionWriterLease.acquire({
      sessionDir: sessionFileLayout(dataRoot, session.header.sessionId).sessionDir,
      sessionId: "session-1",
      runtimeId: "runtime-2",
    });
    await nextLease.dispose();
  });

  it("restores the original Journal when append fsync fails", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    let fsyncs = 0;
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: {
        before(operation) {
          if (operation === "file-fsync" && ++fsyncs === 2) throw new Error("injected append fsync failure");
        },
      } });
    const session = await store.create(headerInput(registry, "append-fsync-failure"), {

    });
    const original = await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath);

    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await expect(session.flush()).rejects.toThrow("Journal append failed");
    await expect(session.close()).rejects.toThrow();

    expect(await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath)).toEqual(original);
    const inspection = await store.inspect("append-fsync-failure");
    expect(inspection.accessState).toBe("read-write");
    expect(inspection.events).toHaveLength(0);
  });

  it("restores the original Journal after a partial append write fails", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    let appendChunks = 0;
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: {
        maxWriteBytes: 8,
        afterWriteChunk(operation) {
          if (operation === "append-write" && ++appendChunks === 1) throw new Error("injected partial write");
        },
      } });
    const session = await store.create(headerInput(registry, "partial-append-recovery"), {

    });
    const original = await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath);

    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await expect(session.flush()).rejects.toThrow("Journal append failed");
    await expect(session.close()).rejects.toThrow();

    expect(await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath)).toEqual(original);
    const inspection = await store.inspect("partial-append-recovery");
    expect(inspection.accessState).toBe("read-write");
    expect(inspection.events).toHaveLength(0);
  });

  it("inspects without modifying forensic bytes and repairs the torn tail on writer open", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry));
    await session.close();
    const original = await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath);
    const torn = Buffer.concat([original, Buffer.from('{"recordKind":"event"')]);
    await writeFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath, torn);

    const inspection = await store.inspect("session-1");
    expect(inspection.accessState).toBe("corrupt");
    expect(inspection.integrity).toBe("repair-required");
    expect(await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath)).toEqual(torn);
    const repaired = await store.open("session-1");
    await repaired.close();
    const layout = sessionFileLayout(dataRoot, "session-1");
    expect(await readFile(layout.journalPath)).toEqual(original);
    expect(await readFile(join(layout.sessionDir, "recovery", createHash("sha256").update(torn).digest("hex") + ".journal.jsonl"))).toEqual(torn);
  });

  it.each<JsonlWriteOperation>([
    "open",
    "header-write",
    "file-fsync",
    "rename",
    "directory-fsync",
  ])("fails closed when Session creation injects a %s failure", async (failedOperation) => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    let injected = false;
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: {
          before(operation) {
            if (!injected && operation === failedOperation) {
              injected = true;
              throw new Error(`injected ${failedOperation}`);
            }
          },
        } });
    await expect(
      store.create(headerInput(registry, `create-${failedOperation}`), {

      }),
    ).rejects.toThrow();
    const layout = sessionFileLayout(dataRoot, `create-${failedOperation}`);
    const lease = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: `create-${failedOperation}`, runtimeId: "recovery-runtime" });
    await lease.dispose();
  });

  it("marks the writer corrupt when a partial append cannot be truncated", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    let appendChunks = 0;
    Object.assign((store.storage as JsonlSessionStorage).options, { ["writerHooks"]: {
        maxWriteBytes: 8,
        afterWriteChunk(operation) {
          if (operation === "append-write" && ++appendChunks === 1) throw new Error("injected partial write");
        },
        before(operation) {
          if (operation === "truncate") throw new Error("injected truncate failure");
        },
      } });
    const session = await store.create(headerInput(registry, "truncate-failure"), {

    });
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await expect(session.flush()).rejects.toThrow("could not be restored");
    await expect(session.close()).rejects.toThrow();
    const inspection = await store.inspect("truncate-failure");
    expect(inspection.accessState).toBe("corrupt");
  });
});

describe("writer lease and checkpoints", () => {
  it("allows exactly one live writer and permits reacquisition after dispose", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-race");
    const first = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-race", runtimeId: "desktop" });
    await expect(SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-race", runtimeId: "cli" })).rejects.toThrow("owned by runtime desktop");
    await first.dispose();
    await first.dispose();
    const second = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-race", runtimeId: "cli" });
    await second.dispose();
  });

  it("moves a proven stale lease to recovery before acquiring ownership", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-stale");
    const first = await SessionWriterLease.acquire({
      sessionDir: layout.sessionDir,
      sessionId: "session-stale",
      runtimeId: "dead-runtime",
      pid: 999_999, processStartedAt: () => 12345,
      now: () => new Date("2026-08-22T11:00:00.000Z"),
      isProcessAlive: () => false,
    });
    const nonce = first.owner.nonce;
    const second = await SessionWriterLease.acquire({
      sessionDir: layout.sessionDir,
      sessionId: "session-stale",
      runtimeId: "new-runtime",
      now: () => new Date("2026-08-22T12:00:00.000Z"),
      isProcessAlive: () => false,
    });
    expect(await readFile(join(layout.recoveryDir, `stale-lock-${nonce}`, "owner.json"), "utf8")).toContain("dead-runtime");
    await first.dispose();
    await second.dispose();
  });

  it("takes over at once when the owner process has exited, even inside the heartbeat window", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-dead-owner");
    const now = () => new Date("2026-08-22T11:00:00.000Z");
    const first = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-dead-owner", runtimeId: "exited-runtime", pid: 999_998, processStartedAt: () => 12345, now });
    const nonce = first.owner.nonce;
    // 重启 dev 时旧进程刚退出、心跳还没过期：进程已不在就接管，不等 30 秒。
    const second = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-dead-owner", runtimeId: "new-runtime", now: () => new Date("2026-08-22T11:00:12.000Z"), isProcessAlive: () => false });
    expect(second.owner.runtimeId).toBe("new-runtime");
    expect(await readFile(join(layout.recoveryDir, `stale-lock-${nonce}`, "owner.json"), "utf8")).toContain("exited-runtime");
    await first.dispose();
    await second.dispose();
  });

  it("still refuses a live owner inside the heartbeat window", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-live-owner");
    const now = () => new Date("2026-08-22T11:00:00.000Z");
    const first = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-live-owner", runtimeId: "live-runtime", now });
    await expect(SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-live-owner", runtimeId: "new-runtime", now, isProcessAlive: () => true })).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
    await first.dispose();
  });

  it("keeps the lease when a heartbeat write fails and resumes beating afterwards", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-heartbeat-fail");
    let tick = 0;
    const lease = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-heartbeat-fail", runtimeId: "desktop", heartbeatMs: 10, now: () => new Date(Date.UTC(2026, 10, 20, 14, 30, tick++)) });
    const ownerPath = join(layout.sessionDir, ".writer-lock", "owner.json");
    // 心跳的临时文件位置被目录占住：每一拍都写不进去（睡眠唤醒后磁盘没就绪时同样会写失败）。
    const temporary = `${ownerPath}.${lease.owner.nonce}.tmp`;
    await mkdir(temporary);
    await new Promise(resolve => setTimeout(resolve, 60));
    await expect(lease.assertOwned()).resolves.toBeUndefined();
    const stuckAt = JSON.parse(await readFile(ownerPath, "utf8")).heartbeatAt;
    await rm(temporary, { recursive: true });
    await vi.waitFor(async () => expect(JSON.parse(await readFile(ownerPath, "utf8")).heartbeatAt).not.toBe(stuckAt));
    await expect(lease.assertOwned()).resolves.toBeUndefined();
    await lease.dispose();
  });

  it("loses the lease for good once another owner holds the lock", async () => {
    const dataRoot = await temporaryRoot();
    const layout = sessionFileLayout(dataRoot, "session-taken-over");
    const lease = await SessionWriterLease.acquire({ sessionDir: layout.sessionDir, sessionId: "session-taken-over", runtimeId: "desktop" });
    const ownerPath = join(layout.sessionDir, ".writer-lock", "owner.json");
    await writeFile(ownerPath, JSON.stringify({ ...lease.owner, runtimeId: "cli", nonce: "someone-else" }));
    await expect(lease.assertOwned()).rejects.toMatchObject({ code: "SESSION_LEASE_LOST" });
    await writeFile(ownerPath, JSON.stringify(lease.owner));
    await expect(lease.assertOwned()).rejects.toMatchObject({ code: "SESSION_LEASE_LOST" });
    await lease.dispose();
  });

  it("wraps failed durability barriers and never invokes the side effect", async () => {
    let sideEffects = 0;
    const policy = new CheckpointPolicy();
    const target = {
      lastSeq: 7,
      async flush() {
        throw new Error("disk full");
      },
    };
    await expect(
      policy.enforce(target, "before-llm-dispatch").then(() => {
        sideEffects += 1;
      }),
    ).rejects.toBeInstanceOf(SessionDurabilityFailure);
    expect(sideEffects).toBe(0);
  });
});
