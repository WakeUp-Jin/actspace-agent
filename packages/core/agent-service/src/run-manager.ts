import { randomUUID } from "node:crypto";
import { getLeasedService, serviceKey } from "@actspace/cordis-adapter";
import { snapshotSessionJson } from "@actspace/session-journal";
import { BACKGROUND_WAKE_KIND, isBackgroundWake, type RuntimeJsonValue, type RuntimeAgentMode, type SessionModelSelection } from "@actspace/shared/runtime-v2";
import { TaskError, type HarnessIdentity, type RunOutcome, type TaskRecord, type TaskReceipt } from "./contracts.js";
import { RunBudget } from "./execution-budget.js";
import type { TaskLedger } from "./task-ledger.js";
import { restartState } from "./restart.js";

export const RUN_FACTORY_SERVICE = "agent.run-factory";
export type ExecutionConfiguration = { readonly durationMs?: number; readonly deadline?: number; readonly mode: RuntimeAgentMode; readonly model?: string; readonly connectionId?: string; readonly permissionMode?: "default" | "auto-review" | "full-access"; readonly thinkingEnabled?: boolean; readonly speed?: import("@actspace/shared").ModelSpeed; readonly reasoningEffort?: import("@actspace/shared").ModelReasoningEffort; readonly selectedSkillIds?: readonly string[] };
export type RunExecutionResult = { readonly outcome: RunOutcome; readonly value: RuntimeJsonValue };
/** Structural port: factory implementations do not depend on the concrete default Loop. */
export interface RunInstance {
  /** Return cancelled for normal interruption; thrown errors remain failures even after abort. */
  execute(): Promise<RunExecutionResult>;
  /** Must await all owned work stopping before resolving. */
  dispose(): Promise<void>;
}
export interface RunFactory {
  create(input: {
    readonly session: TaskLedger["session"];
    readonly scope: import("@actspace/scope").AgentScope;
    readonly context: import("@actspace/cordis-adapter").CordisContext;
    readonly runId: string;
    readonly initial: TaskRecord;
    readonly configuration: ExecutionConfiguration;
    readonly signal: AbortSignal;
    readonly budget?: Pick<RunBudget, "waitForApproval" | "settleApproval">;
    readonly hasPendingSupplements: () => boolean;
    readonly claimSupplements: () => Promise<{ readonly tasks: readonly TaskRecord[]; readonly configuration: ExecutionConfiguration }>;
  }): Promise<RunInstance>;
}
/** 每个 Harness 都要提供的 Run 工厂；`RunManager` 在租约内按它取。 */
export const RUN_FACTORY = serviceKey<RunFactory>(RUN_FACTORY_SERVICE);
export interface RunLease extends HarnessIdentity {
  readonly executionDigest?: string;
  readonly scope: import("@actspace/scope").AgentScope;
  readonly context: import("@actspace/cordis-adapter").CordisContext;
  getService<T>(name: string): T | undefined;
  release(): Promise<void>;
}
export type RunManagerOptions = {
  /** Host admission gate, checked before reserving a Run. */
  readonly canStart?: () => boolean;
  readonly ledger: TaskLedger;
  readonly harnessId: string | (() => string);
  readonly operationForTask?: (task: TaskRecord) => ((signal: AbortSignal) => Promise<RuntimeJsonValue | void>) | undefined;
  readonly runIdForTask?: (task: TaskRecord) => string | undefined;
  readonly acquire: (harnessId: string, signal?: AbortSignal) => RunLease | Promise<RunLease>;
  readonly captureConfiguration?: (rewindModel?: SessionModelSelection) => Promise<ExecutionConfiguration>;
  readonly readConfiguration: (task?: TaskRecord) => ExecutionConfiguration | Promise<ExecutionConfiguration>;
  /** Undelivered background notifications in the Session Inbox. */
  readonly hasPendingNotifications?: () => boolean;
  readonly onFailure?: (error: unknown) => void;
};
type ActiveRun = { readonly runId: string; readonly taskId: string; readonly controller: AbortController; readonly done: Promise<void> };

