import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentScope } from "@actspace/scope";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { type SessionHandle, SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { coreEvent, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentService, type AgentServicePorts } from "../service.js";
import { SessionAdmissionError } from "../admission.js";
import type { RunFactory, RunExecutionResult } from "../run-manager.js";
import { taskCodecs } from "../task-events.js";
import { TaskLedger } from "../task-ledger.js";

const resources: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const dispose of resources.splice(0).reverse()) await dispose(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

// Test Inbox port: persist real enqueue/claim events without depending on a concrete Harness plugin.
function pending(session: SessionHandle): Array<{ messageId: string; content: RuntimeJsonValue; enqueuedSeq: number }> {
  const items = new Map<string, { messageId: string; content: RuntimeJsonValue; enqueuedSeq: number }>();
  for (const event of session.journal.readEvents()) {
    if (event.type !== "agent/inbox/spliced") continue;
    const data = event.data;
    if (!data || typeof data !== "object" || !("messageId" in data) || typeof data.messageId !== "string")
      throw new Error("Expected an inbox event with a message ID");
    if (data.operation === "enqueue") items.set(data.messageId, { messageId: data.messageId, content: data.content ?? null, enqueuedSeq: event.seq });
    else items.delete(data.messageId);
  }
  return [...items.values()];
}
async function enqueue(session: SessionHandle, content: string): Promise<void> {
  await session.append(coreEvent("agent/inbox/spliced", { operation: "enqueue", messageId: randomUUID(), target: "next-step", source: "agent_message", senderId: "sender", content }));
  await session.flush();
}

async function fixture(run?: (input: Parameters<RunFactory["create"]>[0], claim: () => Promise<void>) => Promise<RunExecutionResult>, admission?: AgentServicePorts["admission"]) {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const root = await mkdtemp(join(tmpdir(), "actspace-wake-"));
  resources.push(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot: root, runtimeId: "wake-test", registry }));
  const sessions = new Map<string, SessionHandle>();
  resources.push(async () => { for (const session of sessions.values()) await session.close(); });
  const create = async (sessionId: string, space?: { spaceId: string; role: "coordinator" | "worker" }) => {
    const session = await store.create({ sessionId, createdAt: "2026-12-04T00:00:00Z", lineage: null, ...(space ? { space } : {}), createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
    sessions.set(sessionId, session); return session;
  };
  const cold = async (session: SessionHandle) => { await session.close(); sessions.delete(session.header.sessionId); };
  const models = new Map<string, string>();
  const received: Array<{ sessionId: string; model?: string; contents: RuntimeJsonValue[] }> = [];
  const factory: RunFactory = { create: async input => ({
    execute: async () => {
      const claim = async () => {
        const items = pending(input.session);
        for (const { messageId, content, enqueuedSeq } of items) await input.session.append(coreEvent("agent/inbox/spliced", { operation: "claim", messageId, content, target: "next-step", source: "agent_message", senderId: "sender", opensTurn: true }, {
          surface: { kind: "append" }, provenance: { sourceEventSeqs: [enqueuedSeq], contributorIds: ["core/inbox"], runtimeSelectionSeq: null },
        }));
        await input.session.flush();
        received.push({ sessionId: input.session.header.sessionId, model: input.configuration.model, contents: items.map(item => item.content) });
      };
      if (run) return run(input, claim);
      await claim(); return { outcome: "completed", value: null };
    },
    dispose: async () => {},
  }) };
  const opened = vi.fn(async (id: string) => {
    let session = sessions.get(id);
    if (!session) { session = await store.open(id); sessions.set(id, session); }
    return session;
  });
  const acquire = vi.fn(async () => ({ scope: new AgentScope("wake-run"), context: {}, harnessId: "main", generationId: "g1", revision: 1, getService: <T>() => factory as T, release: async () => {} }));
  const service = new AgentService({ openSession: opened, harnessId: () => "main", acquire,
    captureConfiguration: async session => ({ mode: "agent", ...(models.has(session.header.sessionId) ? { model: models.get(session.header.sessionId)! } : {}) }),
    readConfiguration: session => ({ mode: "agent", ...(models.has(session.header.sessionId) ? { model: models.get(session.header.sessionId)! } : {}) }),
    hasPendingNotifications: session => pending(session).length > 0,
    ...(admission ? { admission } : {}),
  });
  resources.push(() => service.dispose());
  return { service, create, cold, sessions, models, received, opened, acquire };
}

describe("AgentService wakeSession", () => {
  it("opens a cold Session, prepares its model once and consumes its persisted mail", async () => {
    const f = await fixture();
    const original = await f.create("cold"); await enqueue(original, "hello"); await f.cold(original);
    const prepare = vi.fn(async (session: SessionHandle) => { f.models.set(session.header.sessionId, "worker-model"); });
    await f.service.wakeSession("cold", { prepare }); await f.service.waitForIdle("cold");
    expect(f.sessions.get("cold")!.journal.events.find(e => e.type === "plugin/actspace.agent-service/task")?.data)
      .toMatchObject({ op: "accept", configuration: { model: "worker-model" } });
    expect(f.opened).toHaveBeenCalledTimes(1); expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.received).toEqual([{ sessionId: "cold", model: "worker-model", contents: ["hello"] }]);
    expect(pending(f.sessions.get("cold")!)).toEqual([]);
    expect((await f.service.snapshot("cold")).runs.map(run => run.state)).toEqual(["completed"]);
  });

  it("keeps the two failed wake limit across releases and resumes only on user action", async () => {
    const id = "cold-coordinator";
    const f = await fixture(async (_, claim) => {
      await claim();
      return { outcome: "failed", value: null };
    });
    await f.create(id);
    for (const content of ["one", "two", "three"]) {
      const session = await f.opened(id);
      await enqueue(session, content);
      await f.service.wakeSession(id, { resumeAfterFailure: true });
      await f.service.waitForIdle(id);
      expect(await f.service.release(id)).toBe(true);
      await f.cold(session);
    }
    expect(f.received.map(item => item.contents)).toEqual([["one"], ["two"]]);
    expect(pending(await f.opened(id)).map(item => item.content)).toEqual(["three"]);
    await f.service.resume(id, (await f.service.snapshot(id)).revision);
    await f.service.waitForIdle(id);
    expect(f.received.map(item => item.contents)).toEqual([["one"], ["two"], ["three"]]);
  });

  it("does not resume a paused empty coordinator after interrupted-member mail or its retry", async () => {
    const f = await fixture(), id = "coordinator";
    const session = await f.create(id);
    await (await TaskLedger.open(session)).pause();
    await f.cold(session);
    await f.service.recoverSession(id);
    const reopened = await f.opened(id);
    await enqueue(reopened, "interrupted");
    for (let i = 0; i < 2; i++) {
      await f.service.wakeSession(id, { resumePaused: false });
      await f.service.waitForIdle(id);
      expect(await f.service.snapshot(id)).toMatchObject({ paused: true, queue: [], runs: [] });
      expect(pending(reopened)).toHaveLength(1);
    }
    expect(f.received).toEqual([]);
  });

  it("respects a pause unless explicitly asked to resume it", async () => {
    const f = await fixture(); const session = await f.create("paused");
    await (await TaskLedger.open(session)).pause(); await enqueue(session, "mail"); await f.cold(session);
    await f.service.wakeSession("paused"); await f.service.waitForIdle("paused");
    expect(f.received).toEqual([]); expect((await f.service.snapshot("paused")).paused).toBe(true);
    await f.service.wakeSession("paused", { resumePaused: true }); await f.service.waitForIdle("paused");
    expect(f.received[0].contents).toEqual(["mail"]);
    expect((await f.service.snapshot("paused")).paused).toBe(false);
  });

  it("recovers an interrupted Run before preparation and wakes only for unread mail", async () => {
    const f = await fixture(); const session = await f.create("recovered"); const ledger = await TaskLedger.open(session);
    const receipt = await ledger.submit("before-restart", "interrupted input");
    await ledger.start(receipt.task.taskId, "old-run", { harnessId: "main", generationId: "g0", revision: 1 }, {});
    await enqueue(session, "new mail"); await f.cold(session);
    await f.service.wakeSession("recovered", { resumePaused: true, prepare: async opened => {
      expect((await f.service.snapshot(opened.header.sessionId)).runs[0].state).toBe("interrupted");
      f.models.set(opened.header.sessionId, "restored-model");
    } });
    await f.service.waitForIdle("recovered");
    expect(f.received).toEqual([{ sessionId: "recovered", model: "restored-model", contents: ["new mail"] }]);
    expect((await f.service.snapshot("recovered")).runs.map(run => run.state)).toEqual(["interrupted", "completed"]);
  });

  it("leaves mail present at stop unread, then reads both letters on a later delivery", async () => {
    const entered = gate(); let executions = 0;
    const f = await fixture(async (input, claim) => {
      if (++executions === 1) {
        entered.resolve();
        await new Promise<void>(resolve => { input.signal.addEventListener("abort", () => resolve(), { once: true }); });
        return { outcome: "cancelled", value: null };
      }
      await claim(); return { outcome: "completed", value: null };
    });
    const session = await f.create("stopped");
    await f.service.submit("stopped", "user-start", "start"); await entered.promise;
    await enqueue(session, "old mail");
    await f.service.wakeSession("stopped", { resumePaused: true });
    const runId = (await f.service.snapshot("stopped")).runs[0].runId;
    await f.service.stop("stopped", runId); await f.service.waitForIdle("stopped");
    f.service.wake("stopped"); await f.service.waitForIdle("stopped");
    expect(executions).toBe(1); expect(pending(session)).toHaveLength(1);
    // Unread mail does not keep a Session pinned in memory.
    expect(await f.service.release("stopped")).toBe(true); await f.cold(session);
    const reopened = await f.opened("stopped"); await enqueue(reopened, "new mail");
    await f.service.wakeSession("stopped", { resumePaused: true }); await f.service.waitForIdle("stopped");
    expect(executions).toBe(2); expect(f.received[0].contents).toEqual(["old mail", "new mail"]);
    expect(pending(reopened)).toEqual([]);
  });

  it("keeps asynchronous preparation alive until scheduling, then permits release", async () => {
    const f = await fixture(); const session = await f.create("prepare"); await enqueue(session, "mail");
    const entered = gate(), ready = gate();
    const wake = f.service.wakeSession("prepare", { prepare: async () => { entered.resolve(); await ready.promise; f.models.set("prepare", "prepared"); } });
    await entered.promise;
    expect(await f.service.release("prepare")).toBe(false); expect(f.acquire).not.toHaveBeenCalled();
    ready.resolve(); await wake; await f.service.waitForIdle("prepare");
    expect(f.received[0].model).toBe("prepared"); expect(await f.service.release("prepare")).toBe(true);
  });

  it("does not run or consume mail when preparation fails", async () => {
    const f = await fixture(); const session = await f.create("bad-model"); await enqueue(session, "mail");
    await expect(f.service.wakeSession("bad-model", { prepare: () => { throw new Error("model unavailable"); } })).rejects.toThrow("model unavailable");
    expect(f.acquire).not.toHaveBeenCalled(); expect(pending(session)).toHaveLength(1);
    expect(await f.service.release("bad-model")).toBe(true);
  });

  it("deduplicates concurrent wakes and does not open during drain or after disposal", async () => {
    const f = await fixture(); const session = await f.create("concurrent"); await enqueue(session, "mail"); await f.cold(session);
    await Promise.all([f.service.wakeSession("concurrent"), f.service.wakeSession("concurrent")]); await f.service.waitForIdle("concurrent");
    expect(f.opened).toHaveBeenCalledTimes(1); expect(f.received).toHaveLength(1);
    f.service.beginDrain();
    await expect(f.service.wakeSession("never-opened")).rejects.toThrow("HOST_DRAINING");
    await f.service.dispose();
    await expect(f.service.wakeSession("never-opened")).rejects.toThrow("closed");
    expect(f.opened).toHaveBeenCalledTimes(1);
  });
});

