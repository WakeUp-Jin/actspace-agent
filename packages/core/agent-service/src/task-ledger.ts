import { coreEvent, isBackgroundWake, taskOperation } from "@actspace/shared/runtime-v2";
import { randomUUID } from "node:crypto";
import { isSessionError, snapshotSessionJson, type SessionEventCandidateV1 } from "@actspace/session-journal";
import type { SessionHandle } from "@actspace/session-persistence";
import type { RuntimeJsonValue, SessionModelSelection } from "@actspace/shared/runtime-v2";
import { TaskError, type TaskSnapshot, type TaskRecord, type TaskReceipt, type HarnessIdentity, type RunOutcome } from "./contracts.js";
import { TASK_EVENT, RUN_EVENT, QUEUE_EVENT, QUEUE_RETURN_EVENT, eventCandidate } from "./task-events.js";
import { canRestart, fields, restartNotice, restartState } from "./restart.js";
import { projectTasks } from "./task-projection.js";

/** One ledger per owned Session writer. All scheduling mutations share its serial lane. */
export class TaskLedger {
  readonly #listeners = new Set<(snapshot: TaskSnapshot) => void>();
  subscribe(listener: (snapshot: TaskSnapshot) => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  #tail: Promise<unknown> = Promise.resolve();
  #failure: unknown;
  #blocked = false;
  #snapshot: TaskSnapshot;
  readonly #bySubmission = new Map<string, number>();
  readonly #byTask = new Map<string, number>();
  private constructor(readonly session: SessionHandle) {
    this.#snapshot = projectTasks(session.header.sessionId, session.journal.readEvents(), undefined, session.header.historyGeneration);
    this.#index();
  }
  #index() {
    // Task order is acceptance order, independent of queue moves.
    for (let i = this.#byTask.size; i < this.#snapshot.tasks.length; i++) {
      const task = this.#snapshot.tasks[i];
      this.#byTask.set(task.taskId, i);
      this.#bySubmission.set(task.submissionId, i);
    }
  }
  submission(id: string): TaskRecord | undefined {
    const index = this.#bySubmission.get(id);
    return index === undefined ? undefined : this.#snapshot.tasks[index];
  }

