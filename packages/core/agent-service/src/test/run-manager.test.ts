import { AgentScope } from "@actspace/scope";
import { describe, expect, it, vi } from "vitest";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { SessionHandle } from "@actspace/session-persistence";
import { taskCodecs } from "../task-events.js";
import { TaskLedger } from "../task-ledger.js";
import { SessionRunManager, type RunFactory } from "../run-manager.js";
import { BACKGROUND_WAKE_KIND } from "@actspace/shared/runtime-v2";
import { ExecutionBudget, RunBudget } from "../execution-budget.js";

function gate() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(factory: RunFactory, release: () => Promise<void> = async () => {}, beforeAcquire: () => Promise<void> = async () => {}, canStart: () => boolean = () => true) {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const session = SessionHandle.createEphemeral({ registry, header: createSessionHeader({ sessionId: "runs", createdAt: "2026-10-03T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
  const ledger = await TaskLedger.open(session);
  let model = "first"; let mode: "plan" | "agent" = "plan"; let acquired = 0;
  const manager = new SessionRunManager({ ledger, canStart, harnessId: "main", readConfiguration: () => ({ model, mode }), acquire: async () => {
    await beforeAcquire();
    acquired++;
    return { scope: new AgentScope("test-run"), context: {}, executionDigest: "stable-content", harnessId: "main", generationId: `g${acquired}`, revision: acquired, commit: `commit-${acquired}`, getService: <T>() => factory as T, release };
  } });
  return { manager, ledger, session, setConfig: (next: string) => { model = next; mode = "agent"; }, acquired: () => acquired };
}

describe("SessionRunManager", () => {
  it.each(["execute", "create"] as const)("persists shutdown during %s as interrupted and never replays the claimed task", async phase => {
    const entered = gate();
    let reason: unknown;
    const execute = vi.fn(async () => ({ outcome: "cancelled" as const, value: { reason: "aborted" } }));
    const { manager, ledger, session } = await fixture({ create: async input => {
      const waitForShutdown = async () => {
        entered.resolve();
        await new Promise<void>(resolve => input.signal.addEventListener("abort", () => { reason = input.signal.reason; resolve(); }, { once: true }));
      };
      if (phase === "create") await waitForShutdown();
      return { execute: async () => { await waitForShutdown(); return execute(); }, dispose: async () => {} };
    } });
    try {
      await manager.submit("one", "one"); await entered.promise;
      await manager.submit("queued", "queued");
      await manager.dispose();
      expect(reason).toBe("host-shutdown");
      expect(execute).toHaveBeenCalledTimes(phase === "execute" ? 1 : 0);
      expect(ledger.snapshot()).toMatchObject({ paused: true, runs: [{ state: "interrupted" }], tasks: [{ state: "interrupted" }, { state: "pending" }] });
      const recovered = new SessionRunManager({ ledger: await TaskLedger.open(session), harnessId: "main", readConfiguration: () => ({ mode: "agent" }), acquire: () => { throw new Error("Interrupted work must not restart"); } });
      try {
        recovered.kick(); await recovered.waitForIdle();
        expect(recovered.failure).toBeUndefined();
        expect(recovered.ledger.snapshot()).toMatchObject({ paused: true, runs: [{ state: "interrupted" }], tasks: [{ state: "interrupted" }, { state: "pending" }] });
      } finally { await recovered.dispose(); }
    } finally { await manager.dispose(); await session.close(); }
  });

  it("executes a withdrawn SECOND before FIRST and THIRD exactly once", async () => {
    const entered = gate(); const proceed = gate(); const seen: unknown[] = [];
    const { manager, ledger, session } = await fixture({ create: async input => ({
      execute: async () => {
        seen.push(input.initial.content);
        if (seen.length === 1) { entered.resolve(); await proceed.promise; }
        return { outcome: "completed", value: null };
      },
      dispose: async () => {},
    }) });
    try {
      await manager.submit("initial", "INITIAL"); await entered.promise;
      await manager.submit("first", "FIRST");
      const second = await manager.submit("second", "SECOND");
      await manager.submit("third", "THIRD");
      const runId = ledger.snapshot().runs.find(run => run.state === "running")!.runId;
      await ledger.designate(second.task.taskId, runId, ledger.snapshot().revision);
      await ledger.designate(second.task.taskId, null, ledger.snapshot().revision);
      proceed.resolve(); await manager.waitForIdle();
      expect(seen).toEqual(["INITIAL", "SECOND", "FIRST", "THIRD"]);
      expect(ledger.snapshot().tasks.every(task => task.state === "completed")).toBe(true);
    } finally { proceed.resolve(); await manager.dispose(); await session.close(); }
  });

  it("creates nothing on session open, reads latest config at consumption and keeps mode fixed", async () => {
    const ready = gate(); const proceed = gate(); const seen: unknown[] = []; let count = 0; let released = 0; let disposed = 0;
    const fixtureState = await fixture({ create: async input => ({ execute: async () => {
      count++; seen.push(input.configuration);
      if (count === 1) { ready.resolve(); await proceed.promise; const supplement = await input.claimSupplements(); seen.push(supplement.configuration); expect(supplement.tasks).toHaveLength(1); }
      return { outcome: "completed", value: "ok" };
    }, dispose: async () => { disposed++; } }) }, async () => { released++; });
    const { manager, ledger } = fixtureState;
    expect(fixtureState.acquired()).toBe(0);
    await manager.submit("first", "first"); await ready.promise;
    const second = await manager.submit("second", "second");
    await ledger.designate(second.task.taskId, ledger.snapshot().runs.find(run => run.state === "running")!.runId, ledger.snapshot().revision);
    await manager.submit("third", "third");
    fixtureState.setConfig("latest"); proceed.resolve();
    await manager.waitForIdle();
    expect(seen).toEqual([{ model: "first", mode: "plan" }, { model: "latest", mode: "plan" }, { model: "latest", mode: "agent" }]);
    expect(ledger.snapshot().runs.map(run => run.harness.commit)).toEqual(["commit-1", "commit-2"]);
    expect(fixtureState.acquired()).toBe(2); expect(released).toBe(2); expect(disposed).toBe(2);
    expect(ledger.snapshot().tasks.map(task => task.state)).toEqual(["completed", "completed", "completed"]);
    await manager.dispose(); await fixtureState.session.close();
  });

  it("pins cancellation to a Run and waits for cleanup before releasing the lease", async () => {
    const entered = gate(); const stopped = gate(); const order: string[] = [];
    const { manager, ledger, session } = await fixture({ create: async input => ({
      execute: async () => { entered.resolve(); await new Promise<void>(resolve => { input.signal.addEventListener("abort", () => resolve(), { once: true }); }); stopped.resolve(); return { outcome: "cancelled", value: null }; },
      dispose: async () => { order.push("dispose"); },
    }) }, async () => { order.push("release"); });
    await manager.submit("one", "one"); await entered.promise;
    await manager.submit("two", "two");
    expect(await manager.stop("old-run")).toBe(false);
    expect(await manager.stop(ledger.snapshot().runs.find(run => run.state === "running")!.runId)).toBe(true);
    await stopped.promise; await manager.waitForIdle();
    expect(order).toEqual(["dispose", "release"]);
    expect(ledger.snapshot()).toMatchObject({ paused: true, tasks: [{ state: "cancelled" }, { state: "pending" }] });
    await manager.dispose(); await session.close();
  });

  it("releases a lease and persists failed outcome when factory creation throws", async () => {
    let released = 0;
    const { manager, ledger, session } = await fixture({ create: async () => { throw new Error("factory failure"); } }, async () => { released++; });
    await manager.submit("one", "one"); await manager.waitForIdle();
    expect(released).toBe(1);
    expect(ledger.snapshot()).toMatchObject({ paused: true, runs: [{ state: "failed" }], tasks: [{ state: "failed" }] });
    expect(manager.failure).toBeInstanceOf(AggregateError);
    await manager.dispose(); await manager.dispose(); await session.close();
  });

  it("does not create the next instance until previous disposal settles", async () => {
    const entered = gate(); const cleanup = gate(); let created = 0;
    const { manager, session } = await fixture({ create: async () => { created++; return {
      execute: async () => ({ outcome: "completed", value: null }),
      dispose: async () => { if (created === 1) { entered.resolve(); await cleanup.promise; } },
    }; } });
    await manager.submit("a", "a"); await entered.promise;
    await manager.submit("b", "b"); expect(created).toBe(1);
    cleanup.resolve(); await manager.waitForIdle(); expect(created).toBe(2);
    await manager.dispose(); await session.close();
  });
});

describe("execution budget", () => {
  it("pauses overlapping approvals once but keeps the absolute deadline", () => {
    let now = 0; const budget = new ExecutionBudget(100, 500, { monotonic: () => now, wall: () => now });
    now = 10; budget.waitForApproval("a"); budget.waitForApproval("a");
    now = 40; budget.waitForApproval("b");
    now = 100; budget.settleApproval("a");
    now = 200; budget.settleApproval("b");
    expect(budget.remainingMs()).toBe(90);
    now = 220; budget.waitForApproval("c");
    now = 500; expect(budget.expired).toBe(true); expect(budget.remainingMs()).toBe(0);
    budget.settleApproval("c"); expect(budget.expired).toBe(true);
  });
});

it("releases the Harness lease even when disposal throws", async () => {
  let releases = 0;
  const { manager, ledger, session } = await fixture({ create: async () => ({ execute: async () => ({ outcome: "completed", value: "answer" }), dispose: async () => { throw new Error("still using generation"); } }) }, async () => { releases++; });
  await manager.submit("one", "one"); await manager.waitForIdle();
  expect(releases).toBe(1);
  expect(ledger.snapshot().runs[0]).toMatchObject({ state: "failed", result: null });
  await expect(manager.resume(ledger.snapshot().revision)).rejects.toThrow("failed");
  await expect(manager.dispose()).rejects.toThrow("failed"); await session.close();
});

it("reserves manual operations against new Runs while allowing content acceptance", async () => {
  const entered = gate(); const leave = gate(); let created = 0;
  const { manager, ledger, session } = await fixture({ create: async () => { created++; return { execute: async () => ({ outcome: "completed", value: "saved result" }), dispose: async () => {} }; } });
  const maintenance = manager.exclusive(async () => { entered.resolve(); await leave.promise; });
  await entered.promise;
  await manager.submit("one", "one");
  expect(created).toBe(0); expect(ledger.snapshot().queue).toHaveLength(1);
  await expect(manager.exclusive(async () => {})).rejects.toMatchObject({ code: "SESSION_BUSY" });
  leave.resolve(); await maintenance; await manager.waitForIdle();
  expect(ledger.snapshot().runs[0]).toMatchObject({ state: "completed", result: "saved result" });
  await manager.dispose(); await session.close();
});

it("runs a queued maintenance task without constructing a Loop", async () => {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const session = SessionHandle.createEphemeral({ registry, header: createSessionHeader({ sessionId: "operations", createdAt: "2026-10-03T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
  const ledger = await TaskLedger.open(session); let compacted = 0;
  const manager = new SessionRunManager({ ledger, harnessId: "main", acquire: () => { throw new Error("No Run lease for scheduling operation"); }, readConfiguration: () => ({ mode: "agent" }), operationForTask: () => async () => { compacted++; return { compacted: false }; } });
  await manager.submit("compact", "/compact"); await manager.waitForIdle();
  expect(compacted).toBe(1); expect(ledger.snapshot().runs).toEqual([]); expect(ledger.snapshot().tasks[0].state).toBe("completed");
  expect((await TaskLedger.open(session)).snapshot().tasks[0].result).toEqual({ compacted: false });
  await manager.dispose(); await session.close();
});

it("keeps an absolute deadline active while approvals pause execution time", async () => {
  vi.useFakeTimers();
  try {
    const expire = vi.fn();
    const budget = new RunBudget(100, Date.now() + 500, expire);
    budget.start(); budget.waitForApproval("a"); budget.waitForApproval("b");
    await vi.advanceTimersByTimeAsync(200); expect(expire).not.toHaveBeenCalled();
    budget.settleApproval("a");
    await vi.advanceTimersByTimeAsync(300); expect(expire).toHaveBeenCalledTimes(1);
    budget.dispose();
    await vi.advanceTimersByTimeAsync(1000); expect(expire).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("does not acquire a Harness for input whose absolute deadline has already expired", async () => {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const session = SessionHandle.createEphemeral({ registry, header: createSessionHeader({ sessionId: "expired", createdAt: "2026-10-03T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
  const ledger = await TaskLedger.open(session);
  const acquire = vi.fn(() => { throw new Error("expired input must not start"); });
  const manager = new SessionRunManager({ ledger, harnessId: "main", acquire, readConfiguration: () => ({ mode: "agent", deadline: Date.now() - 1 }) });
  await manager.submit("expired", "expired"); await manager.waitForIdle();
  expect(acquire).not.toHaveBeenCalled();
  expect(ledger.snapshot()).toMatchObject({ paused: true, runs: [], tasks: [{ state: "cancelled" }] });
  await manager.dispose(); await session.close();
});

it.each(["stop", "shutdown"] as const)("does not turn an execution settlement error into a successful %s", async action => {
  const entered = gate();
  const { manager, ledger, session } = await fixture({ create: async input => ({
    execute: async () => {
      entered.resolve();
      await new Promise<void>(resolve => input.signal.addEventListener("abort", () => resolve(), { once: true }));
      throw new AggregateError([new Error("checkpoint failed")], "settlement failed");
    },
    dispose: async () => {},
  }) });
  await manager.submit("one", "one"); await entered.promise;
  if (action === "shutdown") await manager.dispose();
  else await manager.stop(ledger.snapshot().runs.find(run => run.state === "running")!.runId);
  await manager.waitForIdle();
  expect(ledger.snapshot().runs[0]?.state).toBe("failed");
  expect(manager.failure).toBeInstanceOf(AggregateError);
  await manager.dispose(); await session.close();
});

it("preserves the unconfirmed server stop failure after abort", async () => {
  const entered = gate();
  const { manager, ledger, session } = await fixture({ create: async input => ({
    execute: async () => {
      entered.resolve();
      await new Promise<void>(done => input.signal.addEventListener("abort", () => done(), { once: true }));
      return { outcome: "failed", value: { error: "server stop unconfirmed" } };
    },
    dispose: async () => {},
  }) });
  await manager.submit("one", "one");
  await entered.promise;
  await manager.stopCurrent();
  await manager.waitForIdle();
  expect(ledger.snapshot().runs[0]).toMatchObject({ state: "failed", result: { error: "server stop unconfirmed" } });
  await manager.dispose(); await session.close();
});

it("reads updated model configuration only after the asynchronous Harness lease arrives", async () => {
  const entered = gate(); const permit = gate(); const seen: unknown[] = [];
  const { manager, ledger, session, setConfig } = await fixture({ create: async input => {
    seen.push(input.configuration); return { execute: async () => ({ outcome: "completed", value: null }), dispose: async () => {} };
  } }, async () => {}, async () => { entered.resolve(); await permit.promise; });
  await manager.submit("waiting-lease", "content"); await entered.promise;
  setConfig("changed-while-waiting"); permit.resolve(); await manager.waitForIdle();
  expect(seen).toEqual([{ model: "changed-while-waiting", mode: "agent" }]);
  expect(ledger.snapshot().runs[0]?.configuration).toMatchObject({ harnessExecutionDigest: "stable-content" });
  expect(Object.keys(ledger.snapshot().runs[0].harness).sort()).toEqual(["commit", "generationId", "harnessId", "revision"]);
  await manager.dispose(); await session.close();
});

it("retains unclaimed content on Harness recovery blocking and resumes after Host repair", async () => {
  let blocked = true;
  const { manager, ledger, session } = await fixture({ create: async () => ({ execute: async () => ({ outcome: "completed", value: "after repair" }), dispose: async () => {} }) }, async () => {}, async () => {
    if (blocked) throw Object.assign(new Error("repair required"), { code: "RECOVERY_BLOCKED" });
  });
  await manager.submit("recoverable", "keep my input"); await manager.waitForIdle();
  expect(ledger.snapshot()).toMatchObject({ paused: true, tasks: [{ state: "pending" }], runs: [] });
  expect(manager.blocked).toBe(false);
  blocked = false; await manager.resume(ledger.snapshot().revision); await manager.waitForIdle();
  expect(ledger.snapshot()).toMatchObject({ tasks: [{ state: "completed" }], runs: [{ result: "after repair" }] });
  await manager.dispose(); await session.close();
});


it("drains an active Run without abort and leaves the next task pending", async () => {
  const entered = gate(), finish = gate(); let accepting = true, executions = 0;
  const { manager, ledger, session } = await fixture({ create: async input => ({
    execute: async () => { executions++; entered.resolve(); await finish.promise; expect(input.signal.aborted).toBe(false); return { outcome: "completed", value: null }; },
    dispose: async () => {},
  }) }, async () => {}, async () => {}, () => accepting);
  await manager.submit("first", "first"); await entered.promise;
  await manager.submit("queued", "queued");
  accepting = false; finish.resolve(); await manager.waitForIdle();
  expect(executions).toBe(1);
  expect(ledger.snapshot().tasks.map(task => task.state)).toEqual(["completed", "pending"]);
  await manager.dispose(); await session.close();
});

describe("send after stop or failure", () => {
  const completes = { create: async () => ({ execute: async () => ({ outcome: "completed" as const, value: "ok" }), dispose: async () => {} }) };

  it("runs a new user message at once when the pause was left by a failed Run", async () => {
    let fail = true;
    const { manager, ledger, session } = await fixture({ create: async () => { if (fail) throw new Error("boom"); return completes.create(); } });
    await manager.submit("one", "one"); await manager.waitForIdle();
    expect(ledger.snapshot().paused).toBe(true);
    fail = false;
    await manager.submit("two", "two"); await manager.waitForIdle();
    expect(ledger.snapshot()).toMatchObject({ paused: false, queue: [], tasks: [{ state: "failed" }, { state: "completed" }] });
    await manager.dispose().catch(() => {}); await session.close();
  });

  it("keeps the queue paused and appends behind work left over from a stop", async () => {
    const entered = gate();
    const { manager, ledger, session } = await fixture({ create: async input => ({
      execute: async () => { entered.resolve(); await new Promise<void>(resolve => { input.signal.addEventListener("abort", () => resolve(), { once: true }); }); return { outcome: "cancelled", value: null }; },
      dispose: async () => {},
    }) });
    await manager.submit("one", "one"); await entered.promise;
    await manager.submit("two", "two");
    await manager.stop(ledger.snapshot().runs.find(run => run.state === "running")!.runId);
    await manager.waitForIdle();
    expect(ledger.snapshot().paused).toBe(true);
    await manager.submit("three", "three"); await manager.waitForIdle();
    const snapshot = ledger.snapshot();
    expect(snapshot.paused).toBe(true);
    expect(snapshot.queue.map(id => snapshot.tasks.find(task => task.taskId === id)!.content)).toEqual(["two", "three"]);
    await manager.dispose().catch(() => {}); await session.close();
  });

  it("does not resume a paused queue for a background wake", async () => {
    const { manager, ledger, session } = await fixture({ create: async () => { throw new Error("boom"); } });
    await manager.submit("one", "one"); await manager.waitForIdle();
    await manager.submit("background-wake:test", { kind: BACKGROUND_WAKE_KIND });
    expect(ledger.snapshot().paused).toBe(true);
    await manager.dispose().catch(() => {}); await session.close();
  });

  it("resumes the first send of a recovered (forked) Session", async () => {
    const { manager, ledger, session } = await fixture(completes);
    await ledger.submit("stale", "stale"); await ledger.cancel(ledger.snapshot().tasks[0].taskId, ledger.snapshot().revision);
    await ledger.setPaused(true, ledger.snapshot().revision);
    await manager.submit("first-after-fork", "hello"); await manager.waitForIdle();
    expect(ledger.snapshot()).toMatchObject({ paused: false, tasks: [{ state: "cancelled" }, { state: "completed" }] });
    await manager.dispose(); await session.close();
  });
});
