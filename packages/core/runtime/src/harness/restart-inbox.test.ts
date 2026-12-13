import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MainAgentInbox, type InboxItem } from "@actspace/agent";
import { AgentService, TaskLedger, taskCodecs, type RunFactory } from "@actspace/agent-service";
import { AgentScope } from "@actspace/scope";
import { createCoreCodecRegistry, validateSessionEvents } from "@actspace/session-journal";
import { SessionStore, type SessionHandle } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { afterEach, expect, it } from "vitest";

const harness = { harnessId: "main", generationId: "g", revision: 1 };
const sessionId = "restart-inbox";
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function interrupted() {
  const registry = createCoreCodecRegistry();
  for (const codec of taskCodecs) registry.register(codec);
  const dataRoot = await mkdtemp(join(tmpdir(), "restart-inbox-"));
  cleanup.push(() => rm(dataRoot, { recursive: true, force: true }));
  const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry }));
  let session = await store.create({ sessionId, createdAt: new Date().toISOString(), lineage: null,
    createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  cleanup.push(() => session.close());
  const ledger = await TaskLedger.open(session);
  const { task } = await ledger.submit("a", "first");
  await ledger.start(task.taskId, "a", harness, {});
  await ledger.finish("a", "interrupted");
  await ledger.restart();
  async function reopen() {
    await session.flush();
    await session.close();
    session = await store.open(sessionId);
    return session;
  }
  return { ledger, reopen };
}

function rawClaim({ messageId, target, source, content, enqueuedSeq }: InboxItem) {
  return coreEvent("agent/inbox/spliced", { operation: "claim", messageId, target, source, content }, {
    surface: { kind: "append" },
    provenance: { sourceEventSeqs: [enqueuedSeq], contributorIds: ["core/inbox"], runtimeSelectionSeq: null },
  });
}

it.each(["ordinary", "agent_message", "two chains"] as const)("claims only eligible mail after a queue move with %s", async mode => {
  const { ledger, reopen } = await interrupted();
  const a = ledger.snapshot().queue[0];
  const { task: b } = await ledger.submit("b", "second");
  await ledger.move(b.taskId, a, ledger.snapshot().revision);
  if (mode === "two chains") {
    await ledger.start(b.taskId, "b", harness, {});
    await ledger.finish("b", "interrupted");
    await ledger.restart();
  }
  const current = await TaskLedger.open(await reopen());
  await current.restart();
  const inbox = new MainAgentInbox(current.session);
  await current.start(current.snapshot().queue[0], "b-first", harness, {});
  expect(inbox.hasPendingNotifications()).toBe(mode === "two chains");
  const letter = await inbox.enqueue("new", undefined, mode === "agent_message" ? { source: "agent_message", senderId: "peer" } : {});
  expect(inbox.hasPendingNotifications()).toBe(true);
  expect((await inbox.claim()).map(item => item.messageId)).toEqual(mode === "two chains" ? ["notice:b", letter.messageId] : [letter.messageId]);
  expect(inbox.pending().map(item => item.messageId)).toEqual(["notice:a"]);
  await expect(current.session.append(rawClaim(inbox.pending()[0]))).rejects.toThrow("preserve enqueue order");
  await current.finish("b-first", "completed");
  // A reader without the service plugin must still be able to browse valid history.
  expect(validateSessionEvents(current.session.journal.events, createCoreCodecRegistry())).toMatchObject({
    accessState: "browse-only", relations: { pendingInboxMessageIds: ["notice:a"] },
  });
  const next = await TaskLedger.open(await reopen());
  await next.restart();
  expect(next.snapshot().paused).toBe(false);
  await next.start(a, "a-next", harness, {});
  expect((await new MainAgentInbox(next.session).claim()).map(item => item.messageId)).toEqual(["notice:a"]);
});

it("rejects foreign and reverse-order claims after reopen and rolls back a rejected batch", async () => {
  const { ledger, reopen } = await interrupted();
  const inbox = new MainAgentInbox(ledger.session);
  const [foreign] = inbox.pending();
  const first = await inbox.enqueue("one");
  const second = await inbox.enqueue("two");
  const session = await reopen();
  await expect(session.append(rawClaim(second))).rejects.toThrow("preserve enqueue order");
  await expect(session.appendMany([rawClaim(first), rawClaim(foreign)])).rejects.toThrow("preserve enqueue order");
  await expect(session.append(rawClaim(foreign))).rejects.toThrow("preserve enqueue order");
  expect((await new MainAgentInbox(session).claim()).map(item => item.content)).toEqual(["one", "two"]);
  expect((await reopen()).journal.validation.relations.pendingInboxMessageIds).toEqual(["notice:a"]);
});

it("transfers earlier unread notices to the next attempt without reordering ordinary letters", async () => {
  const { ledger, reopen } = await interrupted();
  const first = await new MainAgentInbox(ledger.session).enqueue("one");
  await ledger.start(ledger.snapshot().queue[0], "retry", harness, {});
  await ledger.finish("retry", "interrupted");
  await ledger.restart();
  const second = await new MainAgentInbox(ledger.session).enqueue("two");
  const current = await TaskLedger.open(await reopen());
  await current.restart();
  await current.start(current.snapshot().queue[0], "retry2", harness, {});
  const inbox = new MainAgentInbox(current.session);
  await expect(current.session.appendMany([rawClaim(inbox.pending()[0]), rawClaim(second)])).rejects.toThrow("preserve enqueue order");
  expect((await inbox.claim()).map(item => item.messageId)).toEqual(["notice:a", first.messageId, "notice:retry", second.messageId]);
});

function serviceFor(session: SessionHandle, factory: RunFactory) {
  return new AgentService({
    openSession: async () => session, harnessId: () => "main", readConfiguration: () => ({ mode: "agent" }),
    hasPendingNotifications: () => new MainAgentInbox(session).hasPendingNotifications(),
    acquire: async () => ({ ...harness, scope: new AgentScope("test"), context: {}, getService: <T>() => factory as T, release: async () => {} }),
  });
}

it.each(["factory error", "three interruptions", "completed"] as const)("retires unclaimed notices after %s and accepts fresh input on disk", async mode => {
  const { ledger, reopen } = await interrupted();
  if (mode === "three interruptions") {
    for (const id of ["retry1", "retry2"]) {
      await ledger.start(ledger.snapshot().queue[0], id, harness, {});
      await ledger.finish(id, "interrupted");
      await ledger.restart();
    }
  }
  const first = serviceFor(ledger.session, { create: async () => {
    if (mode === "factory error") throw new Error("executor creation failed");
    return { execute: async () => ({ outcome: mode === "completed" ? "completed" : "interrupted", value: null }), dispose: async () => {} };
  } });
  try {
    await first.recoverSession(sessionId);
    await first.waitForIdle(sessionId);
    expect((await first.snapshot(sessionId)).tasks.at(-1)?.state).toBe(mode === "factory error" ? "failed" : mode === "completed" ? "completed" : "interrupted");
  } finally { await first.dispose(); }
  const session = await reopen();
  const inbox = new MainAgentInbox(session);
  expect(inbox.pending()).toEqual([]);
  const seen: unknown[] = [];
  const second = serviceFor(session, { create: async () => ({
    execute: async () => {
      seen.push(...(await inbox.claim()).map(item => item.content));
      return { outcome: "completed", value: null };
    }, dispose: async () => {},
  }) });
  try {
    await second.recoverSession(sessionId);
    await inbox.enqueue("worker result", undefined, { source: "agent_message", senderId: "worker" });
    await second.submit(sessionId, "new", "next");
    await second.waitForIdle(sessionId);
    expect(seen).toEqual(["worker result"]);
    expect((await second.snapshot(sessionId)).tasks.at(-1)?.state).toBe("completed");
  } finally { await second.dispose(); }
  expect((await reopen()).journal.validation.relations.pendingInboxMessageIds).toEqual([]);
});