  /** Only call once when taking ownership, never when refreshing a client view. */
  static async open(session: SessionHandle): Promise<TaskLedger> {
    const ledger = new TaskLedger(session);
    // Finish prior acceptance before acknowledging even a duplicate request.
    await session.flush();
    const prior = restartState(session);
    // A crash can leave a terminal event without some or all of its discards.
    if (prior.withdraw.size) await ledger.#commit(ledger.#withdraw());
    const run = ledger.#snapshot.runs.find(item => item.state === "running");
    if (run) {
      const initial = ledger.#task(run.taskId);
      // A restart start already consumes one attempt even if its claim was torn.
      if (initial.state === "pending" && initial.submissionId.startsWith("restart:")) {
        await ledger.#commit(ledger.#claimEvents(initial, run.runId));
      }
      const missing = new Map(ledger.#snapshot.tasks.filter(task =>
        task.runId === run.runId && task.state === "claimed" && !isBackgroundWake(task.content)
      ).map(task => [task.taskId, task]));
      if (missing.size) {
        // Tasks retain acceptance order. Only this Run's input range can satisfy a claim.
        const first = missing.values().next().value!;
        for (const event of session.journal.iterateEvents(first.acceptedSeq + 1)) {
          if (event.type === "user/message" && fields(event.data).agentRunId === run.runId)
            missing.delete(String(fields(event.data).messageId));
          if (!missing.size) break;
        }
        // Complete only a missing second half. Never append a second claim.
        if (missing.size) await ledger.#commit([...missing.values()].flatMap(task => ledger.#claimEvents(task, run.runId).slice(1)));
      }
    }
    // The Loop can durably finish immediately before the scheduler records finish.
    if (run && prior.ended && !["aborted", "interrupted"].includes(prior.ended)) {
      await ledger.finish(run.runId, prior.ended === "completed" ? "completed" : "failed", { reason: prior.ended });
    }
    if (ledger.#snapshot.runs.some(item => item.state === "running") || ledger.#snapshot.tasks.some(task => task.state === "claimed") ||
        (ledger.#snapshot.queue.length && !prior.recovering)) {
      await ledger.#commit([
        ...ledger.#snapshot.runs.filter(run => run.state === "running").flatMap(run => ledger.#returnEvents(run.runId)),
        eventCandidate(QUEUE_EVENT, { sessionId: session.header.sessionId, op: "recover" }),
        ...(run && !canRestart(prior.attempt, "interrupted") ? ledger.#withdraw(run.taskId) : []),
      ]);
    }
    return ledger;
  }
  stop(taskId: string, runId: string): Promise<void> {
    return this.#serialize(() => this.#commit([eventCandidate(TASK_EVENT, { op: "stop", sessionId: this.session.header.sessionId, taskId, runId }),
      ...this.#withdraw(taskId)]));
  }

  #withdraw(taskId?: string): SessionEventCandidateV1[] {
    const state = restartState(this.session);
    const ids = taskId ? [...state.notices.keys()].filter(id => state.notices.get(id) === taskId) : [...state.withdraw];
    return ids.map(messageId => coreEvent("agent/inbox/spliced",
      { operation: "discard", messageId, target: "next-step", reason: "restart-ended" }));
  }

  /** Startup only. A crash after either flush re-enters here with the same durable identity. */
  restart(): Promise<void> {
    return this.#serialize(async () => {
      const sessionId = this.session.header.sessionId;
      let state = restartState(this.session);
      if (state.interrupted) {
        const runId = state.interrupted;
        const run = this.#snapshot.runs.find(item => item.runId === runId);
        if (run?.state !== "interrupted" || state.stopped.has(runId) || !canRestart(state.attempt, run.state)) return;
        const original = this.#task(run.taskId);
        // A partial start without its claim left the original in the queue. No input ran.
        if (original.state !== "pending") {
          await this.#commit([eventCandidate(TASK_EVENT, { op: "restart", sessionId, taskId: randomUUID(), runId,
            continuationOf: run.taskId, submissionId: `restart:${runId}`, messageId: `notice:${runId}`,
            attempt: state.attempt + 1 })]);
          state = restartState(this.session);
        }
      }
      for (const messageId of [...state.unsent.keys()]) {
        await this.#commit([coreEvent("agent/inbox/spliced", { operation: "enqueue", messageId,
          target: "next-step", source: "task_notification", content: restartNotice(state) })]);
      }
      if (state.recovering && !state.paused && this.#snapshot.paused)
        await this.#commit([eventCandidate(QUEUE_EVENT, { op: "resume", sessionId })]);
    });
  }

  snapshot(): TaskSnapshot { return this.#snapshot; }
  get blocked(): boolean { return this.#blocked; }

  /**
   * `resumeWhenIdle`: a stop/failure leaves the queue paused, so a fresh message would sit behind a
   * pause nobody asked it to honour. When nothing is running and nothing else waits, accept and resume
   * in one commit. Older queued messages keep the whole queue paused until the user resumes it.
   */
  submit(submissionId: string, content: RuntimeJsonValue, continuationOf: string | null = null, options: { readonly rewindModel?: SessionModelSelection; readonly resumeWhenIdle?: boolean | "failure"; readonly configuration?: RuntimeJsonValue; readonly onAccepted?: (taskId: string) => void } = {}): Promise<TaskReceipt> {
    // Capture before waiting: caller mutation must not change a queued submission.
    const captured = snapshotSessionJson(content);
    return this.#serialize(async () => {
      if (submissionId.startsWith("restart:")) this.#error("SUBMISSION_CONFLICT");
      const previous = this.submission(submissionId);
      if (previous) {
        if (canonical(previous.content) !== canonical(captured) || previous.continuationOf !== continuationOf) this.#error("SUBMISSION_CONFLICT");
        return this.#receipt(previous.taskId);
      }
      if (continuationOf !== null && !["failed", "cancelled", "interrupted"].includes(this.#task(continuationOf).state)) this.#error("TASK_NOT_PENDING");
      const taskId = randomUUID();
      const snapshot = this.#snapshot;
      // A manual pause may land while the scheduler is resolving the model.
      if (options.resumeWhenIdle === "failure" && snapshot.paused && restartState(this.session).paused !== "failure")
        this.#error("QUEUE_PAUSED");
      const resume = options.resumeWhenIdle && snapshot.paused && snapshot.queue.length === 0
        && !snapshot.runs.some(run => run.state === "running") && !snapshot.tasks.some(task => task.state === "claimed");
      await this.#commit([
        eventCandidate(TASK_EVENT, { op: "accept", sessionId: this.session.header.sessionId, taskId, submissionId, content: captured, continuationOf, ...(options.configuration ? { configuration: options.configuration } : {}) }),
        ...(options.rewindModel ? [coreEvent("session/model-set", { selection: options.rewindModel })] : []),
        ...(resume ? [eventCandidate(QUEUE_EVENT, { op: "resume", sessionId: this.session.header.sessionId })] : []),
      ]);
      // Only a new, durably admitted task can inherit the submitter's ephemeral authority.
      // Replays, duplicate submission IDs, client-chosen Run IDs and recovery never receive it.
      options.onAccepted?.(taskId);
      return this.#receipt(taskId);
    });
  }

  designate(taskId: string, runId: string | null, expectedRevision: number): Promise<TaskSnapshot> {
    return this.#serialize(async () => {
      this.#revision(expectedRevision); const task = this.#pending(taskId);
      if (runId !== null) {
        this.#active(runId);
        if (taskOperation(task.content) || task.submissionId.startsWith("restart:")) this.#error("QUEUE_ORDER");
      }
      await this.#commit(runId === null && task.targetRunId !== null
        ? this.#returnEvents(task.targetRunId, taskId)
        : [eventCandidate(TASK_EVENT, { op: "designate", sessionId: this.session.header.sessionId, taskId, runId })]);
      return this.#snapshot;
    });
  }
  cancel(taskId: string, expectedRevision: number): Promise<TaskSnapshot> {
    return this.#serialize(async () => {
      this.#revision(expectedRevision); this.#pending(taskId);
      await this.#commit([eventCandidate(TASK_EVENT, { op: "cancel", sessionId: this.session.header.sessionId, taskId }),
        ...this.#withdraw(taskId)]);
      return this.#snapshot;
    });
  }
  move(taskId: string, beforeTaskId: string, expectedRevision: number): Promise<TaskSnapshot> {
    return this.#serialize(async () => {
      this.#revision(expectedRevision);
      if (taskId === beforeTaskId || this.#pending(taskId).targetRunId !== null || this.#pending(beforeTaskId).targetRunId !== null) this.#error("QUEUE_ORDER");
      await this.#commit([eventCandidate(QUEUE_EVENT, { op: "move", sessionId: this.session.header.sessionId, taskId, beforeTaskId })]);
      return this.#snapshot;
    });
  }
  setPaused(paused: boolean, expectedRevision: number): Promise<TaskSnapshot> {
    return this.#serialize(async () => {
      this.#revision(expectedRevision);
      await this.#commit([eventCandidate(QUEUE_EVENT, { op: paused ? "pause" : "resume", sessionId: this.session.header.sessionId })]);
      return this.#snapshot;
    });
  }

  /** Runtime-owned stop/close path, ordered with mutations without a stale client revision. */
  pause(): Promise<void> {
    return this.#serialize(() => this.#commit([eventCandidate(QUEUE_EVENT, { op: "pause", sessionId: this.session.header.sessionId })]));
  }

  /** Flush the entire start batch before calling the factory. Open repairs torn prefixes. */
  start(taskId: string, runId: string, harness: HarnessIdentity, configuration: RuntimeJsonValue): Promise<TaskRecord> {
    const captured = snapshotSessionJson({ harness, configuration });
    return this.#serialize(async () => {
      if (this.#snapshot.paused) this.#error("QUEUE_PAUSED");
      if (this.#snapshot.runs.some(run => run.state === "running" || run.runId === runId)) this.#error("SESSION_BUSY");
      const task = this.#pending(taskId);
      if (task.targetRunId !== null || this.#snapshot.queue.find(id => this.#task(id).targetRunId === null) !== taskId) this.#error("QUEUE_ORDER");
      await this.#commit([
        eventCandidate(RUN_EVENT, { op: "start", sessionId: this.session.header.sessionId, taskId, runId, ...captured }),
        ...this.#claimEvents(task, runId),
      ]);
      return this.#task(taskId);
    });
  }
  /** The Loop calls this at a safe boundary; unclaimed steering is still queue content. */
  claimSupplement(runId: string): Promise<readonly TaskRecord[]> {
    return this.#serialize(async () => {
      this.#active(runId);
      const tasks = this.#snapshot.queue.map(id => this.#task(id)).filter(task => task.targetRunId === runId);
      if (tasks.length) await this.#commit(tasks.flatMap(task => this.#claimEvents(task, runId)));
      return Object.freeze(tasks.map(task => this.#task(task.taskId)));
    });
  }
  startOperation(taskId: string): Promise<void> {
    return this.#serialize(async () => {
      if (this.#snapshot.paused) this.#error("QUEUE_PAUSED");
      this.#pending(taskId);
      if (this.#snapshot.queue[0] !== taskId || this.#snapshot.tasks.some(task => task.state === "claimed")) this.#error("SESSION_BUSY");
      await this.#commit([eventCandidate(TASK_EVENT, { op: "operation-start", sessionId: this.session.header.sessionId, taskId })]);
    });
  }
  finishOperation(taskId: string, outcome: RunOutcome, result: RuntimeJsonValue = null): Promise<void> {
    return this.#serialize(() => this.#commit([
      eventCandidate(TASK_EVENT, { op: "operation-finish", sessionId: this.session.header.sessionId, taskId, outcome, result }),
      ...this.#withdraw(taskId),
    ]));
  }
  finish(runId: string, outcome: RunOutcome, result: RuntimeJsonValue = null): Promise<TaskSnapshot> {
    return this.#serialize(async () => {
      this.#active(runId);
      const state = restartState(this.session);
      await this.#commit([
        ...this.#returnEvents(runId),
        eventCandidate(RUN_EVENT, { op: "finish", sessionId: this.session.header.sessionId, runId, outcome, result }),
        ...(state.activeTask && !canRestart(state.attempt, outcome) ? this.#withdraw(state.activeTask) : []),
      ]);
      return this.#snapshot;
    });
  }

  #returnEvents(runId: string, onlyTaskId?: string): readonly SessionEventCandidateV1[] {
    const taskIds = this.#snapshot.queue.filter(id => this.#task(id).targetRunId === runId && (onlyTaskId === undefined || id === onlyTaskId));
    return taskIds.length ? [eventCandidate(QUEUE_RETURN_EVENT, {
      op: "return-steering", sessionId: this.session.header.sessionId, runId, taskIds, placement: "front",
    })] : [];
  }
  #claimEvents(task: TaskRecord, runId: string): readonly SessionEventCandidateV1[] {
    const claim = eventCandidate(TASK_EVENT, { op: "claim", sessionId: this.session.header.sessionId, taskId: task.taskId, runId });
    // A wake task has no user input; the Run opens with the claimed Inbox notifications.
    if (isBackgroundWake(task.content)) return [claim];
    // 模型看到的内容只存在 data.content，节点由 surfaceNode 推出（agent-spec-surface-derived.md §4.2）。
    return [claim, coreEvent("user/message", { messageId: task.taskId, agentRunId: runId,
      ...(task.selectedSkillIds ? { selectedSkillIds: task.selectedSkillIds } : {}),
      content: task.content && typeof task.content === "object" && !Array.isArray(task.content) && "kind" in task.content && task.content.kind === "composer-task" ? task.content.prepared : task.content }, {
      surface: { kind: "append" },
      provenance: { sourceEventSeqs: [task.acceptedSeq], contributorIds: [TASK_OWNER_ID], runtimeSelectionSeq: null },
    })];
  }
  async #commit(events: readonly SessionEventCandidateV1[]): Promise<void> {
    const previousSeq = this.session.lastSeq;
    let appended = false;
    try {
      const accepted = await this.session.appendMany(events);
      appended = true;
      const next = projectTasks(this.session.header.sessionId, this.session.journal.eventsAfter(this.#snapshot.revision), this.#snapshot);
      await this.session.flush(accepted.at(-1)!.seq);
      this.#snapshot = next;
      this.#index();
      for (const listener of this.#listeners) { try { listener(next); } catch { /* observation cannot invalidate a durable commit */ } }
    } catch (cause) {
      // Journal validation rolls the whole batch back. Rejected input is not a
      // durability failure; retain the conservative block for every other error.
      if (!appended && this.session.lastSeq === previousSeq && isSessionError(cause) && cause.code === "INVALID_EVENT") throw cause;
      // The in-memory Journal may already contain accepted but undurable events.
      // Do not retry against it or report them through snapshots as committed.
      this.#failure = cause; this.#blocked = true;
      throw new TaskError("DURABILITY_BLOCKED", this.#snapshot, { cause });
    }
  }
  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(() => {
      if (this.#blocked) throw new TaskError("DURABILITY_BLOCKED", this.#snapshot, { cause: this.#failure });
      return operation();
    });
    this.#tail = result.catch(() => undefined);
    return result;
  }
  #receipt(taskId: string): TaskReceipt { return Object.freeze({ task: this.#task(taskId), revision: this.#snapshot.revision, durableSeq: this.session.durableSeq }); }
  #revision(expected: number): void { if (expected !== this.#snapshot.revision) this.#error("REVISION_CONFLICT"); }
  #task(id: string): TaskRecord { const index = this.#byTask.get(id); if (index === undefined) this.#error("TASK_NOT_FOUND"); return this.#snapshot.tasks[index]; }
  #pending(id: string): TaskRecord { const task = this.#task(id); if (task.state !== "pending") this.#error("TASK_NOT_PENDING"); return task; }
  #active(id: string): void { if (!this.#snapshot.runs.some(run => run.runId === id && run.state === "running")) this.#error("RUN_NOT_ACTIVE"); }
  #error(code: ConstructorParameters<typeof TaskError>[0]): never { throw new TaskError(code, this.#snapshot); }
}
const TASK_OWNER_ID = "actspace.agent-service";
function canonical(value: RuntimeJsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Readonly<Record<string, RuntimeJsonValue>>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}
