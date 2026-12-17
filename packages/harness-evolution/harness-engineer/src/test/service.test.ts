import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { engineerRunId, homePath, parseEngineerRunId, type HarnessEvaluationService } from "@actspace/shared";
import { updateEvolutionSettings } from "@actspace/harness-repo";
import { HarnessEvolution, type HarnessEvolutionDeps } from "../service.js";
import { readEvolutionState, writeEvolutionState } from "../state.js";
import { fakeApp, fakeEdits, staticSource, tempRoot, until } from "./helpers.js";

const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m, 0, 0).getTime();

async function setup(overrides: Partial<HarnessEvolutionDeps> & { now?: () => number } = {}) {
  const dataRoot = await tempRoot();
  const app = fakeApp();
  const edits = fakeEdits();
  const errors: unknown[] = [];
  const clock = { now: at(2, 20) };
  const service = new HarnessEvolution({
    dataRoot, application: () => app, edits: async () => edits, evaluation: () => undefined,
    sources: () => [staticSource("a"), staticSource("b")],
    now: () => clock.now, pollMs: 1, tickMs: 3_600_000, newRunId: (() => { let n = 0; return () => `run-${++n}`; })(),
    onError: (error) => errors.push(error), ...overrides,
  });
  return { dataRoot, app, edits, errors, clock, service };
}

it("filters the context usage and override warnings by the selected Agent (D2)", async () => {
  const contextSnapshot = vi.fn(async (agentId?: string) => agentId === "agt_y" ? { version: 1, entries: [], bundles: [], resident: { used: 31, limit: 8000 }, warnings: [{ code: "user-content-changed" as const, message: "Y 覆盖停用" }] } : undefined);
  const { service } = await setup({ contextSnapshot });
  try {
    expect(await service.overview({ agentId: "agt_y" })).toMatchObject({ resident: { used: 31, limit: 8000 }, contextWarnings: [{ message: "Y 覆盖停用" }] });
    expect(contextSnapshot).toHaveBeenLastCalledWith("agt_y");
    expect(await service.overview({ agentId: "missing" })).not.toHaveProperty("resident");
  } finally { await service.dispose(); }
});

it("keeps the overview available if reading the selected Harness fails", async () => {
  const error = new Error("无法装配 Harness");
  const { service, errors } = await setup({ contextSnapshot: async () => { throw error; } });
  try {
    const overview = await service.overview({ agentId: "broken" });
    expect(overview).toMatchObject({ state: "never-run", pendingReviewCount: 0 });
    expect(overview).not.toHaveProperty("resident");
    expect(overview).not.toHaveProperty("contextWarnings");
    expect(errors).toContain(error);
  } finally { await service.dispose(); }
});

