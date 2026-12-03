import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MainAgentInbox } from "@actspace/agent";
import {
  homePath,
  SpaceServiceError,
  type ContextTextGetter,
  type AddMemberInput,
  type AgentRecord,
  type RosterService,
  type SpaceBoardService,
  type SpaceChange,
  type SpaceCreateInput,
  type SpaceDeliverRequest,
  type SpaceDetail,
  type SpaceMemberState,
  type SpacePatch,
  type SpaceRecord,
  type SpaceService,
  type HostWorktreeCreateResult,
  type HostWorktreePort,
  type SessionSpaceRef,
  type SpaceMember,
  type SpaceMemberWorktree,
  type SpaceSessionContext,
  type SubscriptionService,
} from "@actspace/shared";
import type { SessionAdmission } from "@actspace/agent-service";
import { admissionText, spaceText, type SpaceTextName } from "./texts.js";
import type { SpaceRuntimePort } from "./ports.js";
import { SpaceMessages } from "./messages.js";
import { sessionFacts, type FinishedRun } from "./session-state.js";
import { assertSpaceId, freezeSpace, libraryEntries, loadSpaces, writeSpace, type StoredSpace } from "./storage.js";

export interface SpaceOptions {
  readonly dataRoot: string;
  readonly roster: RosterService;
  readonly board: SpaceBoardService;
  readonly runtime: () => SpaceRuntimePort;
  readonly subscriptions?: () => Pick<SubscriptionService, "setSpaceArchived" | "forgetSpace" | "observe"> | undefined;
  readonly getText?: ContextTextGetter;
  readonly onError?: (error: unknown) => void;
  /** Optional Host capability (desktop): a git worktree per second-and-later Worker. Absent: Workers share the Space directory. */
  readonly worktrees?: () => HostWorktreePort | undefined;
  /** One-line log for a normal fallback (no Host worktree capability, or git refused); never an error. */
  readonly onNote?: (message: string) => void;
}
type State = { record: StoredSpace; readonly log: SpaceMessages; version: number };
export class SpaceManager implements SpaceService {
  readonly #states = new Map<string, State>();
  readonly #bySession = new Map<string, { spaceId: string; agentId?: string }>();
  readonly #contexts = new Map<string, SpaceSessionContext>();
  readonly #agents = new Map<string, AgentRecord>();
  readonly #listeners = new Map<string, Set<(change: SpaceChange) => void>>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #relays = new Map<string, Array<() => void>>();
  readonly #deleting = new Map<string, Promise<void>>();
  readonly #archiving = new Map<string, Promise<SpaceRecord>>();
  readonly #holds = new Map<string, () => void>();
  readonly #memberStates = new Map<string, SpaceMemberState>();
  readonly #unread = new Set<string>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #waitingKey = new Map<string, string>();
  readonly #approvalNotified = new Map<string, string>();
  readonly #ready: Promise<void>;
  readonly #removeRoster: () => void;
  #started?: Promise<void>;
  #closed = false;
  constructor(private readonly options: SpaceOptions) {
    this.#ready = this.#load();
    this.#removeRoster = options.roster.observe((change) => {
      if (change.type === "removed") {
        this.#agents.delete(change.agentId);
        for (const state of this.#states.values())
          if (state.record.members.some((m) => m.agentId === change.agentId))
            void this.removeMember(state.record.id, change.agentId).catch((error) => this.options.onError?.(error));
      } else this.#agents.set(change.agent.id, change.agent);
      for (const state of this.#states.values()) {
        this.#refresh(state);
        this.#emit(state.record.id, { type: "members-changed", members: this.#detail(state).members });
      }
    });
  }
  ready(): Promise<void> {
    return this.#ready;
  }
  async #load(): Promise<void> {
    for (const a of await this.options.roster.list({ scope: "all" })) this.#agents.set(a.id, a);
    for (const record of await loadSpaces(this.options.dataRoot)) {
      const log = new SpaceMessages(this.options.dataRoot, record.id, this.options.getText);
      await log.open();
      const state = { record, log, version: 0 };
      this.#states.set(record.id, state);
      this.#refresh(state);
    }
  }
  /** Called after agent.runtime is available, never while the Host dependency tree is mounting. */
  start(): Promise<void> {
    return (this.#started ??= this.#recover());
  }
  async #recover(): Promise<void> {
    await this.ready();
    const runtime = this.options.runtime();
    for (const state of this.#states.values()) {
      if (state.record.state === "archived") {
        for (const id of this.#sessionIds(state.record)) this.#hold(id);
        continue;
      }
      for (const id of this.#sessionIds(state.record)) {
        try {
          // Recovery is a cold path; prepare each ledger once without replaying the interrupted task.
          const session = await runtime.open(id);
          const facts = sessionFacts(session);
          if (facts.running) {
            // AgentService recovery happens in wakePendingSessions, below. Remember the old Run before that.
            const interrupted: FinishedRun = { ...facts.running, outcome: "interrupted", reply: facts.reply };
            await this.#notify(id, interrupted);
          } else if (facts.finished?.outcome === "interrupted") await this.#notify(id, facts.finished);
          await runtime.wakePendingSessions([id], {
            resumePaused: true,
            prepare: (s) => this.#prepare(state, s.header.sessionId, s),
          });
          await this.sessionChanged(id);
        } catch (error) {
          this.options.onError?.(error);
        }
      }
    }
  }
  async list() {
    await this.ready();
    return [...this.#states.values()].map((s) => {
      const d = this.#detail(s);
      return {
        id: s.record.id,
        name: s.record.name,
        avatar: s.record.avatar,
        state: s.record.state,
        memberCount: s.record.members.length,
        awaitingDecision: [d.coordinator, ...d.members].filter((m) => m.status === "awaiting-decision").length,
        createdAt: s.record.createdAt,
        ...(s.record.archivedAt ? { archivedAt: s.record.archivedAt } : {}),
      };
    });
  }
  async get(id: string): Promise<SpaceDetail | null> {
    await this.ready();
    assertSpaceId(id);
    const state = this.#states.get(id);
    return state ? this.#detail(state) : null;
  }
  async create(input: SpaceCreateInput): Promise<SpaceDetail> {
    await this.ready();
    const id = `spc_${randomUUID()}`,
      runtime = this.options.runtime();
    const agents: AgentRecord[] = [];
    for (const agentId of new Set(input.memberAgentIds ?? [])) agents.push(await this.#globalAgent(agentId));
    if (!input.name?.trim()) throw new SpaceServiceError("INVALID_ARGUMENT", "Space name is required.");
    // Validate before creating any sessions. A failed operation retires the sessions it already made.
    const draft = freezeSpace({
      schemaVersion: 1,
      id,
      name: input.name.trim(),
      instructions: input.instructions ?? "",
      avatar: input.avatar ?? 0,
      ...(input.workDir !== undefined ? { workDir: input.workDir } : {}),
      coordinator: { sessionId: "pending", model: input.coordinatorModel ?? null },
      members: [],
      state: "active",
      createdAt: new Date().toISOString(),
    });
    const created: string[] = [];
    const undo: Array<() => Promise<void>> = [];
    let log: SpaceMessages | undefined;
    try {
      const coordinator = await runtime.create(draft.workDir, { space: { spaceId: id, role: "coordinator" } });
      created.push(coordinator);
      const members = [];
      for (const agent of agents) {
        const worker = await this.#createWorker(id, draft.workDir, agent.id, members.length === 0);
        undo.push(worker.undo);
        created.push(worker.sessionId);
        members.push({
          agentId: agent.id,
          sessionId: worker.sessionId,
          addedBy: "user" as const,
          location: "local" as const,
          joinedAt: new Date().toISOString(),
          ...(worker.worktree ? { worktree: worker.worktree } : {}),
        });
      }
      const record = freezeSpace({ ...draft, coordinator: { ...draft.coordinator, sessionId: coordinator }, members });
      await mkdir(homePath(this.options.dataRoot, "spaces", id, "library", "artifacts"), { recursive: true });
      await mkdir(homePath(this.options.dataRoot, "spaces", id, "library", "added"), { recursive: true });
      await writeSpace(this.options.dataRoot, record);
      log = new SpaceMessages(this.options.dataRoot, id, this.options.getText);
      await log.open();
      const state = { record, log, version: 0 };
      this.#states.set(id, state);
      this.#refresh(state);
      this.#emit(id, { type: "space-changed", space: record });
      return this.#detail(state);
    } catch (error) {
      const cleanup = await Promise.allSettled([
        ...(log ? [log.close()] : []),
        ...created.map((sessionId) => this.#retire(sessionId)),
      ]);
      for (const remove of undo) await remove().catch((e) => this.options.onError?.(e));
      for (const result of cleanup) if (result.status === "rejected") this.options.onError?.(result.reason);
      await rm(homePath(this.options.dataRoot, "spaces", id), { recursive: true, force: true });
      throw error;
    }
  }
  update(id: string, patch: SpacePatch): Promise<SpaceRecord> {
    return this.#mutate(id, async (state) => {
      this.#active(state);
      const { coordinatorModel, workDir, ...fields } = patch;
      const record = freezeSpace({
        ...state.record,
        ...fields,
        ...(workDir !== undefined ? { workDir: workDir ?? undefined } : {}),
        coordinator: {
          ...state.record.coordinator,
          ...(coordinatorModel !== undefined ? { model: coordinatorModel } : {}),
        },
      });
      // A Worker in its own worktree keeps it: moving the Space directory does not pull isolated work back into the shared one.
      if (workDir !== undefined)
        for (const sessionId of this.#sessionIds(record).filter(
          (id) => !record.members.some((m) => m.sessionId === id && m.worktree),
        ))
          await this.options.runtime().workspace(sessionId, record.workDir);
      await this.#save(state, record);
      return record;
    });
  }
  addMember(id: string, input: AddMemberInput) {
    return this.#mutate(id, async (state) => {
      this.#active(state);
      let agent: AgentRecord;
      if ("create" in input && typeof input.create.guidance !== "string")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("guidanceRequired"));
      if ("agentId" in input) agent = await this.#globalAgent(input.agentId);
      else
        agent = await this.options.roster.create({
          name: input.create.name,
          description: input.create.description,
          avatar: input.create.avatar,
          model: input.create.model ?? state.record.coordinator.model,
          scope: { space: id },
          origin: "coordinator",
        });
      this.#agents.set(agent.id, agent);
      const existing = state.record.members.find((m) => m.agentId === agent.id);
      if (existing) return { member: existing, agent, created: false };
      let sessionId: string | undefined;
      let undoWorktree: (() => Promise<void>) | undefined;
      try {
        if ("create" in input) {
          // D2 owns the Agent repository; this first context file is the Space creation boundary.
          const root = homePath(this.options.dataRoot, "harnessRepo", "agents", agent.id, "context");
          await mkdir(root, { recursive: true });
          await writeFile(join(root, "system.md"), input.create.guidance, { mode: 0o600 });
        }
        const worker = await this.#createWorker(id, state.record.workDir, agent.id, state.record.members.length === 0);
        sessionId = worker.sessionId;
        undoWorktree = worker.undo;
        const member: SpaceMember = {
          agentId: agent.id,
          sessionId,
          addedBy: input.addedBy,
          location: "local" as const,
          joinedAt: new Date().toISOString(),
          ...(worker.worktree ? { worktree: worker.worktree } : {}),
        };
        await this.#save(state, freezeSpace({ ...state.record, members: [...state.record.members, member] }));
        this.#emit(id, { type: "members-changed", members: this.#detail(state).members });
        return { member, agent, created: "create" in input };
      } catch (error) {
        if (sessionId) await this.#retire(sessionId);
        await undoWorktree?.().catch((e) => this.options.onError?.(e));
        if ("create" in input) {
          await this.options.roster.delete(agent.id);
          this.#agents.delete(agent.id);
          await rm(homePath(this.options.dataRoot, "harnessRepo", "agents", agent.id), {
            recursive: true,
            force: true,
          });
        }
        throw error;
      }
    });
  }
  async removeMember(id: string, agentId: string): Promise<void> {
    const member = await this.#mutate(id, async (state) => {
      const member = state.record.members.find((m) => m.agentId === agentId);
      if (!member) return undefined;
      await this.#save(
        state,
        freezeSpace({ ...state.record, members: state.record.members.filter((m) => m.agentId !== agentId) }),
      );
      this.#hold(member.sessionId);
      this.#bySession.delete(member.sessionId);
      this.#contexts.delete(member.sessionId);
      this.#clearTimer(member.sessionId);
      this.#emit(id, { type: "members-changed", members: this.#detail(state).members });
      return member;
    });
    if (!member) return;
    // Join outside the Space write queue: an aborted tool may itself be waiting for that queue.
    await this.#retire(member.sessionId);
    const agent = this.#agents.get(agentId);
    if (agent && agent.scope !== "global") await this.options.roster.delete(agentId);
  }
  async previewArchive(id: string) {
    const state = await this.#state(id);
    return {
      runningMembers: this.#sessionIds(state.record).filter((s) =>
        ["working", "awaiting-decision"].includes(this.#memberStates.get(s)?.status ?? ""),
      ).length,
    };
  }
  archive(id: string): Promise<SpaceRecord> {
    const pending = this.#archiving.get(id);
    if (pending) return pending;
    const archive = this.#mutate(id, async (state) => {
      if (state.record.state !== "archived")
        await this.#save(
          state,
          freezeSpace({ ...state.record, state: "archived", archivedAt: new Date().toISOString() }),
        );
      for (const sessionId of this.#sessionIds(state.record)) {
        this.#hold(sessionId);
        this.#clearTimer(sessionId);
      }
      return state.record;
    }).then(async (record) => {
      const stopped = await Promise.allSettled([
        this.options.subscriptions?.()?.setSpaceArchived(id, true),
        ...this.#sessionIds(record).map(async (sessionId) => {
          await this.options.runtime().stop(sessionId);
          await this.sessionChanged(sessionId);
        }),
      ]);
      const failed = stopped.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return record;
    });
    this.#archiving.set(id, archive);
    void archive
      .finally(() => {
        this.#archiving.delete(id);
      })
      .catch(() => undefined);
    return archive;
  }
  restore(id: string): Promise<SpaceRecord> {
    return this.#mutate(id, async (state) => {
      if (this.#deleting.has(id)) throw new SpaceServiceError("CONFLICT", "Space is being deleted.");
      if (this.#archiving.has(id))
        throw new SpaceServiceError(
          "CONFLICT",
          "Space is still stopping; wait for archive to finish before restoring.",
        );
      await this.#save(state, freezeSpace({ ...state.record, state: "active", archivedAt: undefined }));
      await this.options.subscriptions?.()?.setSpaceArchived(id, false);
      for (const sessionId of this.#sessionIds(state.record)) {
        this.#holds.get(sessionId)?.();
        this.#holds.delete(sessionId);
        await this.options
          .runtime()
          .wakePendingSessions([sessionId], { resumePaused: true, prepare: (s) => this.#prepare(state, sessionId, s) });
      }
      return state.record;
    });
  }
  async previewDelete(id: string) {
    const state = await this.#state(id);
    return {
      ...(await this.previewArchive(id)),
      localAgents: state.record.members.flatMap((m) => {
        const a = this.#agents.get(m.agentId);
        return a && a.scope !== "global" ? [{ id: a.id, name: a.name }] : [];
      }),
      libraryFileCount: (await this.library(id)).length,
    };
  }
  delete(id: string): Promise<void> {
    const pending = this.#deleting.get(id);
    if (pending) return pending;
    const deleting = this.#deleteSpace(id);
    this.#deleting.set(id, deleting);
    void deleting
      .finally(() => {
        this.#deleting.delete(id);
      })
      .catch(() => undefined);
    return deleting;
  }
  async #deleteSpace(id: string): Promise<void> {
    await this.archive(id);
    // Subscription cleanup drains deliveries, which may themselves be waiting on the Space queue.
    await this.options.subscriptions?.()?.forgetSpace(id);
    return this.#mutate(id, async (state) => {
      for (const sessionId of this.#sessionIds(state.record)) await this.options.runtime().archive(sessionId);
      await this.options.roster.deleteLocal({ space: id });
      try {
        await this.options.board.forget(id);
      } catch (e) {
        if (!(e instanceof SpaceServiceError) || e.code !== "NOT_IMPLEMENTED") throw e;
      }
      await state.log.close();
      await rm(homePath(this.options.dataRoot, "spaces", id), { recursive: true, force: true });
      this.#states.delete(id);
      for (const sessionId of this.#sessionIds(state.record)) {
        this.#bySession.delete(sessionId);
        this.#contexts.delete(sessionId);
        this.#clearTimer(sessionId);
      }
      this.#disconnect(id);
      this.#listeners.delete(id);
    });
  }
  async messages(id: string, query?: Parameters<SpaceService["messages"]>[1]) {
    return (await this.#state(id)).log.page(query);
  }
  async library(id: string) {
    await this.#state(id);
    return libraryEntries(homePath(this.options.dataRoot, "spaces", id, "library"));
  }
  deliver(request: SpaceDeliverRequest) {
    return this.#deliver(request);
  }
  #deliver(request: SpaceDeliverRequest, stableId?: string) {
    return this.#mutate(request.spaceId, async (state) => {
      this.#active(state);
      const runtime = this.options.runtime();
      return state.log.deliver(
        state.record,
        request,
        {
          ...runtime,
          wakeSession: (id, opts) => runtime.wakeSession(id, { ...opts, prepare: (s) => this.#prepare(state, id, s) }),
        },
        (entry) => this.#emit(state.record.id, { type: "message", entry }),
        stableId,
      );
    });
  }
  suggestKeep(id: string, agentId: string) {
    return this.#mutate(id, async (state) => {
      this.#active(state);
      if (!state.record.members.some((m) => m.agentId === agentId))
        throw new SpaceServiceError("NOT_MEMBER", this.#t("keepNotMember"));
      if (this.#agents.get(agentId)?.scope === "global")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("keepAlreadyGlobal"));
      if (state.record.keepSuggested?.includes(agentId)) return false;
      await this.#save(
        state,
        freezeSpace({ ...state.record, keepSuggested: [...(state.record.keepSuggested ?? []), agentId] }),
      );
      this.#emit(id, { type: "keep-suggested", agentId });
      return true;
    });
  }
  /**
   * Read-only rule for a Space session's user writes, judged by the Space's current record, never by the immutable header
   * or the session's own archived flag: an archived or deleted Space, or a session that is no longer its coordinator or a
   * current member, refuses. Sessions without a Space reference are not this module's business and pass.
   */
  async admission(sessionId: string, ref: SessionSpaceRef): Promise<SessionAdmission> {
    await this.ready();
    const state = this.#states.get(ref.spaceId);
    if (!state) return { ok: false, code: "SPACE_GONE", message: admissionText("gone", {}, this.options.getText) };
    const record = state.record;
    if (record.state === "archived")
      return {
        ok: false,
        code: "SPACE_ARCHIVED",
        message: admissionText("archived", { name: record.name }, this.options.getText),
      };
    const current =
      ref.role === "coordinator"
        ? record.coordinator.sessionId === sessionId
        : record.members.some((m) => m.sessionId === sessionId && this.#agents.has(m.agentId));
    if (!current)
      return {
        ok: false,
        code: "SPACE_NOT_MEMBER",
        message: admissionText("notMember", { name: record.name, role: ref.role }, this.options.getText),
      };
    return { ok: true };
  }
  sessionContext(id: string): SpaceSessionContext | undefined {
    return this.#contexts.get(id);
  }
  observe(id: string, listener: (change: SpaceChange) => void): () => void {
    assertSpaceId(id);
    let listeners = this.#listeners.get(id);
    if (!listeners) {
      this.#listeners.set(id, (listeners = new Set()));
      const removes = [this.options.board.observe(id, (change) => this.#emit(id, { type: "board-changed", change }))];
      const subscription = this.options.subscriptions?.();
      if (subscription)
        removes.push(subscription.observe(id, (change) => this.#emit(id, { type: "subscription", change })));
      this.#relays.set(id, removes);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        this.#disconnect(id);
        this.#listeners.delete(id);
      }
    };
  }
  #disconnect(id: string): void {
    for (const remove of this.#relays.get(id) ?? []) remove();
    this.#relays.delete(id);
  }
  markViewed(id: string): void {
    this.#unread.delete(id);
    void this.sessionChanged(id).catch((e) => this.options.onError?.(e));
  }
  async sessionChanged(id: string): Promise<void> {
    if (this.#closed) return;
    const ref = this.#bySession.get(id);
    if (!ref) return;
    const state = this.#states.get(ref.spaceId);
    if (!state) return;
    const session = await this.options.runtime().open(id),
      facts = sessionFacts(session);
    while (state.record.state === "active" && facts.notifications.length) {
      // Keep all completions until acknowledged: two quick Runs may finish before an async observer opens the Session.
      const finished = facts.notifications[0];
      if (ref.agentId) await this.#notify(id, finished);
      if (finished.outcome === "done") this.#unread.add(id);
      if (facts.notifications[0]?.id === finished.id) facts.notifications.shift();
    }
    const status: SpaceMemberState =
      state.record.state === "archived"
        ? { status: "halted" }
        : facts.approvals.size
          ? { status: "awaiting-decision" }
          : facts.running
            ? { status: "working" }
            : facts.finished?.outcome === "failed" || facts.finished?.outcome === "step-limit"
              ? { status: "error" }
              : facts.paused
                ? { status: "stopped", pendingInbox: new MainAgentInbox(session).pending().length }
                : this.#unread.has(id)
                  ? { status: "has-result" }
                  : { status: "idle" };
    const old = this.#memberStates.get(id);
    this.#memberStates.set(id, status);
    if (old?.status !== status.status || old?.pendingInbox !== status.pendingInbox)
      this.#emit(ref.spaceId, {
        type: "member-status",
        sessionId: id,
        ...(ref.agentId ? { agentId: ref.agentId } : {}),
        role: ref.agentId ? "worker" : "coordinator",
        state: status,
      });
    const pending = facts.approvals.entries().next().value;
    if (ref.agentId && facts.running?.wake && pending && state.record.state === "active") {
      const [requestId, wait] = pending;
      if (this.#waitingKey.get(id) !== requestId) this.#clearTimer(id);
      if (!this.#timers.has(id) && this.#approvalNotified.get(id) !== requestId) {
        this.#waitingKey.set(id, requestId);
        const timer = setTimeout(
          () => {
            this.#timers.delete(id);
            void this.#approvalWait(id, wait.runId, requestId).catch((e) => this.options.onError?.(e));
          },
          Math.max(0, wait.at + 600_000 - Date.now()),
        );
        timer.unref?.();
        this.#timers.set(id, timer);
      }
    } else this.#clearTimer(id);
  }
  async #approvalWait(id: string, runId: string, requestId: string): Promise<void> {
    const facts = sessionFacts(await this.options.runtime().open(id));
    if (facts.running?.id !== runId || !facts.approvals.has(requestId)) return;
    await this.#notify(id, {
      id: runId,
      notificationKey: requestId,
      wake: true,
      outcome: "approval-wait",
      reply: facts.reply,
    });
    this.#approvalNotified.set(id, requestId);
  }
  async #notify(id: string, run: FinishedRun): Promise<void> {
    if (!run.wake) return;
    const ref = this.#bySession.get(id),
      state = ref && this.#states.get(ref.spaceId),
      member = state?.record.members.find((m) => m.sessionId === id);
    if (!state || !member || state.record.state === "archived") return;
    let openTasks;
    try {
      openTasks = await this.options.board.openTasksOf(state.record.id, member.agentId);
    } catch (error) {
      if (!(error instanceof SpaceServiceError) || error.code !== "NOT_IMPLEMENTED") throw error;
      openTasks = [];
    }
    const fullReply = run.reply,
      lastReply = fullReply.slice(0, 2000);
    await this.#deliver(
      {
        kind: "result",
        spaceId: state.record.id,
        notice: {
          agentId: member.agentId,
          agentName: this.#agents.get(member.agentId)?.name ?? member.agentId,
          sessionId: id,
          outcome: run.outcome,
          lastReply,
          truncated: fullReply.length > lastReply.length,
          ...(fullReply.length > lastReply.length
            ? { transcriptPath: this.options.runtime().transcriptPath?.(id) ?? id }
            : {}),
          ...(run.failure ? { failure: run.failure } : {}),
          openTasks,
        },
      },
      `result_${createHash("sha256")
        .update(
          JSON.stringify([
            id,
            run.id,
            run.outcome === "approval-wait" ? `approval-wait:${run.notificationKey}` : "finished",
          ]),
        )
        .digest("hex")}`,
    );
  }
  /**
   * Create a Worker session. The first Worker of a Space uses the Space directory; the second and later ones of a git-repo
   * directory each get their own worktree, so several Agents never edit one checkout at once. No Host capability, a
   * directory that is not a repository, or a git refusal all fall back to the shared directory with one log line.
   */
  async #createWorker(
    spaceId: string,
    workDir: string | undefined,
    agentId: string,
    first: boolean,
  ): Promise<{ sessionId: string; worktree?: SpaceMemberWorktree; undo: () => Promise<void> }> {
    const ownership = { agentId, space: { spaceId, role: "worker" as const } };
    const runtime = this.options.runtime();
    const nothing = async () => {};
    if (first || !workDir) return { sessionId: await runtime.create(workDir, ownership), undo: nothing };
    const port = this.options.worktrees?.();
    if (!port) {
      this.options.onNote?.(
        `Space ${spaceId}: this Host has no worktree capability; Worker ${agentId} shares ${workDir}.`,
      );
      return { sessionId: await runtime.create(workDir, ownership), undo: nothing };
    }
    let result: HostWorktreeCreateResult;
    try {
      result = await port.create({ sourceWorkspaceRoot: workDir });
    } catch (error) {
      result = { status: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    if (result.status !== "created") {
      if (result.status === "failed")
        this.options.onNote?.(
          `Space ${spaceId}: could not open a worktree for Worker ${agentId} (${result.message}); it shares ${workDir}.`,
        );
      return { sessionId: await runtime.create(workDir, ownership), undo: nothing };
    }
    const undo = () => port.remove(result.worktree);
    try {
      const sessionId = await runtime.create(result.workspaceRoot, ownership, result.worktree);
      return {
        sessionId,
        worktree: {
          path: result.workspaceRoot,
          branch: result.worktree.branch,
          baseBranch: result.worktree.baseBranch,
        },
        undo,
      };
    } catch (error) {
      await undo().catch((e) => this.options.onError?.(e));
      throw error;
    }
  }
  async #prepare(state: State, id: string, session: Parameters<SpaceRuntimePort["prepare"]>[0]): Promise<void> {
    const owner = state.record.members.find((m) => m.sessionId === id)?.agentId;
    const model = owner ? ((await this.options.roster.get(owner))?.model ?? null) : state.record.coordinator.model;
    if (owner && !(await this.options.roster.get(owner)))
      throw new SpaceServiceError("NOT_FOUND", `Agent ${owner} no longer exists.`);
    await this.options.runtime().prepare(session, model);
  }
  #detail(state: State): SpaceDetail {
    const record = state.record;
    const status = (id: string) =>
      record.state === "archived"
        ? { status: "halted" as const }
        : (this.#memberStates.get(id) ?? { status: "idle" as const });
    return {
      space: record,
      coordinator: { ...record.coordinator, ...status(record.coordinator.sessionId) },
      members: record.members.map((m) => {
        const a = this.#agents.get(m.agentId);
        return {
          ...m,
          name: a?.name ?? m.agentId,
          description: a?.description ?? "",
          avatar: a?.avatar ?? 0,
          local: a?.scope !== "global",
          ...status(m.sessionId),
        };
      }),
    };
  }
  #refresh(state: State): void {
    state.version++;
    const record = state.record;
    const members = Object.freeze(
      this.#detail(state).members.map((m) =>
        Object.freeze({ agentId: m.agentId, name: m.name, description: m.description, local: m.local }),
      ),
    );
    for (const [sessionId, agentId] of [
      [record.coordinator.sessionId, undefined],
      ...record.members.map((m) => [m.sessionId, m.agentId]),
    ] as Array<[string, string | undefined]>) {
      this.#bySession.set(sessionId, { spaceId: record.id, ...(agentId ? { agentId } : {}) });
      this.#contexts.set(
        sessionId,
        Object.freeze({
          spaceId: record.id,
          spaceName: record.name,
          instructions: record.instructions,
          role: agentId ? "worker" : "coordinator",
          archived: record.state === "archived",
          ...(agentId && record.members.find((m) => m.agentId === agentId)?.worktree
            ? { worktree: record.members.find((m) => m.agentId === agentId)!.worktree }
            : {}),
          self: Object.freeze({
            ...(agentId ? { agentId } : {}),
            name: agentId ? (this.#agents.get(agentId)?.name ?? agentId) : "协调 Agent",
          }),
          members,
          version: state.version,
        }),
      );
    }
  }
  async #save(state: State, record: StoredSpace): Promise<void> {
    await writeSpace(this.options.dataRoot, record);
    state.record = record;
    this.#refresh(state);
    this.#emit(record.id, { type: "space-changed", space: record });
  }
  #t(name: SpaceTextName, variables?: Record<string, string>): string {
    return spaceText(name, variables, this.options.getText);
  }
  async #state(id: string): Promise<State> {
    await this.ready();
    assertSpaceId(id);
    const state = this.#states.get(id);
    if (!state) throw new SpaceServiceError("NOT_FOUND", this.#t("spaceNotFound", { id }));
    return state;
  }
  async #mutate<T>(id: string, operation: (state: State) => Promise<T>): Promise<T> {
    await this.ready();
    assertSpaceId(id);
    if (this.#closed) throw new Error("Space service is closed.");
    const tail = (this.#queues.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => operation(await this.#state(id)));
    this.#queues.set(id, tail);
    try {
      return await tail;
    } finally {
      if (this.#queues.get(id) === tail) this.#queues.delete(id);
    }
  }
  #active(state: State): void {
    if (state.record.state === "archived")
      throw new SpaceServiceError("ARCHIVED", this.#t("spaceArchived", { name: state.record.name }));
  }
  #sessionIds(record: SpaceRecord): string[] {
    return [record.coordinator.sessionId, ...record.members.map((m) => m.sessionId)];
  }
  #hold(id: string): void {
    if (!this.#holds.has(id)) this.#holds.set(id, this.options.runtime().hold(id));
  }
  async #retire(id: string): Promise<void> {
    this.#hold(id);
    await this.options.runtime().stop(id);
    await this.options.runtime().archive(id);
  }
  async #globalAgent(id: string): Promise<AgentRecord> {
    const agent = await this.options.roster.get(id);
    if (!agent) throw new SpaceServiceError("NOT_FOUND", this.#t("agentNotFound", { id }));
    if (agent.scope !== "global") throw new SpaceServiceError("NOT_GLOBAL", this.#t("agentNotGlobal"));
    this.#agents.set(id, agent);
    return agent;
  }
  #clearTimer(id: string): void {
    const timer = this.#timers.get(id);
    if (timer) clearTimeout(timer);
    this.#timers.delete(id);
    this.#waitingKey.delete(id);
  }
  #emit(id: string, change: SpaceChange): void {
    for (const listener of this.#listeners.get(id) ?? []) {
      try {
        listener(change);
      } catch (e) {
        this.options.onError?.(e);
      }
    }
  }
  async dispose(): Promise<void> {
    this.#closed = true;
    this.#removeRoster();
    await this.ready();
    for (const id of this.#timers.keys()) this.#clearTimer(id);
    await Promise.allSettled(this.#queues.values());
    await Promise.allSettled([...this.#archiving.values(), ...this.#deleting.values()]);
    for (const state of this.#states.values()) await state.log.close();
    for (const id of this.#relays.keys()) this.#disconnect(id);
    for (const release of this.#holds.values()) release();
    this.#holds.clear();
    this.#contexts.clear();
    this.#listeners.clear();
  }
}