describe("AgentService wakePendingSessions", () => {
  it("scans only caller-selected Sessions and prepares only those with unread mail", async () => {
    const f = await fixture();
    for (const id of ["mail", "empty", "not-selected"]) {
      const session = await f.create(id);
      if (id !== "empty") { await (await TaskLedger.open(session)).pause(); await enqueue(session, id); }
      await f.cold(session);
    }
    const prepare = vi.fn((session: SessionHandle) => { f.models.set(session.header.sessionId, "scan-model"); });
    await f.service.wakePendingSessions(["mail", "empty"], { prepare });
    await f.service.waitForIdle("mail");
    expect(f.opened.mock.calls.map(([id]) => id)).toEqual(["mail", "empty"]);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(f.received).toEqual([{ sessionId: "mail", model: "scan-model", contents: ["mail"] }]);
    expect((await f.service.snapshot("empty")).tasks).toEqual([]);
  });

  it("continues scanning other Sessions after an open failure and reports the failed id", async () => {
    const f = await fixture(); const session = await f.create("healthy");
    await (await TaskLedger.open(session)).pause(); await enqueue(session, "mail");
    const scan = f.service.wakePendingSessions(["missing", "healthy"]);
    await expect(scan).rejects.toMatchObject({ errors: [expect.objectContaining({ message: "Could not wake Session missing" })] });
    await f.service.waitForIdle("healthy"); expect(f.received[0].contents).toEqual(["mail"]);
  });
});