describe("schedule", () => {
  it("starts a run when the daily time comes, only when the Harness is idle", async () => {
    const contextSnapshot = vi.fn(async () => undefined);
    const { dataRoot, app, clock, service } = await setup({ contextSnapshot });
    await service.open();
    expect((await service.overview()).nextRunAt).toBe(new Date(at(3, 3)).toISOString());
    contextSnapshot.mockClear();
    clock.now = at(3, 2, 59);
    await service.tick();
    expect(app.calls.created).toHaveLength(0);
    clock.now = at(3, 3, 0);
    app.idle = false;
    await service.tick();
    expect(app.calls.created).toHaveLength(0);
    app.idle = true;
    await service.tick();
    await until(() => app.calls.submitted.length === 1, "submit");
    expect(contextSnapshot).not.toHaveBeenCalled();
    expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ runId: "run-1", trigger: "scheduled" });
    expect((await service.overview()).state).toBe("running");
    app.taskState = "completed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "completed", "completed");
    const state = await readEvolutionState(dataRoot);
    expect(state.nextRunAt).toBe(new Date(at(4, 3)).toISOString());
    // The outcome is written before the run slot is released; wait for the slot, not a fixed order.
    await until(async () => (await service.overview()).state === "idle", "idle");
    await service.dispose();
  });

  it("makes up a schedule missed while the app was closed exactly once", async () => {
    const { dataRoot, app, clock, service } = await setup();
    await writeEvolutionState(dataRoot, { schemaVersion: 1, nextRunAt: new Date(at(1, 3)).toISOString() });
    await service.open();
    expect((await readEvolutionState(dataRoot)).missedSchedule).toBe(true);
    app.idle = false;
    await service.tick();
    expect(app.calls.created).toHaveLength(0);
    app.idle = true;
    await service.tick();
    await until(() => app.calls.submitted.length === 1, "catch-up submit");
    expect((await readEvolutionState(dataRoot)).lastRun?.trigger).toBe("catch-up");
    app.taskState = "completed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "completed", "completed");
    clock.now = at(2, 21);
    await service.tick();
    await service.tick();
    expect(app.calls.created).toHaveLength(1);
    expect((await readEvolutionState(dataRoot)).missedSchedule).toBeUndefined();
    await service.dispose();
  });

  it("never runs on a schedule when the schedule is off, and a changed time applies at once", async () => {
    const { dataRoot, app, clock, service } = await setup();
    await updateEvolutionSettings(dataRoot, { schedule: { enabled: false } });
    await service.open();
    expect((await service.overview()).nextRunAt).toBeUndefined();
    clock.now = at(5, 12);
    await service.tick();
    expect(app.calls.created).toHaveLength(0);
    await service.setSettings({ schedule: { enabled: true, time: "13:30" } });
    expect((await service.overview()).nextRunAt).toBe(new Date(at(5, 13, 30)).toISOString());
    await service.setSettings({ schedule: { enabled: false } });
    expect((await service.overview()).nextRunAt).toBeUndefined();
    await service.dispose();
  });

  it("checks the schedule on its own timer", async () => {
    vi.useFakeTimers();
    try {
      const { app, clock, service } = await setup({ tickMs: 1000 });
      await service.open();
      clock.now = at(3, 3, 1);
      await vi.advanceTimersByTimeAsync(1100);
      vi.useRealTimers();
      await until(() => app.calls.created.length === 1, "timer tick run");
      await service.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe("one run", () => {
  it("creates a marked full-access session in the run directory and writes every source overview", async () => {
    const { dataRoot, app, service } = await setup();
    await service.open();
    const started = await service.runNow();
    expect(started).toEqual({ started: true, runId: "run-1" });
    await until(() => app.calls.submitted.length === 1, "submit");
    const runDir = join(homePath(dataRoot, "harnessEvolutionRuns"), "run-1");
    expect(app.calls.created[0]).toEqual([undefined, runDir, "agent", undefined, { runId: "run-1" }]);
    expect(app.calls.permission[0]).toEqual(["engineer-session", "full-access"]);
    expect((await readdir(runDir)).sort()).toEqual(["a.md", "b.md", "overview.md"]);
    expect(await readFile(join(runDir, "a.md"), "utf8")).toContain("概览 a");
    const index = await readFile(join(runDir, "overview.md"), "utf8");
    expect(index).toContain("源 a");
    expect(index).toContain("读 b");
    const task = String(app.calls.submitted[0]![2]);
    expect(task).toContain(runDir);
    expect(task).toContain("说明 a");
    expect(await service.lastRunSession()).toEqual({ sessionId: "engineer-session", running: true });
    app.taskState = "completed";
    await until(async () => (await service.lastRunSession())?.running === false, "run end");
    expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ runId: "run-1", sessionId: "engineer-session", outcome: "completed", trigger: "manual" });
    await service.dispose();
  });

  it("refuses a second run while one is running", async () => {
    const { app, service } = await setup();
    await service.open();
    await service.runNow();
    const again = await service.runNow();
    expect(again).toMatchObject({ started: false, reason: "already-running" });
    await until(() => app.calls.submitted.length === 1, "submit");
    expect(app.calls.created).toHaveLength(1);
    await service.stop();
    await service.dispose();
  });

  it("propagates failure to durably stop an accepted task", async () => {
    const { dataRoot, app, service } = await setup();
    app.abortRun = async () => { throw new Error("stop flush failed"); };
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    await expect(service.stop()).rejects.toThrow("stop flush failed");
    expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ outcome: "failed" });
    await service.dispose();
  });

  it("stops the run: aborts the session and records stopped", async () => {
    const { dataRoot, app, service } = await setup();
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    await service.stop();
    expect(app.calls.aborted).toEqual([["engineer-session", "harness-evolution-stop", "task-1"]]);
    expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ outcome: "stopped" });
    expect((await service.overview()).state).toBe("idle");
    expect((await service.runNow()).started).toBe(true);
    await service.stop();
    await service.dispose();
  });

  it("records a failed run with the reason when the session cannot be created", async () => {
    const { dataRoot, app, errors, service } = await setup();
    app.fail = new Error("没有可用的模型");
    await service.open();
    await service.runNow();
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "failed", "failed");
    expect((await readEvolutionState(dataRoot)).lastRun?.error).toBe("没有可用的模型");
    // The state file is written a moment before the in-memory run flag clears, so wait for the overview to settle.
    await until(async () => (await service.overview()).state === "last-failed", "last-failed");
    expect(errors).toHaveLength(1);
    await service.dispose();
  });

  it("records the run error of a failed task", async () => {
    const { dataRoot, app, service } = await setup();
    app.runResult = { error: { message: "模型 401" } };
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    app.taskState = "failed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "failed", "failed");
    expect((await readEvolutionState(dataRoot)).lastRun?.error).toBe("模型 401");
    await service.dispose();
  });

  it("reads the reason of a failed turn from the session journal when the run result is empty", async () => {
    const { dataRoot, app, service } = await setup();
    app.runResult = null;
    app.turnEnd = { turnId: "t1", reason: "failed", failure: { kind: "unknown", message: "Session records may contain only plain JSON values.", retryable: false, attempt: 1 } };
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    app.taskState = "failed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "failed", "failed");
    expect((await readEvolutionState(dataRoot)).lastRun?.error).toBe("Session records may contain only plain JSON values.");
    await service.dispose();
  });

  it("overview carries the last failure reason, and drops it after a successful run", async () => {
    const { dataRoot, app, service } = await setup();
    app.runResult = { error: { message: "模型 401" } };
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    app.taskState = "failed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "failed", "failed");
    // The persisted failure can precede release of the active run slot.
    await until(async () => (await service.overview()).state === "last-failed", "last-failed");
    expect(await service.overview()).toMatchObject({ state: "last-failed", lastRunError: "模型 401" });
    app.runResult = null;
    app.taskState = "completed";
    await service.runNow();
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "completed", "completed");
    // The state file is written a moment before the in-memory run flag clears, so wait for the overview to settle.
    await until(async () => (await service.overview()).state === "idle", "idle");
    const overview = await service.overview();
    expect(overview).not.toHaveProperty("lastRunError");
    await service.dispose();
  });

  it("falls back to the generic text when neither the result nor the last turn says why", async () => {
    const { dataRoot, app, service } = await setup();
    app.runResult = null;
    app.turnEnd = { turnId: "t1", reason: "completed" };
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    app.taskState = "failed";
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.outcome === "failed", "failed");
    expect((await readEvolutionState(dataRoot)).lastRun?.error).toBe("运行失败。");
    await service.dispose();
  });

  it("keeps a failing source from stopping the run and writes the error into its overview", async () => {
    const failing = { ...staticSource("bad"), overview: async () => { throw new Error("读不到"); } };
    const { dataRoot, app, errors, service } = await setup({ sources: () => [failing, staticSource("ok")] });
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    const runDir = join(homePath(dataRoot, "harnessEvolutionRuns"), "run-1");
    expect(await readFile(join(runDir, "bad.md"), "utf8")).toContain("概览生成失败：读不到");
    expect(await readFile(join(runDir, "ok.md"), "utf8")).toContain("概览 ok");
    expect(errors).toHaveLength(1);
    await service.stop();
    await service.dispose();
  });

  it("marks a run that was cut off by an exit as failed after the restart", async () => {
    const { dataRoot, service } = await setup();
    await writeEvolutionState(dataRoot, { schemaVersion: 1, lastRun: { runId: "old", trigger: "manual", startedAt: new Date(at(2, 3)).toISOString(), sessionId: "s-old" } });
    await service.open();
    const state = await readEvolutionState(dataRoot);
    expect(state.lastRun).toMatchObject({ runId: "old", outcome: "failed", error: "应用退出" });
    expect(state.lastRun?.endedAt).toBeDefined();
    expect(await service.overview()).toMatchObject({ state: "last-failed" });
    expect(await service.lastRunSession()).toEqual({ sessionId: "s-old", running: false });
    await service.dispose();
  });

  it("does not write an end state when the app shuts down mid-run, so the next start reads it as cut off", async () => {
    const { dataRoot, app, service } = await setup();
    await service.open();
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    await service.dispose();
    const last = (await readEvolutionState(dataRoot)).lastRun;
    expect(last?.endedAt).toBeUndefined();
    expect(last?.sessionId).toBe("engineer-session");
  });

  it("waits for startup recovery when a run is requested before open() has finished", async () => {
    const { dataRoot, app, service } = await setup();
    const opening = service.open();
    const started = service.runNow();
    await opening;
    expect(await started).toMatchObject({ started: true });
    await until(() => app.calls.submitted.length === 1, "submit");
    expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ runId: "run-1", sessionId: "engineer-session" });
    expect((await readEvolutionState(dataRoot)).lastRun?.error).toBeUndefined();
    await service.stop();
    await service.dispose();
  });

  it("says not-ready without an application service", async () => {
    const { service } = await setup({ application: () => undefined });
    await service.open();
    expect(await service.runNow()).toMatchObject({ started: false, reason: "not-ready" });
    await service.dispose();
  });
});

