import { BUILTIN_ENGINE_AGENT_IDS, DEFAULT_AGENT_ID, sessionAgentOwner } from "@actspace/shared";
import { fromAgent, recorded, selection, stricter, type ModelPolicy } from "./model-selection.js";
import { coreEvent, isBackgroundWake, type TaskConfiguration, type SessionModelSelection, type TaskRecord, taskOperation } from "@actspace/shared/runtime-v2";
import { randomUUID } from "node:crypto";
import { AgentService, type AgentServicePorts, type ExecutionConfiguration, type TaskSnapshot } from "@actspace/agent-service";
import type { HarnessLease } from "@actspace/boot";
import { getLeasedService, type ServiceKey } from "@actspace/cordis-adapter";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { MainAgentInbox } from "@actspace/agent";
import type { SessionHandle } from "@actspace/session-persistence";
import type { RuntimeRunTurnRequest, RuntimeRunTurnResponse } from "@actspace/shared/runtime-v2";
import type { RuntimeSessionController } from "../session/session-controller.js";
import { memberCallsOf } from "../session/member-call.js";

/** The base Harness: used by Sessions with no owner Agent. */
const BASE_HARNESS_ID = "main";
function harnessOf(owner?: string) { return sessionAgentOwner(owner) ?? BASE_HARNESS_ID; }