describe("AgentService session admission (read-only Space records)", () => {
  // The owner's verdict is read per call from the current record, never cached from the header.
  const readOnly = { value: false };
  const admission: AgentServicePorts["admission"] = (_id, header) => header.space && readOnly.value
    ? { ok: false, code: "SPACE_ARCHIVED", message: "这个 Space 已归档，工作记录只读" } : { ok: true };

  it("refuses a user submit, resume and wake on a read-only Space session, then admits again", async () => {
    readOnly.value = false;
    const f = await fixture(undefined, admission);
    await f.create("space-worker", { spaceId: "spc_1", role: "worker" });
    await expect(f.service.submit("space-worker", "first", "hello")).resolves.toBeDefined();
    await f.service.waitForIdle("space-worker");
    readOnly.value = true;
    await expect(f.service.submit("space-worker", "second", "hello")).rejects.toMatchObject({ name: "SessionAdmissionError", code: "SPACE_ARCHIVED", message: expect.stringContaining("已归档") });
    await expect(f.service.resume("space-worker", (await f.service.snapshot("space-worker")).revision)).rejects.toBeInstanceOf(SessionAdmissionError);
    await expect(f.service.wakeSession("space-worker")).rejects.toBeInstanceOf(SessionAdmissionError);
    await expect(f.service.admit("space-worker")).rejects.toBeInstanceOf(SessionAdmissionError);
    expect((await f.service.snapshot("space-worker")).tasks.map(task => task.submissionId)).toEqual(["first"]);
    readOnly.value = false;
    await expect(f.service.submit("space-worker", "third", "hello")).resolves.toBeDefined();
    await f.service.waitForIdle("space-worker");
  });

  it("skips read-only sessions in the startup wake scan instead of failing it, and leaves ordinary sessions alone", async () => {
    readOnly.value = true;
    const f = await fixture(undefined, admission);
    const archived = await f.create("archived", { spaceId: "spc_1", role: "worker" });
    await enqueue(archived, "mail for archived");
    const ordinary = await f.create("ordinary"); await enqueue(ordinary, "mail for ordinary");
    await f.service.wakePendingSessions(["archived", "ordinary"], { resumePaused: true });
    await f.service.waitForIdle("ordinary");
    expect(f.received.map(item => item.sessionId)).toEqual(["ordinary"]);
    expect(pending(archived)).toHaveLength(1);
    await expect(f.service.submit("ordinary", "plain", "hello")).resolves.toBeDefined();
    readOnly.value = false;
  });
});