describe("service methods", () => {
  it("forwards edits, decisions and history to PluginEdits and maps the overview counts", async () => {
    const { edits, service } = await setup();
    edits.edits = [
      { id: "a", title: "A", reason: "为了 A", status: "pending-review", runId: "r" },
      { id: "b", title: "B", status: "evaluating" },
      { id: "c", title: "C", status: "needs-update", statusNote: "冲突" },
    ];
    edits.history = [{ id: "h", ref: "a".repeat(40), title: "H", at: "2026-12-01T00:00:00.000Z", result: "applied", source: { kind: "user" } }];
    await service.open();
    expect(await service.overview()).toMatchObject({ pendingReviewCount: 1, processingCount: 2, state: "never-run" });
    expect(await service.listEdits()).toEqual([
      { id: "a", title: "A", reason: "为了 A", status: "pending-review" },
      { id: "b", title: "B", status: "evaluating" },
      { id: "c", title: "C", status: "needs-update", statusNote: "冲突" },
    ]);
    expect(await service.getEdit("a")).toMatchObject({ runId: "r" });
    expect(await service.getEdit("zzz")).toBeUndefined();
    await service.decide("a", "reject", "不要");
    await service.retry("b");
    await service.decide("c", "reject");
    expect(edits.calls).toEqual({ decide: [["a", "reject", "不要"], ["c", "reject", undefined]], retry: [["b"]] });
    expect(await service.history()).toBe(edits.history);
    await service.dispose();
  });

  it("counts pending and processing edits for one Agent when the overview is filtered, and for everyone otherwise", async () => {
    const { edits, service } = await setup();
    edits.edits = [
      { id: "a", title: "A", status: "pending-review", agentId: "agt_one" },
      { id: "b", title: "B", status: "pending-review", agentId: "agt_two" },
      { id: "c", title: "C", status: "evaluating", agentId: "agt_one" },
      { id: "d", title: "D", status: "failed", agentId: "agt_two" },
      { id: "e", title: "E", status: "needs-update" },
    ];
    await service.open();
    expect(await service.overview()).toMatchObject({ pendingReviewCount: 2, processingCount: 3 });
    expect(await service.overview({})).toMatchObject({ pendingReviewCount: 2, processingCount: 3 });
    expect(await service.overview({ agentId: "agt_one" })).toMatchObject({ pendingReviewCount: 1, processingCount: 1, state: "never-run" });
    expect(await service.overview({ agentId: "agt_two" })).toMatchObject({ pendingReviewCount: 1, processingCount: 1 });
    expect(await service.overview({ agentId: "agt_none" })).toMatchObject({ pendingReviewCount: 0, processingCount: 0 });
    await service.dispose();
  });

  it("returns empty lists and refuses decisions when the edit flow is not available", async () => {
    const { errors, service } = await setup({ edits: async () => { throw new Error("固定 Harness"); } });
    await service.open();
    expect(await service.listEdits()).toEqual([]);
    expect(await service.history()).toEqual([]);
    await expect(service.decide("a", "approve")).rejects.toThrow("固定 Harness");
    expect(errors.length).toBeGreaterThan(0);
    await service.dispose();
  });

  it("forwards the environment check to harness.evaluation, and reports unavailable without it", async () => {
    const environment = {
      base: { ok: true }, local: { ok: true },
      modal: { connected: false, component: "missing" as const }, daytona: { connected: false, component: "missing" as const },
    };
    const evaluation = { checkEnvironment: vi.fn(async () => environment) } as unknown as HarnessEvaluationService;
    const withService = await setup({ evaluation: () => evaluation });
    await withService.service.open();
    expect(await withService.service.checkEnvironment()).toBe(environment);
    await withService.service.dispose();
    const without = await setup();
    await without.service.open();
    expect(await without.service.checkEnvironment()).toEqual({
      base: { ok: false, detail: "评估服务不可用" }, local: { ok: false },
      modal: { connected: false, component: "missing" }, daytona: { connected: false, component: "missing" },
    });
    const unavailable = { ok: false, reason: "unavailable", message: "评估服务不可用。" };
    expect(await without.service.installEvaluationComponent("modal")).toEqual(unavailable);
    expect(await without.service.connectEvaluationProvider({ provider: "daytona", apiKey: "dtn_fake" })).toEqual(unavailable);
    expect(await without.service.disconnectEvaluationProvider("modal")).toEqual(unavailable);
    await without.service.dispose();
  });

  describe("evaluation providers", () => {
    const status = {
      base: { ok: true }, local: { ok: true },
      modal: { connected: true, label: "ak-1…abcd", component: "installed" as const }, daytona: { connected: false, component: "missing" as const },
    };
    const fakeEvaluation = (overrides: Record<string, unknown> = {}) => ({
      installComponent: vi.fn(async () => ({ ok: true, status })),
      connectProvider: vi.fn(async () => ({ ok: true, status })),
      disconnectProvider: vi.fn(async () => ({ ok: true, status })),
      ...overrides,
    }) as unknown as HarnessEvaluationService & { installComponent: ReturnType<typeof vi.fn>; connectProvider: ReturnType<typeof vi.fn>; disconnectProvider: ReturnType<typeof vi.fn> };

    it("forwards install to the evaluation service", async () => {
      const evaluation = fakeEvaluation();
      const { service } = await setup({ evaluation: () => evaluation });
      await service.open();
      expect(await service.installEvaluationComponent("daytona")).toEqual({ ok: true, status });
      expect(evaluation.installComponent).toHaveBeenCalledWith("daytona");
      await service.dispose();
    });

    it("selects the provider only when the connection is new", async () => {
      const evaluation = fakeEvaluation({ connectProvider: vi.fn(async () => ({ ok: true, status, newlyConnected: true })) });
      const { service } = await setup({ evaluation: () => evaluation });
      await service.open();
      const input = { provider: "modal" as const, tokenId: "ak-FAKE", tokenSecret: "as-FAKE" };
      expect(await service.connectEvaluationProvider(input)).toEqual({ ok: true, status, newlyConnected: true });
      expect(evaluation.connectProvider).toHaveBeenCalledWith(input);
      expect((await service.getSettings()).evaluation.place).toBe("modal");
      await service.dispose();

      const again = fakeEvaluation();
      const second = await setup({ evaluation: () => again });
      await second.service.open();
      await second.service.connectEvaluationProvider({ provider: "daytona", apiKey: "dtn_fake" });
      expect((await second.service.getSettings()).evaluation.place).toBe("local");
      await second.service.dispose();

      const failed = fakeEvaluation({ connectProvider: vi.fn(async () => ({ ok: false, reason: "rejected", message: "Modal 没有接受这个 Token。" })) });
      const third = await setup({ evaluation: () => failed });
      await third.service.open();
      expect(await third.service.connectEvaluationProvider(input)).toMatchObject({ ok: false, reason: "rejected" });
      expect((await third.service.getSettings()).evaluation.place).toBe("local");
      await third.service.dispose();
    });

    it("goes back to the local environment only when the selected provider is disconnected", async () => {
      const evaluation = fakeEvaluation();
      const { dataRoot, service } = await setup({ evaluation: () => evaluation });
      await service.open();
      await updateEvolutionSettings(dataRoot, { evaluation: { place: "modal" } });
      await service.disconnectEvaluationProvider("daytona");
      expect((await service.getSettings()).evaluation.place).toBe("modal");
      expect(await service.disconnectEvaluationProvider("modal")).toEqual({ ok: true, status });
      expect(evaluation.disconnectProvider).toHaveBeenLastCalledWith("modal");
      expect((await service.getSettings()).evaluation.place).toBe("local");
      await service.dispose();

      const failed = fakeEvaluation({ disconnectProvider: vi.fn(async () => ({ ok: false, reason: "busy", message: "组件还在安装，稍后再试。" })) });
      const second = await setup({ evaluation: () => failed });
      await second.service.open();
      await updateEvolutionSettings(second.dataRoot, { evaluation: { place: "modal" } });
      expect(await second.service.disconnectEvaluationProvider("modal")).toMatchObject({ ok: false, reason: "busy" });
      expect((await second.service.getSettings()).evaluation.place).toBe("modal");
      await second.service.dispose();
    });
  });

  it("reads and writes settings, rejecting a bad patch", async () => {
    const { service } = await setup();
    await service.open();
    expect((await service.getSettings()).evaluation.trialsPerTask).toBe(2);
    expect((await service.setSettings({ evaluation: { trialsPerTask: 4 } })).evaluation.trialsPerTask).toBe(4);
    expect((await service.getSettings()).evaluation.trialsPerTask).toBe(4);
    await expect(service.setSettings({ evaluation: { trialsPerTask: 99 } })).rejects.toThrow("trialsPerTask");
    await service.dispose();
  });

  it("pushes passive edit changes, run changes and settings changes to subscribers", async () => {
    const { app, edits, service } = await setup();
    await service.open();
    const seen: unknown[] = [];
    const stop = service.subscribe((change) => seen.push(change));
    await until(() => true);
    edits.emit({ name: "x", status: "pending-review", passive: true });
    edits.emit({ name: "y", status: "editing", passive: false });
    await service.setSettings({ schedule: { time: "04:00" } });
    await service.runNow();
    await until(() => app.calls.submitted.length === 1, "submit");
    app.taskState = "completed";
    await until(() => seen.filter((change) => (change as { kind: string }).kind === "run").length >= 3, "run changes");
    expect(seen).toContainEqual({ kind: "edit", editId: "x" });
    expect(seen).not.toContainEqual({ kind: "edit", editId: "y" });
    expect(seen).toContainEqual({ kind: "settings" });
    stop();
    const count = seen.length;
    edits.emit({ name: "z", status: "pending-review", passive: true });
    expect(seen).toHaveLength(count);
    await service.dispose();
  });

  it("opens the edit flow once at startup, so edits that were evaluating resume", async () => {
    const open = vi.fn(async () => fakeEdits());
    const { service } = await setup({ edits: open });
    await service.open();
    await until(() => open.mock.calls.length === 1, "edit flow opened");
    await service.listEdits();
    await service.history();
    expect(open).toHaveBeenCalledTimes(1);
    await service.dispose();
  });
});