/** One owner per Session; persistent acceptance is separate from the execution promise. */
export class SessionRunManager {
  readonly ledger: TaskLedger;
  #active: ActiveRun | undefined;
  readonly #failureListeners = new Set<(error: unknown) => void>();
  subscribeFailure(listener: (error: unknown) => void): () => void { this.#failureListeners.add(listener); return () => { this.#failureListeners.delete(listener); }; }
  get blocked(): boolean { return this.#failed || this.ledger.blocked; }
  #maintenance: Promise<unknown> | undefined;
  #closed = false;
  #closing: Promise<void> | undefined;
  #failure: unknown;
  #failed = false;
  #waking: Promise<void> | undefined;
  /** Two consecutive unsuccessful wake Runs require a user message or explicit resume. */
  #wakeFailures: number;
  #stopsPending = 0;
  /** Only an explicit new delivery may resume after the current Run settles. */
  #resumeWakePending: boolean | "failure" = false;
  constructor(private readonly options: RunManagerOptions) {
    this.ledger = options.ledger;
    this.#wakeFailures = restartState(this.ledger.session).wakeFailures;
  }
  get activeTaskId(): string | undefined { return this.#active?.taskId; }
  get failure(): unknown { return this.#failure; }
  /**
   * Nothing runs, nothing is queued and no failure is cached, so the owner may drop this manager and
   * release its Session handle; a later request opens a fresh one. Failed or blocked managers are kept:
   * they cache recovery and durability failures that protect accepted writes.
   */
  get releasable(): boolean {
    if (this.#closed || this.#failed || this.#active || this.#maintenance || this.#waking || this.#stopsPending || this.ledger.blocked) return false;
    const snapshot = this.ledger.snapshot();
    return snapshot.queue.length === 0 && !snapshot.runs.some(run => run.state === "running") && !snapshot.tasks.some(task => task.state === "claimed");
  }

  async submit(submissionId: string, content: RuntimeJsonValue, continuationOf: string | null = null, onAccepted?: (taskId: string) => void, rewindModel?: SessionModelSelection): Promise<TaskReceipt> {
    this.#assertOpen();
    const userMessage = !isBackgroundWake(content);
    if (userMessage) this.#wakeFailures = 0;
    // A new user message after a stop/failure runs at once; stale queued work keeps the pause.
    const configuration = this.options.captureConfiguration && !this.ledger.submission(submissionId)
      ? await this.options.captureConfiguration(rewindModel) : undefined;
    const receipt = await this.ledger.submit(submissionId, content, continuationOf, { configuration, onAccepted, rewindModel, resumeWhenIdle: userMessage && !this.#active && !this.#maintenance });
    this.kick();
    return receipt;
  }
  async resume(expectedRevision: number): Promise<void> {
    this.#assertOpen();
    if (this.#failed) throw this.#failure;
    await this.ledger.setPaused(false, expectedRevision);
    this.#wakeFailures = 0;
    void this.wake();
    this.kick();
  }
  async stopCurrent(taskId?: string): Promise<boolean> {
    const active = this.#active;
    if (active && (!taskId || taskId === active.taskId)) return this.stop(active.runId);
    if (!taskId) return false;
    const snapshot = this.ledger.snapshot();
    const task = snapshot.tasks.find(t => t.taskId === taskId);
    if (task?.state !== "pending")
      return task?.state === "cancelled" || (!!task?.runId && restartState(this.ledger.session).stopped.get(task.runId) === taskId);
    await this.ledger.cancel(taskId, snapshot.revision);
    return true;
  }
  async stop(runId: string): Promise<boolean> {
    const active = this.#active;
    if (!active || active.runId !== runId) return false;
    // Deliveries already present at the stop do not restart the Run. A later delivery re-arms it.
    this.#resumeWakePending = false;
    // Gate scheduling until the pause is durable, even if the Run finishes during its flush.
    this.#stopsPending++;
    try {
      try { await this.ledger.stop(active.taskId, active.runId); }
      catch (error) {
        active.controller.abort("host-stop");
        throw error;
      }
      active.controller.abort("host-stop");
      return true;
    } finally {
      this.#stopsPending--;
      void this.wake(); this.kick();
    }
  }
  async waitForSettlement(runId: string | null): Promise<void> {
    const active = this.#active;
    if (active && (runId === null || active.runId === runId)) await active.done;
    if (this.#failed) throw this.#failure;
  }
  async waitForIdle(): Promise<void> {
    while (this.#active || this.#maintenance || this.#waking) await (this.#active?.done ?? this.#maintenance ?? this.#waking);
  }
  /** Reserve the same scheduling slot for mode/workspace updates and manual compaction. */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    this.#assertOpen();
    if (this.#active || this.#maintenance) return Promise.reject(new TaskError("SESSION_BUSY", this.ledger.snapshot()));
    const work = Promise.resolve().then(operation);
    this.#maintenance = work;
    return work.finally(() => { this.#maintenance = undefined; void this.wake(); this.kick(); });
  }
  dispose(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    this.#active?.controller.abort("host-shutdown");
    return this.#closing = this.waitForIdle().then(() => {
      for (const listener of this.#failureListeners) { try { listener(new Error("Agent service is closed")); } catch { /* observer */ } }
      if (this.#failed) throw this.#failure;
    });
  }

  /**
   * Deliver background notifications to an idle Session. Only an explicit delivery can resume a
   * paused, empty queue; automatic settlement checks never re-arm a failed or stopped Run.
   */
  wake(options: { readonly resumePaused?: boolean; readonly resumeAfterFailure?: boolean } = {}): Promise<void> | undefined {
    if (this.#wakeFailures >= 2 || this.#closed || this.#failed || this.ledger.blocked) return;
    if (options.resumePaused) this.#resumeWakePending = true;
    else if (options.resumeAfterFailure) this.#resumeWakePending ||= "failure";
    if (this.#waking || this.#maintenance || this.#active || this.#stopsPending || this.options.canStart?.() === false) return this.#waking;
    const snapshot = this.ledger.snapshot();
    if (snapshot.queue.length || snapshot.runs.some(run => run.state === "running")) return;
    if (!this.options.hasPendingNotifications?.()) { this.#resumeWakePending = false; return; }
    const resumeWhenIdle = this.#resumeWakePending;
    this.#resumeWakePending = false;
    if (snapshot.paused && (!resumeWhenIdle ||
        (resumeWhenIdle === "failure" && restartState(this.ledger.session).paused !== "failure"))) return;
    return this.#waking = this.#submitWake(resumeWhenIdle)
      .catch(error => {
        if (error instanceof TaskError && error.code === "QUEUE_PAUSED") return;
        this.#wakeFailures++;
        try { this.options.onFailure?.(error); } catch { /* observer */ }
      })
      .finally(() => { this.#waking = undefined; void this.wake(); });
  }

  async #submitWake(resumeWhenIdle: boolean | "failure"): Promise<void> {
    const configuration = this.options.captureConfiguration ? await this.options.captureConfiguration() : undefined;
    // A user submission or stop while resolving the binding wins this slot.
    if (this.#active || this.#stopsPending || this.#closed || this.ledger.snapshot().queue.length || this.options.canStart?.() === false) return;
    await this.ledger.submit(`background-wake:${randomUUID()}`, { kind: BACKGROUND_WAKE_KIND }, null, { resumeWhenIdle, configuration });
    this.kick();
  }

  /** Called after queue edits or initial acceptance; never blocks an acceptance receipt. */
  kick(): void {
    if (this.#closed || this.#maintenance || this.#active || this.#stopsPending || this.#failed || this.ledger.blocked || this.options.canStart?.() === false) return;
    const snapshot = this.ledger.snapshot();
    if (snapshot.paused || snapshot.runs.some(run => run.state === "running")) return;
    const task = snapshot.queue.map(id => snapshot.tasks.find(item => item.taskId === id)!).find(item => item.targetRunId === null);
    if (!task) return;
    const runId = this.options.runIdForTask?.(task) ?? randomUUID();
    const controller = new AbortController();
    // Reserve ownership synchronously before the factory/configuration can yield.
    const operation = this.options.operationForTask?.(task);
    const done = Promise.resolve().then(() => operation ? this.#executeOperation(task, operation, controller.signal) : this.#execute(task, runId, controller)).catch(error => {
      this.#failure = error; this.#failed = true;
      for (const listener of this.#failureListeners) { try { listener(error); } catch { /* observer */ } }
      try { this.options.onFailure?.(error); } catch { /* observation cannot restart work */ }
    }).finally(() => {
      this.#active = undefined;
      const outcome = this.ledger.snapshot().runs.find(run => run.runId === runId)?.state;
      if (outcome === "completed") this.#wakeFailures = 0;
      else if (isBackgroundWake(task.content) && controller.signal.reason !== "host-stop" && controller.signal.reason !== "host-shutdown") this.#wakeFailures++;
      void this.wake(); this.kick();
    });
    this.#active = { runId, taskId: task.taskId, controller, done };
  }

  async #executeOperation(task: TaskRecord, operation: (signal: AbortSignal) => Promise<RuntimeJsonValue | void>, signal: AbortSignal): Promise<void> {
    let started = false;
    try {
      signal.throwIfAborted();
      await this.ledger.startOperation(task.taskId); started = true;
      const result = await operation(signal);
      await this.ledger.finishOperation(task.taskId, signal.aborted ? "cancelled" : "completed", result ?? null);
    } catch (error) {
      if (started && !this.ledger.blocked) await this.ledger.finishOperation(task.taskId, signal.aborted ? "cancelled" : "failed", { error: error instanceof Error ? error.message : String(error) });
      else if (error instanceof TaskError && ["QUEUE_PAUSED", "QUEUE_ORDER", "TASK_NOT_PENDING", "SESSION_BUSY"].includes(error.code)) return;
      if (!started || this.ledger.blocked) throw error;
      try { this.options.onFailure?.(error); } catch { /* observation only */ }
    }
  }
  async #execute(task: TaskRecord, runId: string, controller: AbortController): Promise<void> {
    const signal = controller.signal;
    let budget: RunBudget | undefined;
    let lease: RunLease | undefined;
    let instance: RunInstance | undefined;
    let started = false;
    let result: RunExecutionResult = { outcome: "failed", value: null };
    const errors: unknown[] = [];
    let fatal = false;
    let lostClaim = false;
    let executing = false;
    let acquiring = false;
    try {
      const beforeAcquire = await this.options.readConfiguration(task);
      signal.throwIfAborted();
      if (beforeAcquire.deadline !== undefined && beforeAcquire.deadline <= Date.now()) {
        await this.ledger.startOperation(task.taskId);
        await this.ledger.finishOperation(task.taskId, "cancelled");
        return;
      }
      acquiring = true;
      lease = await this.options.acquire(typeof this.options.harnessId === "function" ? this.options.harnessId() : this.options.harnessId, signal);
      acquiring = false;
      signal.throwIfAborted();
      const configuration = snapshotSessionJson(await this.options.readConfiguration(task));
      signal.throwIfAborted();
      if (configuration.deadline !== undefined && configuration.deadline <= Date.now()) {
        await this.ledger.startOperation(task.taskId);
        await this.ledger.finishOperation(task.taskId, "cancelled");
        return;
      }
      const factory = getLeasedService(lease, RUN_FACTORY);
      if (!factory) throw new Error(`Harness ${lease.harnessId} does not provide ${RUN_FACTORY_SERVICE}`);
      const initial = await this.ledger.start(task.taskId, runId, { harnessId: lease.harnessId, generationId: lease.generationId, revision: lease.revision, ...(lease.commit ? { commit: lease.commit } : {}) }, { ...configuration, ...(lease.executionDigest ? { harnessExecutionDigest: lease.executionDigest } : {}) } as RuntimeJsonValue);
      started = true;
      signal.throwIfAborted();
      if (configuration.durationMs !== undefined || configuration.deadline !== undefined) budget = new RunBudget(configuration.durationMs ?? Number.MAX_SAFE_INTEGER, configuration.deadline ?? null, () => controller.abort("execution-budget"));
      instance = await factory.create({ session: this.ledger.session, scope: lease.scope, context: lease.context, runId, initial, configuration, signal, budget,
        hasPendingSupplements: () => this.ledger.snapshot().tasks.some(task => task.state === "pending" && task.targetRunId === runId),
        claimSupplements: async () => {
          signal.throwIfAborted();
          const current = snapshotSessionJson(await this.options.readConfiguration());
          const tasks = await this.ledger.claimSupplement(runId);
          return { tasks, configuration: { ...current, mode: configuration.mode } };
        },
      });
      signal.throwIfAborted();
      budget?.start();
      signal.throwIfAborted();
      executing = true;
      result = await instance.execute();
      // Preserve Host exit as an interruption in the durable Run outcome.
      if (signal.aborted && result.outcome !== "failed") result = { ...result, outcome: signal.reason === "host-shutdown" ? "interrupted" : "cancelled" };
    } catch (error) {
      // Once execution begins, normal cancellation is a returned outcome.
      // An exception still signals failure, even if cancellation happened concurrently.
      if (signal.aborted && !executing) result = { outcome: signal.reason === "host-shutdown" ? "interrupted" : "cancelled", value: null };
      else if (acquiring && ["RECOVERY_BLOCKED", "DURABILITY_BLOCKED", "STORE_LOCKED"].includes((error as { code?: string })?.code ?? "")) {
        // No task was claimed: retain content and permit explicit resume after Host repair.
        await this.ledger.pause(); lostClaim = true;
        for (const listener of this.#failureListeners) { try { listener(error); } catch { /* observer */ } }
        try { this.options.onFailure?.(error); } catch { /* observer */ }
      }
      // A concurrent queue edit or pause won before the initial claim: leave it queued.
      else if (!started && error instanceof TaskError && ["QUEUE_PAUSED", "QUEUE_ORDER", "TASK_NOT_PENDING"].includes(error.code)) lostClaim = true;
      else { errors.push(error); result = { outcome: "failed", value: null }; }
    } finally {
      budget?.dispose();
      // dispose is a stop-and-join barrier; never release a lease while work uses it.
      try { await instance?.dispose(); } catch (error) { fatal = true; errors.push(error); result = { outcome: "failed", value: null }; }
      if (started) {
        try { await this.ledger.finish(runId, result.outcome, result.value); } catch (error) { fatal = true; errors.push(error); }
      } else if (signal.aborted && signal.reason !== "host-shutdown" && signal.reason !== "host-stop" && !this.ledger.blocked) {
        try { await this.ledger.pause(); } catch (error) { fatal = true; errors.push(error); }
      }
      try { await lease?.release(); } catch (error) { fatal = true; errors.push(error); }
    }
    if (errors.length) {
      const failure = new AggregateError(errors, `Run ${runId} failed`);
      if (fatal || !started) throw failure;
      this.#failure = failure;
      try { this.options.onFailure?.(failure); } catch { /* observation only */ }
    }
    if (lostClaim) return;
  }
  #assertOpen(): void { if (this.#closed) throw new Error("Agent service is closed"); if (this.#failed) throw this.#failure; }
}
