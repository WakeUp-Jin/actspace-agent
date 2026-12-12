import { BUILTIN_ENGINE_AGENT_IDS } from "@actspace/shared";
import { taskOperation } from "@actspace/shared/runtime-v2";
import { randomUUID } from "node:crypto";
import { AgentService, type AgentServicePorts, type ExecutionConfiguration, type TaskSnapshot } from "@actspace/agent-service";
import type { HarnessLease } from "@actspace/boot";
import { getLeasedService, type ServiceKey } from "@actspace/cordis-adapter";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { MainAgentInbox } from "@actspace/agent";
import { interruptedRemoteTurnOf } from "@actspace/remote-runner";
import type { SessionHandle } from "@actspace/session-persistence";
import type { RuntimeRunTurnRequest, RuntimeRunTurnResponse } from "@actspace/shared/runtime-v2";
import type { RuntimeSessionController } from "../session/session-controller.js";

/** The base Harness: used by Sessions with no owner Agent. */
const BASE_HARNESS_ID = "main";

/** Binds Host configuration and Harness capabilities to the shared task scheduler. */
export class ManagedRuns {
  readonly service: AgentService;
  readonly #requestedRunIds = new Map<string, string>();
  readonly #settings = new Map<string, Omit<ExecutionConfiguration, "mode">>();
  readonly #states = new Map<string, TaskSnapshot>();
  #closed = false;
  constructor(private readonly sessions: RuntimeSessionController, private readonly harnesses: { acquire(id: string, signal?: AbortSignal): Promise<HarnessLease> | HarnessLease; acquireVersion?(harnessId: string, generationId: string): Promise<HarnessLease> }, onSnapshot?: (snapshot: TaskSnapshot) => void, background?: { reconcile(session: SessionHandle): Promise<void> }, admission?: AgentServicePorts["admission"]) {
    this.service = new AgentService({
      // The Session's owner may refuse user writes (a Space's work records once archived); absent admits everything.
      ...(admission ? { admission } : {}),
      openSession: async id => {
        const session = sessions.getOpen(id) ?? await sessions.resume(id);
        await background?.reconcile(session);
        return session;
      },
      // A subagent's Session belongs to the subagent manager, running or not.
      providerOwnedEvents: async id => {
        const open = sessions.getOpen(id);
        if (open) return open.header.lineage?.origin === "delegation" ? open.journal.readEvents() : undefined;
        let lineage: unknown;
        try { lineage = (await sessions.inspect(id)).lineage; } catch { return undefined; }
        return isRecord(lineage) && lineage.origin === "delegation" ? await sessions.inspectEvents(id) : undefined;
      },
      // 服务器 Agent 上一轮被重启打断：叫醒它，远程运行器接着观察服务器上那一轮。
      hasPendingNotifications: session => new MainAgentInbox(session).hasPendingNotifications() || interruptedRemoteTurnOf(session) !== undefined,
      runIdForTask: (sessionId, task) => { const key = `${sessionId}/${task.submissionId}`; const id = this.#requestedRunIds.get(key); this.#requestedRunIds.delete(key); return id; },
      operationForTask: (session, task) => {
        if (taskOperation(task.content) !== "compact") return undefined;
        // 外部引擎的上下文由引擎自己管，ActSpace 的压缩动不了它（规范第 14 节）。
        if ((Object.values(BUILTIN_ENGINE_AGENT_IDS) as string[]).includes(this.#harnessIdOf(session))) return async () => { throw new Error("Claude Code 和 Codex 的会话不能手动压缩：它们的上下文由引擎自己管。"); };
        return async signal => {
          const lease = await harnesses.acquire(this.#harnessIdOf(session), signal);
          try {
            signal.throwIfAborted();
            const compaction = getLeasedService(lease, CONTEXT_ENGINE_SERVICE)?.compaction;
            if (!compaction) throw new Error("Harness does not provide compaction");
            return { compacted: await compaction.compact(session, { signal }) };
          } finally { await lease.release(); }
        };
      },
      // The Session's owner Agent decides the Harness (an Agent's harness id is its agentId); no owner means the base. A Harness that cannot load fails the Run with an error naming that Harness.
      harnessId: session => this.#harnessIdOf(session), acquire: (id, signal) => harnesses.acquire(id, signal),
      readConfiguration: session => ({ ...this.#settings.get(session.header.sessionId), mode: sessions.snapshot(session).agentMode ?? "agent" }),
      onSnapshot: (id, snapshot) => {
        this.#states.set(id, snapshot);
        // A requested id lives until its task leaves the queue: started (consumed above) or cancelled.
        if (this.#requestedRunIds.size) for (const task of snapshot.tasks) if (task.state !== "pending") this.#requestedRunIds.delete(`${id}/${task.submissionId}`);
        onSnapshot?.(snapshot);
      },
    });
  }
  /** 在一个 Harness 租约内读一个服务；传服务定义，回调拿到的类型取自定义。 */
  async inspectCapability<T, R>(key: ServiceKey<T>, inspect: (service: T | undefined, harness: { readonly harnessId: string; readonly generationId: string }) => R, sessionId?: string, options: { readonly requireSession?: boolean } = {}): Promise<R> {
    // Text work must not impersonate a missing Session with base policy; ordinary capability reads keep their fallback.
    const requiredHarnessId = options.requireSession && sessionId !== undefined ? await this.#harnessIdOfSession(sessionId, true) : undefined;
    const active = sessionId ? this.#states.get(sessionId)?.runs.find(run => run.state === "running") : undefined;
    // No Run to follow: the Harness of the Session's owner (an open Session is read from memory; a closed one from its projection).
    const selected = async () => this.harnesses.acquire(requiredHarnessId ?? (sessionId ? await this.#harnessIdOfSession(sessionId) : BASE_HARNESS_ID));
    const lease = await (active && this.harnesses.acquireVersion ? this.harnesses.acquireVersion(active.harness.harnessId, active.harness.generationId).catch(error => {
      // A Run may settle while this read waits behind the Control gate.
      if (this.#states.get(sessionId!)?.runs.some(run => run.runId === active.runId && run.state === "running")) throw error;
      return selected();
    }) : selected());
    try { return inspect(getLeasedService(lease, key), lease); } finally { await lease.release(); }
  }

  /** The Harness a Session runs on: its owner Agent's, or the base when it has none. Read from the projection, no journal scan. */
  #harnessIdOf(session: SessionHandle): string { return this.sessions.snapshot(session).ownerAgentId ?? BASE_HARNESS_ID; }
  async #harnessIdOfSession(sessionId: string, requireSession = false): Promise<string> {
    const open = this.sessions.getOpen(sessionId);
    if (open) return this.#harnessIdOf(open);
    try { return (await this.sessions.inspect(sessionId)).ownerAgentId ?? BASE_HARNESS_ID; } catch (error) { if (requireSession) throw error; return BASE_HARNESS_ID; }
  }

  configuration(sessionId: string): Omit<ExecutionConfiguration, "mode"> { return structuredClone(this.#settings.get(sessionId) ?? {}); }
  configure(sessionId: string, configuration: Omit<ExecutionConfiguration, "mode">): void {
    if (this.#closed) throw new Error("Agent service is closed");
    const clean = Object.fromEntries(Object.entries(configuration).filter(([, value]) => value !== undefined)) as Omit<ExecutionConfiguration, "mode">;
    if (clean.durationMs !== undefined && (!Number.isFinite(clean.durationMs) || clean.durationMs < 0)) throw new Error("Invalid execution duration");
    if (clean.deadline !== undefined && !Number.isFinite(clean.deadline)) throw new Error("Invalid execution deadline");
    this.#settings.set(sessionId, structuredClone(clean));
  }
  /**
   * Start the task of `submissionId` as Run `runId` (a client shows the prompt under that id before the Run exists).
   * Register before submitting; the returned function withdraws an id whose submission failed.
   */
  requestRunId(sessionId: string, submissionId: string, runId: string): () => void {
    const key = `${sessionId}/${submissionId}`;
    this.#requestedRunIds.set(key, runId);
    return () => { if (this.#requestedRunIds.get(key) === runId) this.#requestedRunIds.delete(key); };
  }
  async initialize(sessionId: string): Promise<void> {
    this.#states.set(sessionId, await this.service.snapshot(sessionId));
  }
  async run(sessionId: string, input: Omit<RuntimeRunTurnRequest, "sessionId">, signal?: AbortSignal): Promise<RuntimeRunTurnResponse> {
    const session = this.sessions.getOpen(sessionId) ?? await this.sessions.resume(sessionId);
    await this.initialize(sessionId);
    this.configure(sessionId, { ...(input.model === undefined ? {} : { model: input.model }), ...(input.thinkingEnabled === undefined ? {} : { thinkingEnabled: input.thinkingEnabled }), ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }), ...(input.selectedSkillIds === undefined ? {} : { selectedSkillIds: input.selectedSkillIds }) });
    signal?.throwIfAborted();
    const submissionId = input.messageId ?? randomUUID();
    if (input.agentRunId) this.#requestedRunIds.set(`${sessionId}/${submissionId}`, input.agentRunId);
    const receipt = await this.service.submit(sessionId, submissionId, input.content).finally(() => this.#requestedRunIds.delete(`${sessionId}/${submissionId}`));
    const cancel = () => { void this.service.snapshot(sessionId).then(async state => {
      const task = state.tasks.find(item => item.taskId === receipt.task.taskId);
      if (task?.state === "claimed" && task.runId) { await this.service.stop(sessionId, task.runId); return; }
      // A delayed signal belongs to this submission, never the next active Run.
      if (task?.state === "pending") { await this.service.cancel(sessionId, task.taskId, state.revision); }
      return undefined;
    }).catch(() => undefined); };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const run = await this.service.waitForTask(sessionId, receipt.task.taskId).finally(() => signal?.removeEventListener("abort", cancel));
    if (run?.state === "running") throw new Error("Task settlement returned an active Run.");
    const task = (await this.service.snapshot(sessionId)).tasks.find(item => item.taskId === receipt.task.taskId);
    if (!task || task.state === "pending" || task.state === "claimed") throw new Error("Task did not reach a terminal state.");
    return { sessionId, taskId: receipt.task.taskId, agentRunId: run?.runId ?? null,
      outcome: run?.state ?? task.state, value: run?.result ?? null, snapshot: this.sessions.snapshot(session) };
  }
  /** Session release gate: true when the scheduler holds nothing that a closed handle would lose. */
  canRelease(sessionId: string): boolean { return this.service.canRelease(sessionId); }
  /** Drop scheduler state for an idle Session; the caller closes the handle afterwards. */
  async release(sessionId: string): Promise<boolean> {
    const released = await this.service.release(sessionId);
    if (released) this.#states.delete(sessionId);
    return released;
  }
  /** A message the user queued is waiting for this Session. */
  hasQueuedTask(sessionId: string): boolean { return (this.#states.get(sessionId)?.queue.length ?? 0) > 0; }
  isActive(sessionId: string): boolean { return this.#states.get(sessionId)?.runs.some(run => run.state === "running") ?? false; }
  abort(sessionId: string): boolean {
    const runId = this.#states.get(sessionId)?.runs.find(run => run.state === "running")?.runId;
    if (!runId) return false;
    // Legacy synchronous callers receive admission; new transport uses await service.stop(runId).
    void this.service.stop(sessionId, runId).catch(() => undefined); return true;
  }
  isIdle(): boolean { return [...this.#states.values()].every(state => !state.queue.length && state.runs.every(run => run.state !== "running")); }
  quiesce(): void { this.#closed = true; void this.service.dispose().catch(() => undefined); }
  async dispose(): Promise<void> { this.#closed = true; await this.service.dispose(); }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