it("submits the overridden first-task template to the engineer", async () => {
  const { ContextTextRegistry } = await import("@actspace/context-texts");
  const { TEXTS } = await import("../texts.js");
  const texts = new ContextTextRegistry(); TEXTS.forEach(entry => { texts.register(entry); });
  const id = TEXTS[0].id;
  texts.registerBundles([{ name: "fixture", order: 0, files: [{ entryId: id, path: `context/${id}.md`, mode: "replace", text: "Engineer override {{runId}}" }] }]);
  const { service, app } = await setup({ getText: (id, vars) => texts.get(id, vars) });
  try {
    await service.open(); await service.runNow();
    await until(() => app.calls.submitted.length === 1);
    expect(app.calls.submitted[0]?.[2]).toBe("Engineer override run-1");
  } finally { await service.dispose(); }
});

describe("per Agent", () => {
  const X = "agt_xxxxxxxxxxxx";
  const Y = "agt_yyyyyyyyyyyy";
  const listed = (sessionId: string, updatedAt: string, ownerAgentId?: string) => ({ sessionId, updatedAt, ...(ownerAgentId ? { ownerAgentId } : {}) }) as never;

  async function agentSetup(known: string[] = [X, Y]) {
    const t = await setup({ agents: { exists: async (id: string) => known.includes(id), nameOf: async (id: string) => (id === X ? "天气助手" : undefined) } });
    t.app.taskState = "completed";
    return t;
  }

  it("the engineer's run marker carries the Agent it works for, and parses back", () => {
    expect(engineerRunId("run-1")).toBe("run-1");
    expect(engineerRunId("run-1", "main")).toBe("run-1");
    expect(engineerRunId("run-1", X)).toBe(`run-1@${X}`);
    expect(parseEngineerRunId("run-1")).toEqual({ runId: "run-1" });
    expect(parseEngineerRunId(`run-1@${X}`)).toEqual({ runId: "run-1", agentId: X });
  });

  it("a run goes through the base group first, then each Agent that has new Sessions, one Session and run directory each", async () => {
    const { dataRoot, app, service } = await agentSetup();
    app.listSessions = async () => [listed("plain", "2026-12-02T01:00:00Z"), listed("x1", "2026-12-02T02:00:00Z", X), listed("y1", "2026-12-02T03:00:00Z", Y)];
    await service.open();
    await service.runNow();
    await until(async () => app.calls.created.length === 3 && (await readEvolutionState(dataRoot)).lastRun?.endedAt !== undefined, "three targets");
    const runRoot = join(homePath(dataRoot, "harnessEvolutionRuns"), "run-1");
    expect(app.calls.created.map(call => [call[1], (call[4] as { runId: string }).runId])).toEqual([
      [runRoot, "run-1"],
      [join(runRoot, "agents", X), `run-1@${X}`],
      [join(runRoot, "agents", Y), `run-1@${Y}`],
    ]);
    expect(String(app.calls.submitted[1]![2])).toContain("天气助手");
    expect(String(app.calls.submitted[1]![2])).toContain(X);
    const state = await readEvolutionState(dataRoot);
    expect(Object.keys(state.agents ?? {}).sort()).toEqual(["main", X, Y].sort());
    expect(state.lastRun).toMatchObject({ outcome: "completed" });
    await service.dispose();
  });

  it("never lists the external engine Agents as targets, even with new Sessions and a roster that knows them", async () => {
    const { dataRoot, app, service } = await agentSetup([X, "agt_claude-code", "agt_codex"]);
    app.listSessions = async () => [listed("x1", "2026-12-02T02:00:00Z", X), listed("cc", "2026-12-02T03:00:00Z", "agt_claude-code"), listed("cx", "2026-12-02T04:00:00Z", "agt_codex")];
    await service.open();
    await service.runNow();
    await until(async () => (await readEvolutionState(dataRoot)).lastRun?.endedAt !== undefined, "run");
    expect(app.calls.created.map(call => (call[4] as { runId: string }).runId)).toEqual(["run-1", `run-1@${X}`]);
    expect(Object.keys((await readEvolutionState(dataRoot)).agents ?? {}).sort()).toEqual(["main", X].sort());
    await service.dispose();
  });

  it("an Agent with no Session newer than its last run is left alone, and one that is gone from the roster is skipped", async () => {
    const { dataRoot, app, service, clock } = await agentSetup([X]);

    async function runToCompletion(runId: string) {
      const finished = Promise.withResolvers<void>();
      const unsubscribe = service.subscribe(change => {
        if (change.kind !== "run") return;
        // The final notification is synchronous. Let the run's finally release its slot first.
        void setImmediate().then(() => service.overview()).then(({ state }) => {
          if (state !== "running") finished.resolve();
        }, finished.reject);
      });
      try {
        expect(await service.runNow()).toEqual({ started: true, runId });
        await finished.promise;
        expect((await readEvolutionState(dataRoot)).lastRun).toMatchObject({ runId, endedAt: expect.any(String), outcome: "completed" });
      } finally { unsubscribe(); }
    }

    try {
      await service.open();
      app.listSessions = async () => [listed("x1", "2026-12-02T02:00:00Z", X), listed("y1", "2026-12-02T03:00:00Z", Y)];
      await runToCompletion("run-1");
      // The base group always runs; Y is not in the roster, so only X is added.
      expect(app.calls.created.map(call => (call[4] as { runId: string }).runId)).toEqual(["run-1", `run-1@${X}`]);
      clock.now = at(3, 20);
      app.calls.created.length = 0;
      await runToCompletion("run-2");
      // X has nothing new since the first run: only the base group goes again.
      expect(app.calls.created.map(call => (call[4] as { runId: string }).runId)).toEqual(["run-2"]);
    } finally { await service.dispose(); }
  });
});