/** Binds Host configuration and Harness capabilities to the shared task scheduler. */
export class ManagedRuns {
  readonly service: AgentService;
  readonly #requestedRunIds = new Map<string, string>();
  readonly #settings = new Map<string, Omit<ExecutionConfiguration, "mode">>();
  readonly #states = new Map<string, TaskSnapshot>();
  #closed = false;
  constructor(private readonly sessions: RuntimeSessionController, private readonly harnesses: { acquire(id: string, signal?: AbortSignal): Promise<HarnessLease> | HarnessLease; acquireVersion?(harnessId: string, generationId: string): Promise<HarnessLease> }, onSnapshot?: (snapshot: TaskSnapshot) => void, background?: { reconcile(session: SessionHandle): Promise<void> }, admission?: AgentServicePorts["admission"], private readonly policy?: ModelPolicy) {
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
        try { lineage = (await sessions.summaryOf(id)).lineage; } catch { return undefined; }
        return isRecord(lineage) && lineage.origin === "delegation" ? await sessions.inspectEvents(id) : undefined;
      },
      hasPendingNotifications: session => new MainAgentInbox(session).hasPendingNotifications(),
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
      captureConfiguration: (session, rewindModel) => this.#resolve(session, undefined, undefined, rewindModel),
      // A supplement is consumed by the current Run. A queued submission may belong to the next owner.
      readConfiguration: (session, task) => this.#resolve(session, task, task ? undefined : this.#activeRun(session.header.sessionId)?.harness.harnessId),
      onSnapshot: (id, snapshot) => {
        this.#states.set(id, snapshot);
        // A requested id lives until its task leaves the queue: started (consumed above) or cancelled.
        if (this.#requestedRunIds.size) for (const task of snapshot.tasks) if (task.state !== "pending") this.#requestedRunIds.delete(`${id}/${task.submissionId}`);
        onSnapshot?.(snapshot);
      },
    });
  }
  // Runs are serialized per Session. Only the last Run can still hold a lease.
  #activeRun(sessionId: string) {
    const latest = this.#states.get(sessionId)?.runs.at(-1);
    return latest?.state === "running" ? latest : undefined;
  }

  /** 在一个 Harness 租约内读一个服务；传服务定义，回调拿到的类型取自定义。 */
  async inspectCapability<T, R>(key: ServiceKey<T>, inspect: (service: T | undefined, harness: { readonly harnessId: string; readonly generationId: string }) => R, sessionId?: string, options: { readonly requireSession?: boolean } = {}): Promise<R> {
    // Text work must not impersonate a missing Session with base policy; ordinary capability reads keep their fallback.
    const requiredHarnessId = options.requireSession && sessionId !== undefined ? await this.#harnessIdOfSession(sessionId, true) : undefined;
    const active = sessionId ? this.#activeRun(sessionId) : undefined;
    // Even a Host without versioned leases must follow the running Harness until the next Turn.
    const selected = async (harnessId?: string) => this.harnesses.acquire(harnessId ?? requiredHarnessId ?? (sessionId ? await this.#harnessIdOfSession(sessionId) : BASE_HARNESS_ID));
    const lease = await (active && this.harnesses.acquireVersion ? this.harnesses.acquireVersion(active.harness.harnessId, active.harness.generationId).catch(error => {
      // A Run may settle while this read waits behind the Control gate.
      if (this.#activeRun(sessionId!)?.runId === active.runId) throw error;
      return selected();
    }) : selected(active?.harness.harnessId));
    try { return inspect(getLeasedService(lease, key), lease); } finally { await lease.release(); }
  }

  /** The Harness a Session runs on: its owner Agent's, or the base when it has none. Read from the projection, no journal scan. */
  #harnessIdOf(session: SessionHandle): string { return harnessOf(this.sessions.snapshot(session).ownerAgentId); }
  async #harnessIdOfSession(sessionId: string, requireSession = false): Promise<string> {
    const open = this.sessions.getOpen(sessionId);
    if (open) return this.#harnessIdOf(open);
    try { return harnessOf((await this.sessions.inspect(sessionId)).ownerAgentId); } catch (error) { if (requireSession) throw error; return BASE_HARNESS_ID; }
  }

  async #resolve(session: SessionHandle, task?: TaskRecord, activeHarnessId?: string, rewindModel?: SessionModelSelection): Promise<ExecutionConfiguration> {
    const snapshot = this.sessions.snapshot(session);
    const owner = activeHarnessId === BASE_HARNESS_ID ? DEFAULT_AGENT_ID : activeHarnessId ?? snapshot.ownerAgentId ?? DEFAULT_AGENT_ID;
    const agent = await this.policy?.owner(owner);
    if (sessionAgentOwner(owner) && agent === null) throw new Error("会话所属的 Agent 已删除。");
    let current = this.policy?.limit?.(snapshot.permissionMode) ?? snapshot.permissionMode;
    const binding = session.header.space?.binding;
    if (binding) {
      const policy = this.sessions.memberPolicy?.();
      const callId = task && memberCallsOf(session)?.pending.get(task.taskId)?.callId;
      // Rechecked before and after acquiring the Harness. An expired deadline settles
      // the pending task as cancelled without starting an Agent.
      if (task && (owner !== binding.agentId || (!callId && !isBackgroundWake(task.content)) ||
        !policy?.admit(binding, snapshot.sessionId, callId))) return { mode: "agent", deadline: 0 };
      current = stricter(snapshot.permissionMode, stricter(current, policy?.ceiling(binding) ?? "default"));
    }
    const config = { ...this.#settings.get(snapshot.sessionId), mode: snapshot.agentMode ?? "agent", permissionMode: current };
    const data = task && session.journal.iterateEvents(task.acceptedSeq, task.acceptedSeq + 1).next().value?.data;
    const saved = recorded(isRecord(data) && data.op === "restart"
      ? this.#states.get(snapshot.sessionId)?.runs.find(run => run.runId === data.runId)?.configuration
      : isRecord(data) ? data.configuration : undefined);
    const permissionMode = saved.permissionMode ? stricter(current, saved.permissionMode) : current;
    if (agent?.server) throw new Error("远程成员必须通过所属 Space 发起调用。");
    if (agent?.engine) return { ...config, permissionMode };
    if (rewindModel) return { ...config, ...rewindModel, permissionMode };
    const choice = saved.model ? saved : snapshot.modelSelection ?? fromAgent(agent?.model);
    return { ...config, ...selection(this.policy?.models(), choice, false, this.policy?.usable),
      permissionMode };
  }
  configuration(sessionId: string): Omit<ExecutionConfiguration, "mode"> {
    // A fork must inherit the model and thinking mode used for the parent's cached prefix.
    const latest = this.#states.get(sessionId)?.runs.at(-1);
    if (latest?.state === "running") {
      const config = latest.configuration;
      const selected = isRecord(config) ? config.selectedSkillIds : undefined;
      return { ...recorded(config), ...(Array.isArray(selected) ? { selectedSkillIds: selected.filter(id => typeof id === "string") } : {}) };
    }
    const live = this.sessions.getOpen(sessionId);
    return structuredClone({ ...this.#settings.get(sessionId), ...(live ? this.sessions.snapshot(live).modelSelection : {}) });
  }
  resolveRewindModel(configuration: TaskConfiguration): SessionModelSelection {
    const choice = selection(this.policy?.models(), configuration, true, this.policy?.usable);
    if (!choice) throw new Error("Invalid model");
    return choice;
  }
  async configure(sessionId: string, configuration: TaskConfiguration): Promise<void> {
    if (this.#closed) throw new Error("Agent service is closed");
    const { model, connectionId, thinkingEnabled, speed, reasoningEffort, ...rest } = configuration;
    const clean = { ...(rest.durationMs === undefined ? {} : { durationMs: rest.durationMs }),
      ...(rest.deadline === undefined ? {} : { deadline: rest.deadline }),
      ...(rest.selectedSkillIds ? { selectedSkillIds: rest.selectedSkillIds } : {}) };
    if (clean.durationMs !== undefined && (!Number.isFinite(clean.durationMs) || clean.durationMs < 0)) throw new Error("Invalid execution duration");
    if (clean.deadline !== undefined && !Number.isFinite(clean.deadline)) throw new Error("Invalid execution deadline");
    if (model !== undefined) {
      const session = this.sessions.getOpen(sessionId) ?? await this.sessions.resume(sessionId);
      const choice = model === null ? null : selection(this.policy?.models(), { model, connectionId, thinkingEnabled, speed, reasoningEffort }, true, this.policy?.usable);
      if (choice === undefined) throw new Error("Invalid model");
      if (JSON.stringify(this.sessions.snapshot(session).modelSelection) !== JSON.stringify(choice)) {
        await session.append(coreEvent("session/model-set", { selection: choice }));
        await session.flush();
      }
    }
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
    await this.configure(sessionId, { ...(input.model === undefined ? {} : { model: input.model }), ...(input.speed ? { speed: input.speed } : {}), ...(input.thinkingEnabled === undefined ? {} : { thinkingEnabled: input.thinkingEnabled }), ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }), ...(input.selectedSkillIds === undefined ? {} : { selectedSkillIds: input.selectedSkillIds }) });
    signal?.throwIfAborted();
    const submissionId = input.messageId ?? randomUUID();
    if (input.agentRunId) this.#requestedRunIds.set(`${sessionId}/${submissionId}`, input.agentRunId);
    const receipt = await this.service.submit(sessionId, submissionId, input.content).finally(() => this.#requestedRunIds.delete(`${sessionId}/${submissionId}`));
    // Abort may land before acquire or while another submission owns the slot.
    // Wait for this receipt only, and surface a failed stop even if settlement cannot progress.
    let cancel: (() => void) | undefined;
    let confirmation: Promise<boolean> | undefined;
    const settlement = this.service.waitForTask(sessionId, receipt.task.taskId);
    // An idempotent submission may already be terminal when its receipt arrives.
    const cancellable = receipt.task.state === "pending" || receipt.task.state === "claimed";
    const stopped = signal && cancellable && new Promise<never>((_, reject) => {
      cancel = () => {
        confirmation = this.abort(sessionId, receipt.task.taskId);
        void confirmation.catch(reject);
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
    });
    const run = await (stopped ? Promise.race([settlement, stopped]) : settlement).finally(() => {
      if (cancel) signal?.removeEventListener("abort", cancel);
    });
    // An abort can report a write failure even after the task has settled.
    await confirmation;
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
  abort(sessionId: string, taskId?: string): Promise<boolean> {
    return this.service.stopCurrent(sessionId, taskId);
  }
  isIdle(): boolean { return [...this.#states.values()].every(state => !state.queue.length && state.runs.every(run => run.state !== "running")); }
  quiesce(): void { this.#closed = true; void this.service.dispose().catch(() => undefined); }
  async dispose(): Promise<void> { this.#closed = true; await this.service.dispose(); }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
