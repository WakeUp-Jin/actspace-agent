import { AgentScope } from "@actspace/scope";
import { describe, expect, it } from "vitest";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { SessionHandle } from "@actspace/session-persistence";
import { isBackgroundWake, type RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { taskCodecs } from "../task-events.js";
import { TaskLedger } from "../task-ledger.js";
import { SessionRunManager, type RunExecutionResult } from "../run-manager.js";

async function fixture(options: { readonly outcome?: (content: RuntimeJsonValue, signal: AbortSignal) => RunExecutionResult | Promise<RunExecutionResult>; readonly canStart?: () => boolean; readonly onFlush?: () => Promise<void>; readonly release?: () => Promise<void> } = {}) {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const session = SessionHandle.createEphemeral({ registry, onFlush: options.onFlush, header: createSessionHeader({ sessionId: "wake", createdAt: "2026-10-22T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
  const ledger = await TaskLedger.open(session);
  const state = { pending: false, executed: [] as RuntimeJsonValue[] };
  const factory = { create: async (input: { readonly initial: { readonly content: RuntimeJsonValue }; readonly signal: AbortSignal }) => ({
    execute: async () => { state.executed.push(input.initial.content); if (isBackgroundWake(input.initial.content)) state.pending = false; return options.outcome?.(input.initial.content, input.signal) ?? { outcome: "completed" as const, value: null }; },
    dispose: async () => {},
  }) };
  const manager = new SessionRunManager({ ledger, harnessId: "main", readConfiguration: () => ({ mode: "agent" }), hasPendingNotifications: () => state.pending, canStart: options.canStart,
    acquire: async () => ({ scope: new AgentScope("wake-run"), context: {}, harnessId: "main", generationId: "g1", revision: 1, getService: <T>() => factory as T, release: options.release ?? (async () => {}) }) });
  const settle = () => manager.waitForIdle();
  return { manager, ledger, session, state, settle };
}
const wakes = (contents: readonly RuntimeJsonValue[]) => contents.filter(content => isBackgroundWake(content)).length;

describe("background wake", () => {
  it("submits one wake task for an idle Session with pending notifications", async () => {
    const { manager, ledger, session, state, settle } = await fixture();
    state.pending = true;
    void manager.wake(); void manager.wake();
    await settle();
    expect(wakes(state.executed)).toBe(1);
    expect(ledger.snapshot().tasks).toEqual([expect.objectContaining({ submissionId: expect.stringMatching(/^background-wake:/), state: "completed" })]);
    expect(session.journal.events.filter(event => event.type === "user/message")).toEqual([]);
    await manager.dispose(); await session.close();
  });

  it("does nothing without pending notifications, while paused or while draining", async () => {
    const idle = await fixture();
    void idle.manager.wake(); await idle.settle();
    expect(idle.state.executed).toEqual([]);

    const paused = await fixture();
    await paused.ledger.pause(); paused.state.pending = true;
    void paused.manager.wake(); await paused.settle();
    expect(paused.state.executed).toEqual([]);

    const draining = await fixture({ canStart: () => false });
    draining.state.pending = true;
    void draining.manager.wake(); await draining.settle();
    expect(draining.state.executed).toEqual([]);
    for (const value of [idle, paused, draining]) { await value.manager.dispose(); await value.session.close(); }
  });

  it("lets queued user work read the notification instead of waking", async () => {
    const { manager, state, session, settle } = await fixture();
    state.pending = true;
    await manager.submit("user", "hello");
    await settle();
    expect(state.executed[0]).toBe("hello");
    // The fake Run does not claim notifications; a wake follows the user Run.
    expect(wakes(state.executed)).toBe(1);
    await manager.dispose(); await session.close();
  });

  it("wakes after a Run settles when a notification arrived during its last step", async () => {
    const { manager, state, session, settle } = await fixture({ outcome: content => { if (content === "hello") state.pending = true; return { outcome: "completed", value: null }; } });
    await manager.submit("user", "hello");
    await settle();
    expect(state.executed).toEqual(["hello", { kind: "background-wake" }]);
    await manager.dispose(); await session.close();
  });

  it("allows a second explicit wake after failure, then waits for a user action", async () => {
    const { manager, state, session, settle } = await fixture({ outcome: content => isBackgroundWake(content) ? (state.pending = true, { outcome: "failed", value: null }) : { outcome: "completed", value: null } });
    state.pending = true;
    void manager.wake(); await settle();
    expect(wakes(state.executed)).toBe(1);
    void manager.wake(); await settle();
    expect(wakes(state.executed)).toBe(1);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(2);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(2);
    await manager.submit("rearm", "user message"); await settle();
    expect(wakes(state.executed)).toBe(3);
    await manager.dispose(); await session.close();
  });

  it("accepts a wake and resumes an empty paused queue in one commit", async () => {
    const { manager, ledger, session, state, settle } = await fixture();
    await ledger.pause(); state.pending = true;
    const snapshots: unknown[] = [];
    ledger.subscribe(snapshot => { snapshots.push({ paused: snapshot.paused, queued: snapshot.queue.length }); });
    await manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(1);
    expect(snapshots[0]).toEqual({ paused: false, queued: 1 });
    await manager.dispose(); await session.close();
  });

  it("keeps older queued user work paused on an explicit delivery", async () => {
    const { manager, ledger, session, state, settle } = await fixture();
    await ledger.pause(); await ledger.submit("queued", "user work"); state.pending = true;
    void manager.wake({ resumePaused: true }); await settle();
    expect(state.executed).toEqual([]);
    expect(ledger.snapshot()).toMatchObject({ paused: true, tasks: [{ content: "user work", state: "pending" }] });
    await manager.dispose(); await session.close();
  });

  it("clears consecutive failures after a completed wake", async () => {
    let attempts = 0;
    const { manager, session, state, settle } = await fixture({ outcome: () => {
      state.pending = true;
      return { outcome: ++attempts === 2 ? "completed" : "failed", value: null };
    } });
    state.pending = true;
    void manager.wake(); await settle();
    void manager.wake({ resumePaused: true }); await settle();
    // The successful second Run clears the counter and automatically starts the third.
    expect(wakes(state.executed)).toBe(3);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(4);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(4);
    await manager.dispose(); await session.close();
  });

  it("clears the failure limit when the user explicitly resumes", async () => {
    const { manager, ledger, session, state, settle } = await fixture({ outcome: () => {
      state.pending = true; return { outcome: "failed", value: null };
    } });
    state.pending = true;
    void manager.wake(); await settle();
    void manager.wake({ resumePaused: true }); await settle();
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(2);
    await manager.resume(ledger.snapshot().revision); await settle();
    expect(wakes(state.executed)).toBe(3);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(4);
    await manager.dispose(); await session.close();
  });

  it("does not count a user stop and retains a later delivery during cancellation cleanup", async () => {
    let attempts = 0;
    let entered!: () => void;
    let finishCleanup!: () => void;
    const running = new Promise<void>(resolve => { entered = resolve; });
    const cleanup = new Promise<void>(resolve => { finishCleanup = resolve; });
    const { manager, ledger, session, state, settle } = await fixture({ outcome: async (_content, signal) => {
      state.pending = true;
      if (++attempts === 2) {
        entered();
        await new Promise<void>(resolve => { signal.addEventListener("abort", () => resolve(), { once: true }); });
        await cleanup;
        return { outcome: "cancelled", value: null };
      }
      return { outcome: "failed", value: null };
    } });
    state.pending = true;
    void manager.wake(); await settle();
    void manager.wake({ resumePaused: true }); await running;
    await manager.stop(ledger.snapshot().runs.find(run => run.state === "running")!.runId);
    // This call represents a NEW delivery after stop; it must survive the active Run's cleanup.
    void manager.wake({ resumePaused: true });
    finishCleanup(); await settle();
    expect(wakes(state.executed)).toBe(3);
    void manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(3);
    await manager.dispose(); await session.close();
  });

  it("does not enqueue a stale wake when the Run settles before the stop pause is durable", async () => {
    let releaseRun!: () => void, enteredRelease!: () => void, releasePause!: () => void, enteredPause!: () => void;
    const runRelease = new Promise<void>(resolve => { releaseRun = resolve; });
    const releasing = new Promise<void>(resolve => { enteredRelease = resolve; });
    const pauseFlush = new Promise<void>(resolve => { releasePause = resolve; });
    const pausing = new Promise<void>(resolve => { enteredPause = resolve; });
    let holdPause = false, releases = 0, attempts = 0;
    const { manager, ledger, session, state, settle } = await fixture({
      outcome: () => { if (++attempts === 1) state.pending = true; return { outcome: "completed", value: null }; },
      release: async () => { if (++releases === 1) { enteredRelease(); await runRelease; } },
      onFlush: async () => { if (holdPause) { holdPause = false; enteredPause(); await pauseFlush; } },
    });
    state.pending = true;
    void manager.wake(); await releasing;
    const runId = ledger.snapshot().runs[0].runId;
    holdPause = true;
    const stopping = manager.stop(runId); await pausing;
    releaseRun(); await manager.waitForSettlement(runId);
    releasePause(); await stopping; await settle();
    expect(ledger.snapshot()).toMatchObject({ paused: true, queue: [] });
    expect(wakes(state.executed)).toBe(1);
    await manager.wake({ resumePaused: true }); await settle();
    expect(wakes(state.executed)).toBe(2);
    await manager.dispose(); await session.close();
  });
});
