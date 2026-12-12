import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, realpath, rm, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { createAgentConfig } from "@actspace/harness-repo";
import { MainAgentInbox } from "@actspace/agent";
import { HOST_LIMITS } from "@actspace/shared/host-protocol";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import {
  hostIdOfServerAgent,
  homePath,
  SpaceServiceError,
  type ContextTextGetter,
  type AddMemberInput,
  type AgentRecord,
  type RosterService,
  type SpaceBoardService,
  type SpaceChange,
  type SpaceCreateInput,
  type SpaceListChange,
  type SpaceSummary,
  type SubscriptionProposal,
  type SpaceDeliverRequest,
  type SpaceDetail,
  type SpaceMemberState,
  type SpacePatch,
  type SpaceRecord,
  type SpaceService,
  type HostWorktreeCreateResult,
  type HostWorktreePort,
  type SessionSpaceRef,
  type SessionWorktreeContext,
  type SpaceLibraryEntry,
  type SpaceMember,
  type SpaceMemberWorktree,
  type SpaceRemovedMember,
  type SpaceStatsMessages,
  type SpaceSessionContext,
  type SubscriptionService,
} from "@actspace/shared";
import type { SessionAdmission } from "@actspace/agent-service";
import { admissionText, spaceText, type SpaceTextName } from "./texts.js";
import type {
  SpaceReceiveFileInput,
  SpaceRuntimePort,
  SpaceSendFileToServerInput,
  SpaceServerPort,
} from "./ports.js";
import { SpaceMessages } from "./messages.js";
import { SpaceDeliveries } from "./deliveries.js";
import { sessionFacts, type FinishedRun, type SessionFacts } from "./session-state.js";
import {
  assertSpaceId,
  assertWorkDirInput,
  freezeSpace,
  loadSpaces,
  loadViewed,
  writeSpace,
  writeViewed,
  type StoredSpace,
} from "./storage.js";

export interface SpaceOptions {
  readonly dataRoot: string;
  readonly roster: RosterService;
  readonly board: SpaceBoardService;
  readonly runtime: () => SpaceRuntimePort;
  /** Host 的默认工作区：Space 没设置 `workDir` 时左栏摘要用它。 */
  readonly defaultWorkDir?: string;
  readonly subscriptions?: () =>
    | Pick<SubscriptionService, "setSpaceArchived" | "forgetSpace" | "observe" | "listProposals">
    | undefined;
  readonly getText?: ContextTextGetter;
  readonly textsForSession?: (sessionId: string) => Promise<ContextTextGetter>;
  readonly onError?: (error: unknown) => void;
  /** Optional Host capability (desktop): a git worktree per second-and-later Worker. Absent: Workers share the Space directory. */
  readonly worktrees?: () => HostWorktreePort | undefined;
  /** One-line log for a normal fallback (no Host worktree capability, or git refused); never an error. */
  readonly onNote?: (message: string) => void;
  /** 桌面主进程给的服务器端口（查连接状态和能力、把文件发到服务器）；每次用的时候才取。没有时服务器 Agent 加不进 Space。 */
  readonly servers?: () => SpaceServerPort | undefined;
}
/** Permission a Space starts with, and the one an un-upgraded Space is upgraded to (design spec 3.1 / 3.4). */
const DEFAULT_MEMBER_PERMISSION: PermissionMode = "auto-review";
const PERMISSION_MODES: readonly PermissionMode[] = ["default", "auto-review", "full-access"];
/** `viewed`: sessionId -> the last finished Run the user has looked at (persisted in `viewed.json`). */
type State = {
  record: StoredSpace;
  readonly log: SpaceMessages;
  /** 交付记录（`deliveries.jsonl`）：库的数据来源。 */
  readonly deliveries: SpaceDeliveries;
  version: number;
  readonly viewed: Map<string, string>;
  readonly results: Map<string, string>;
};
export class SpaceManager implements SpaceService {
  readonly #states = new Map<string, State>();
  readonly #bySession = new Map<string, { spaceId: string; agentId?: string }>();
  readonly #contexts = new Map<string, SpaceSessionContext>();
  readonly #agents = new Map<string, AgentRecord>();
  /** 刚被名册删掉、还没写进 `removedMembers` 的局部 Agent：名册监听先删 `#agents` 再调 `removeMember`，名字要在这之前留下。 */
  readonly #departed = new Map<string, AgentRecord>();
  readonly #listeners = new Map<string, Set<(change: SpaceChange) => void>>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #relays = new Map<string, Array<() => void>>();
  readonly #deleting = new Map<string, Promise<void>>();
  readonly #archiving = new Map<string, Promise<SpaceRecord>>();
  readonly #holds = new Map<string, () => void>();
  readonly #memberStates = new Map<string, SpaceMemberState>();
  /** Pending approval requests per session, from the session facts; summed into `awaitingDecision`. */
  readonly #approvalCounts = new Map<string, number>();
  /** Pending subscription proposal ids per Space, kept current by a relay from the subscription service. */
  readonly #proposals = new Map<string, Set<string>>();
  readonly #proposalRelays = new Map<string, () => void>();
  readonly #proposalLoads = new Map<string, Promise<void>>();
  readonly #viewedWrites = new Map<string, Promise<void>>();
  readonly #allListeners = new Set<(change: SpaceListChange) => void>();
  readonly #lastSummary = new Map<string, string>();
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
        const gone = this.#agents.get(change.agentId);
        if (gone) this.#departed.set(change.agentId, gone);
        this.#agents.delete(change.agentId);
        // 服务器被移除：成员留着（状态「服务器已移除」），只能由用户移出；别的 Agent 被删就连成员一起移出。
        if (hostIdOfServerAgent(change.agentId) === null)
          for (const state of this.#states.values())
            if (state.record.members.some((m) => m.agentId === change.agentId))
              void this.removeMember(state.record.id, change.agentId).catch((error) => this.options.onError?.(error));
      } else {
        this.#agents.set(change.agent.id, change.agent);
        if (change.type === "promoted") this.#clearKeep(change.agent.id);
        // 服务器后来去掉了模型：开着的成员变成手，下一轮不再跑。
        if (change.type === "updated" && change.agent.server && change.agent.model === null)
          this.#serverLostModel(change.agent.id);
        if (change.agent.server) this.#syncServerName(change.agent);
      }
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
      const log = new SpaceMessages(this.options.dataRoot, record.id, this.options.getText, this.options.textsForSession);
      await log.open();
      const deliveries = new SpaceDeliveries(this.options.dataRoot, record.id);
      await deliveries.open();
      const state: State = { record, log, deliveries, version: 0, viewed: await loadViewed(this.options.dataRoot, record.id),
        results: await loadViewed(this.options.dataRoot, record.id, "results.json") };
      for (const id of this.#sessionIds(record)) {
        const run = state.results.get(id);
        if (run && state.viewed.get(id) !== run) this.#memberStates.set(id, { status: "has-result" });
      }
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
    for (const state of this.#states.values()) {
      // Before the archived skip: an archived Space gets its one-time pass too (the marker makes it a no-op afterwards).
      await this.#backfill(state).catch((error) => this.options.onError?.(error));
      if (state.record.state === "archived") {
        // Held sessions refuse a mode switch; an archived Space is upgraded when it is restored.
        for (const id of this.#sessionIds(state.record)) this.#hold(id);
        continue;
      }
      // Missing `memberPermission` marks a Space that was never upgraded. A failed upgrade only costs a retry on the next start.
      await this.#mutate(state.record.id, (current) => this.#upgradePermission(current)).catch((error) =>
        this.options.onError?.(error),
      );
    }
  }
  /** Runtime finds candidates. Only Space knows how to notify the coordinator. */
  async recoverMember(session: Parameters<SpaceRuntimePort["prepare"]>[0]): Promise<void> {
    const id = session.header.sessionId;
    const state = session.header.space && this.#states.get(session.header.space.spaceId);
    if (!state || state.record.state === "archived" || !this.#sessionIds(state.record).includes(id)) return;
    const facts = sessionFacts(session);
    if (facts.running) await this.#notify(id, { ...facts.running, outcome: "interrupted", reply: facts.reply });
    else if (facts.finished?.outcome === "interrupted") await this.#notify(id, facts.finished);
    await this.#prepare(state, id, session);
    await this.sessionChanged(id);
  }
  async list(): Promise<SpaceSummary[]> {
    await this.ready();
    const states = [...this.#states.values()];
    await Promise.all(states.map((s) => this.#trackProposals(s)));
    return states.map((s) => this.#summary(s));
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
    assertWorkDirInput(input.workDir);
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
      memberPermission: DEFAULT_MEMBER_PERMISSION,
    });
    const created: string[] = [];
    const undo: Array<() => Promise<void>> = [];
    let log: SpaceMessages | undefined;
    let deliveries: SpaceDeliveries | undefined;
    try {
      const coordinator = await runtime.create(draft.workDir, { space: { spaceId: id, role: "coordinator" } });
      created.push(coordinator);
      if (input.coordinatorModel) await runtime.prepare(await runtime.open(coordinator), input.coordinatorModel);
      // A failed switch fails the whole create: the catch below retires every session made so far.
      await runtime.setPermissionMode(coordinator, DEFAULT_MEMBER_PERMISSION);
      const members: SpaceMember[] = [];
      for (const agent of agents) {
        const serverMode = this.#serverModeFor(agent);
        const worker = await this.#createWorker(
          id,
          draft.workDir,
          agent.id,
          // 服务器成员不占工作目录，也不建工作树：只数本机成员。
          members.filter((m) => m.location === "local").length === 0,
          DEFAULT_MEMBER_PERMISSION,
          serverMode !== undefined,
        );
        undo.push(worker.undo);
        created.push(worker.sessionId);
        members.push({
          agentId: agent.id,
          sessionId: worker.sessionId,
          addedBy: "user" as const,
          location: serverMode ? ("server" as const) : ("local" as const),
          ...(serverMode ? { serverMode, displayName: agent.name } : {}),
          joinedAt: new Date().toISOString(),
          ...(worker.worktree ? { worktree: worker.worktree } : {}),
        });
      }
      const record = freezeSpace({ ...draft, coordinator: { ...draft.coordinator, sessionId: coordinator }, members });
      await writeSpace(this.options.dataRoot, record);
      log = new SpaceMessages(this.options.dataRoot, id, this.options.getText, this.options.textsForSession);
      await log.open();
      deliveries = new SpaceDeliveries(this.options.dataRoot, id);
      await deliveries.open();
      // A new Space has no history to read back: mark it done so the next start does not replay its sessions.
      await deliveries.markBackfilled();
      const state: State = { record, log, deliveries, version: 0, viewed: new Map(), results: new Map() };
      this.#states.set(id, state);
      this.#refresh(state);
      this.#emit(id, { type: "space-changed", space: record });
      this.#emitSummary(state, "added");
      void this.#trackProposals(state);
      return this.#detail(state);
    } catch (error) {
      const cleanup = await Promise.allSettled([
        ...(log ? [log.close()] : []),
        ...(deliveries ? [deliveries.close()] : []),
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
      // memberPermission is not a plain field: it also switches every session, so it never falls into `...fields`.
      const { coordinatorModel, workDir, memberPermission, ...fields } = patch;
      assertWorkDirInput(workDir);
      if (memberPermission !== undefined && !PERMISSION_MODES.includes(memberPermission))
        throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid member permission: ${String(memberPermission)}`);
      const record = freezeSpace({
        ...state.record,
        ...fields,
        ...(workDir !== undefined ? { workDir: workDir ?? undefined } : {}),
        ...(memberPermission !== undefined ? { memberPermission } : {}),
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
      if (coordinatorModel !== undefined) {
        const runtime = this.options.runtime();
        await runtime.prepare(await runtime.open(record.coordinator.sessionId), coordinatorModel);
      }
      // The record is already saved; a session that cannot switch is logged and skipped, never fails the update.
      if (memberPermission !== undefined) await this.#applyPermission(this.#sessionIds(record), memberPermission);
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
      // 服务器 Agent：先问服务器支不支持当成员，旧服务器在这里拦住，不建会话。
      const serverMode = this.#serverModeFor(agent);
      let sessionId: string | undefined;
      let undoWorktree: (() => Promise<void>) | undefined;
      try {
        if ("create" in input) {
          await createAgentConfig(this.options.dataRoot, agent.id, input.create.guidance);
        }
        const worker = await this.#createWorker(
          id,
          state.record.workDir,
          agent.id,
          state.record.members.filter((m) => m.location === "local").length === 0,
          state.record.memberPermission ?? DEFAULT_MEMBER_PERMISSION,
          serverMode !== undefined,
        );
        sessionId = worker.sessionId;
        undoWorktree = worker.undo;
        const member: SpaceMember = {
          agentId: agent.id,
          sessionId,
          addedBy: input.addedBy,
          location: serverMode ? ("server" as const) : ("local" as const),
          ...(serverMode ? { serverMode, displayName: agent.name } : {}),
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
        }
        throw error;
      }
    });
  }
  async removeMember(id: string, agentId: string): Promise<void> {
    const member = await this.#mutate(id, async (state) => {
      const member = state.record.members.find((m) => m.agentId === agentId);
      if (!member) return undefined;
      // Last look at the session before it is retired: files it handed over but the Space has not recorded yet.
      await this.options
        .runtime()
        .open(member.sessionId)
        .then((session) => this.#drainDeliveries(state, member.sessionId, agentId, sessionFacts(session)))
        .catch((error) => this.options.onError?.(error));
      // Keep a name and avatar: a removed local Agent disappears from the roster, but stats and the library still name it.
      const who = this.#agents.get(agentId) ?? this.#departed.get(agentId);
      const removed: SpaceRemovedMember = {
        agentId,
        sessionId: member.sessionId,
        name: who?.name ?? agentId,
        avatar: who?.avatar ?? 0,
        removedAt: new Date().toISOString(),
      };
      await this.#save(
        state,
        freezeSpace({
          ...state.record,
          removedMembers: [...(state.record.removedMembers ?? []).filter((r) => r.agentId !== agentId), removed],
          members: state.record.members.filter((m) => m.agentId !== agentId),
          keepSuggested: (state.record.keepSuggested ?? []).filter((id) => id !== agentId),
          keepDismissed: (state.record.keepDismissed ?? []).filter((id) => id !== agentId),
        }),
      );
      this.#hold(member.sessionId);
      this.#bySession.delete(member.sessionId);
      this.#approvalCounts.delete(member.sessionId);
      state.viewed.delete(member.sessionId);
      state.results.delete(member.sessionId);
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
    this.#departed.delete(agentId);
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
        if (!this.#serverHeld(state.record, sessionId))
          await this.options
            .runtime()
            .wakePendingSessions([sessionId], { resumePaused: true, prepare: (s) => this.#prepare(state, sessionId, s) });
      }
      // Sessions are released now, so an old Space that was archived before the upgrade gets it here.
      await this.#upgradePermission(state).catch((error) => this.options.onError?.(error));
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
      await state.deliveries.close();
      await rm(homePath(this.options.dataRoot, "spaces", id), { recursive: true, force: true });
      this.#states.delete(id);
      for (const sessionId of this.#sessionIds(state.record)) {
        this.#bySession.delete(sessionId);
        this.#contexts.delete(sessionId);
        this.#approvalCounts.delete(sessionId);
        this.#clearTimer(sessionId);
      }
      this.#disconnect(id);
      this.#listeners.delete(id);
      this.#proposalRelays.get(id)?.();
      this.#proposalRelays.delete(id);
      this.#proposalLoads.delete(id);
      this.#proposals.delete(id);
      this.#lastSummary.delete(id);
      for (const listener of this.#allListeners) this.#callAll(listener, { type: "removed", id });
    });
  }
  async messages(id: string, query?: Parameters<SpaceService["messages"]>[1]) {
    return (await this.#state(id)).log.page(query);
  }
  /**
   * 库：交付记录按绝对路径合并（最近一次交付的人和时间），再逐个看文件还在不在。
   * 读的是内存里的合并结果加 N 次 `stat`（N = 交付过的不同文件数，分批 32 个并发），不读会话日志。
   */
  async library(id: string): Promise<SpaceLibraryEntry[]> {
    const state = await this.#state(id);
    const entries = state.deliveries.entries();
    const result: SpaceLibraryEntry[] = [];
    for (let from = 0; from < entries.length; from += 32)
      result.push(
        ...(await Promise.all(
          entries.slice(from, from + 32).map(async (entry): Promise<SpaceLibraryEntry> => {
            const exists = await stat(entry.path).then(
              (info) => info.isFile(),
              () => false,
            );
            return {
              path: entry.path,
              name: basename(entry.path),
              deliveredAt: entry.at,
              deliveredBy: this.#deliverer(state, entry.agentId),
              sessionId: entry.sessionId,
              exists,
              ...(entry.from ? { from: entry.from } : {}),
            };
          }),
        )),
      );
    return result;
  }
  /** Record a command delivery through the same append-only library as the present tool. */
  async recordDelivery(input: { sessionId: string; path: string; description?: string }): Promise<{ deliveryId: string; path: string }> {
    await this.ready();
    const context = this.sessionContext(input.sessionId);
    if (!context) throw new SpaceServiceError("NOT_MEMBER", "这条会话不是 Space 成员。");
    return this.#mutate(context.spaceId, async state => {
      this.#active(state);
      if (!this.#sessionIds(state.record).includes(input.sessionId)) throw new SpaceServiceError("NOT_MEMBER", "这条会话不是 Space 成员。");
      if (typeof input.path !== "string" || !input.path.trim()) throw new SpaceServiceError("INVALID_ARGUMENT", "请指定交付文件。");
      const session = await this.options.runtime().open(input.sessionId);
      const facts = sessionFacts(session);
      const path = resolve(facts.workspaceRoot || state.record.workDir || this.options.defaultWorkDir || process.cwd(), input.path);
      try { if (!(await stat(path)).isFile()) throw new Error("Not a file"); }
      catch { throw new SpaceServiceError("NOT_FOUND", `文件不存在：${path}`); }
      const deliveryId = randomUUID();
      await state.deliveries.record(input.sessionId, context.self.agentId, [{ path, callId: deliveryId, at: new Date().toISOString() }]);
      return { deliveryId, path };
    });
  }
  /** 某个 Agent 现在叫什么、还在不在 Space 里；没有 agentId 的是协调 Agent。已移出的用移出时留下的快照。 */
  #deliverer(state: State, agentId: string | undefined): SpaceLibraryEntry["deliveredBy"] {
    if (!agentId) return { role: "coordinator", name: "协调 Agent", removed: false };
    const member = state.record.members.some((m) => m.agentId === agentId);
    const name =
      this.#agents.get(agentId)?.name ??
      state.record.removedMembers?.find((r) => r.agentId === agentId)?.name ??
      this.#departed.get(agentId)?.name ??
      agentId;
    return { role: "member", agentId, name, removed: !member };
  }
  /** 消息往来的方向计数（统计标签用）；读内存里的累加值。 */
  async messageStats(id: string): Promise<SpaceStatsMessages> {
    return (await this.#state(id)).log.counts();
  }
  /** 把会话新看到的 `present` 交付写进这个 Space 的交付记录；写失败放回去，下次再试。 */
  async #drainDeliveries(state: State, sessionId: string, agentId: string | undefined, facts: SessionFacts): Promise<void> {
    if (!facts.deliveries.length) return;
    const batch = facts.deliveries.splice(0);
    try {
      await state.deliveries.record(sessionId, agentId, batch);
    } catch (error) {
      facts.deliveries.unshift(...batch);
      throw error;
    }
  }
  /**
   * 老 Space 的交付记录补一次：把每个会话以前的 `present` 结果读出来写进去。
   * 只在记录里没有「补过」标记时做；做完写标记，之后每次启动都是空操作。新建的 Space 创建时就写了标记。
   * 已移出成员的会话（记录里只有 `removedMembers`）也读；更早移出的没留下会话号，补不回。
   */
  async #backfill(state: State): Promise<void> {
    if (state.deliveries.backfilled) return;
    const runtime = this.options.runtime();
    const sessions: Array<{ sessionId: string; agentId?: string }> = [
      { sessionId: state.record.coordinator.sessionId },
      ...state.record.members.map((m) => ({ sessionId: m.sessionId, agentId: m.agentId })),
      ...(state.record.removedMembers ?? []).map((r) => ({ sessionId: r.sessionId, agentId: r.agentId })),
    ];
    for (const { sessionId, agentId } of sessions) {
      // perf-allow: one-time per Space (guarded by the `backfilled` marker), cold path at start: `open` + `sessionFacts` replay the whole journal once to collect old `present` results.
      const session = await runtime.open(sessionId).catch((error) => {
        this.options.onError?.(error);
        return undefined;
      });
      if (session) await this.#drainDeliveries(state, sessionId, agentId, sessionFacts(session));
    }
    await state.deliveries.markBackfilled();
  }
  deliver(request: SpaceDeliverRequest) {
    return this.#deliver(request);
  }
  #deliver(request: SpaceDeliverRequest, stableId?: string) {
    return this.#mutate(request.spaceId, async (state) => {
      this.#active(state);
      // 手不收信：先于任何写入拒绝，派活的任务也就不会留在看板上。
      if (request.kind === "agent")
        for (const party of request.to) {
          const member = party.kind === "agent" ? state.record.members.find((m) => m.agentId === party.agentId) : undefined;
          if (member?.location === "server" && member.serverMode === "hand")
            throw new SpaceServiceError(
              "SERVER_IS_HAND",
              this.#t("serverIsHand", { name: this.#agents.get(member.agentId)?.name ?? member.agentId }),
            );
        }
      const runtime = this.options.runtime();
      return state.log.deliver(
        state.record,
        request,
        {
          ...runtime,
          // 服务器连不上的成员：信留在信箱里，不叫醒；连回来时 `wakeServerMembers` 再叫。
          wakeSession: (id, opts) =>
            this.#serverHeld(state.record, id)
              ? Promise.resolve()
              : runtime.wakeSession(id, { ...opts, prepare: (s) => this.#prepare(state, id, s) }),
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
      if (state.record.keepSuggested?.includes(agentId) || state.record.keepDismissed?.includes(agentId)) return false;
      await this.#save(
        state,
        freezeSpace({ ...state.record, keepSuggested: [...(state.record.keepSuggested ?? []), agentId] }),
      );
      this.#emit(id, { type: "keep-suggested", agentId });
      return true;
    });
  }
  dismissKeep(id: string, agentId: string): Promise<void> {
    return this.#mutate(id, async (state) => {
      this.#active(state);
      if (!state.record.keepSuggested?.includes(agentId)) return;
      await this.#save(
        state,
        freezeSpace({
          ...state.record,
          keepSuggested: state.record.keepSuggested.filter((x) => x !== agentId),
          keepDismissed: [...(state.record.keepDismissed ?? []), agentId],
        }),
      );
    });
  }
  /** An Agent was kept (promoted): its "keep" cards in every Space are done. Fire and forget; the roster listener cannot wait. */
  #clearKeep(agentId: string): void {
    for (const state of this.#states.values()) {
      if (!state.record.keepSuggested?.includes(agentId)) continue;
      void this.#mutate(state.record.id, (current) =>
        this.#save(
          current,
          freezeSpace({
            ...current.record,
            keepSuggested: (current.record.keepSuggested ?? []).filter((x) => x !== agentId),
          }),
        ),
      ).catch((error) => this.options.onError?.(error));
    }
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
  observeAll(listener: (change: SpaceListChange) => void): () => void {
    // A new first listener gets whatever changes next; the de-duplication baseline of an earlier listener must not hide it.
    if (!this.#allListeners.size) this.#lastSummary.clear();
    this.#allListeners.add(listener);
    void this.ready()
      .then(() => Promise.all([...this.#states.values()].map((s) => this.#trackProposals(s))))
      .catch((e) => this.options.onError?.(e));
    return () => {
      this.#allListeners.delete(listener);
    };
  }
  /** The user opened this session's tab: its latest finished Run counts as seen, so "has result" goes back to idle. */
  markViewed(id: string): void {
    void this.#markViewed(id).catch((e) => this.options.onError?.(e));
  }
  async #markViewed(id: string): Promise<void> {
    const ref = this.#bySession.get(id),
      state = ref && this.#states.get(ref.spaceId);
    if (!state) return;
    const finished = sessionFacts(await this.options.runtime().open(id)).finished;
    if (finished && state.viewed.get(id) !== finished.id) {
      state.viewed.set(id, finished.id);
      this.#persistViewed(state);
    }
    await this.sessionChanged(id);
  }
  #persistViewed(state: State, results = false): void {
    const id = state.record.id;
    const write = (this.#viewedWrites.get(id) ?? Promise.resolve()).then(async () => {
      // A deleted Space must not get its directory back from a queued write.
      if (this.#states.get(id) !== state) return;
      if (results) await writeViewed(this.options.dataRoot, id, state.results, "results.json");
      else await writeViewed(this.options.dataRoot, id, state.viewed);
    });
    const settled = write.catch((error) => this.options.onError?.(error));
    this.#viewedWrites.set(id, settled);
  }
  async sessionChanged(id: string): Promise<void> {
    if (this.#closed) return;
    const ref = this.#bySession.get(id);
    if (!ref) return;
    const state = this.#states.get(ref.spaceId);
    if (!state) return;
    const session = await this.options.runtime().open(id),
      facts = sessionFacts(session);
    // Proportional to the `present` results seen since the last call; a Space deleted meanwhile has nothing to write to.
    await this.#drainDeliveries(state, id, ref.agentId, facts).catch((error) => {
      if (this.#states.get(ref.spaceId) === state) this.options.onError?.(error);
    });
    while (state.record.state === "active" && facts.notifications.length) {
      // Keep all completions until acknowledged: two quick Runs may finish before an async observer opens the Session.
      const finished = facts.notifications[0];
      if (ref.agentId) await this.#notify(id, finished);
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
                : facts.finished?.outcome === "done" && state.viewed.get(id) !== facts.finished.id
                  ? { status: "has-result" }
                  : { status: "idle" };
    const completed = facts.finished?.outcome === "done" ? facts.finished.id : undefined;
    if (completed !== state.results.get(id)) {
      if (completed) state.results.set(id, completed);
      else state.results.delete(id);
      this.#persistViewed(state, true);
      await this.#viewedWrites.get(state.record.id);
    }
    const old = this.#memberStates.get(id);
    this.#memberStates.set(id, status);
    this.#approvalCounts.set(id, status.status === "halted" ? 0 : facts.approvals.size);
    this.#emitSummary(state, "updated", false);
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
    permission: PermissionMode,
    server = false,
  ): Promise<{ sessionId: string; worktree?: SpaceMemberWorktree; undo: () => Promise<void> }> {
    const ownership = { agentId, space: { spaceId, role: "worker" as const } };
    const runtime = this.options.runtime();
    const nothing = async () => {};
    // Every Worker session gets the Space permission right after it exists. A failed switch retires that session and rethrows,
    // so the caller treats it like a failed create (the worktree branch below also removes its worktree).
    const create = async (cwd: string | undefined, worktree?: SessionWorktreeContext): Promise<string> => {
      const sessionId = worktree ? await runtime.create(cwd, ownership, worktree) : await runtime.create(cwd, ownership);
      try {
        await runtime.setPermissionMode(sessionId, permission);
      } catch (error) {
        await this.#retire(sessionId).catch((e) => this.options.onError?.(e));
        throw error;
      }
      return sessionId;
    };
    // 服务器成员只在电脑上放一条记录会话，不建工作树：它的工作目录在服务器上。
    if (server || first || !workDir) return { sessionId: await create(workDir), undo: nothing };
    const port = this.options.worktrees?.();
    if (!port) {
      this.options.onNote?.(
        `Space ${spaceId}: this Host has no worktree capability; Worker ${agentId} shares ${workDir}.`,
      );
      return { sessionId: await create(workDir), undo: nothing };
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
      return { sessionId: await create(workDir), undo: nothing };
    }
    const undo = () => port.remove(result.worktree);
    try {
      const sessionId = await create(result.workspaceRoot, result.worktree);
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
  /** Switch each session; returns the ids that failed (logged, never thrown). Same mode is a no-op in the application. */
  async #applyPermission(sessionIds: readonly string[], mode: PermissionMode): Promise<string[]> {
    const failed: string[] = [];
    for (const sessionId of sessionIds) {
      try {
        await this.options.runtime().setPermissionMode(sessionId, mode);
      } catch (error) {
        failed.push(sessionId);
        this.options.onError?.(error);
      }
    }
    return failed;
  }
  /**
   * One-time upgrade of an active Space that has no `memberPermission`: every session goes to the default and only then is the
   * field written, so a partial failure leaves the marker missing and the next start tries again. Run inside the Space queue.
   */
  async #upgradePermission(state: State): Promise<void> {
    if (state.record.state !== "active" || state.record.memberPermission !== undefined) return;
    const failed = await this.#applyPermission(this.#sessionIds(state.record), DEFAULT_MEMBER_PERMISSION);
    if (failed.length) return;
    await this.#save(state, freezeSpace({ ...state.record, memberPermission: DEFAULT_MEMBER_PERMISSION }));
  }
  async #prepare(state: State, id: string, session: Parameters<SpaceRuntimePort["prepare"]>[0]): Promise<void> {
    const member = state.record.members.find((m) => m.sessionId === id);
    const owner = member?.agentId;
    if (owner && !(await this.options.roster.get(owner)))
      throw new SpaceServiceError("NOT_FOUND", `Agent ${owner} no longer exists.`);
    if (session.header.sessionId !== id) throw new Error("Space session mismatch");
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
        // 服务器已移除：名册里没了，名字用刚才留下的（重启后只剩 id）。
        const a = this.#agents.get(m.agentId) ?? (m.location === "server" ? this.#departed.get(m.agentId) : undefined);
        return {
          ...m,
          name: a?.name ?? m.displayName ?? m.agentId,
          description: a?.description ?? "",
          avatar: a?.avatar ?? 0,
          local: m.location === "server" ? false : a?.scope !== "global",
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
    this.#emitSummary(state, "updated");
  }
  /** 服务器成员现在不该被叫醒：它是手，或者服务器连不上。本机成员和协调 Agent 永远不是。 */
  #serverHeld(record: SpaceRecord, sessionId: string): boolean {
    const member = record.members.find((m) => m.sessionId === sessionId);
    if (member?.location !== "server") return false;
    if (member.serverMode === "hand") return true;
    const hostId = hostIdOfServerAgent(member.agentId);
    return hostId === null || this.options.servers?.()?.status(hostId)?.state !== "connected";
  }
  /**
   * 加服务器 Agent 进 Space 前问服务器：没有这台服务器或没有端口拦住；旧服务器（`host.describe` 的能力里没有 `spaceMember`）拦住。
   * 返回成员的初始状态：模型已配是 `agent`，没配是 `hand`；不是服务器 Agent 返回 undefined。
   */
  #serverModeFor(agent: AgentRecord): "agent" | "hand" | undefined {
    if (!agent.server) return undefined;
    const status = this.options.servers?.()?.status(agent.server.hostId);
    if (!status) throw new SpaceServiceError("NOT_FOUND", this.#t("serverUnavailable", { name: agent.name }));
    if (!status.spaceMember) throw new SpaceServiceError("SERVER_TOO_OLD", this.#t("serverTooOld"));
    return agent.model ? "agent" : "hand";
  }
  /** 用户在 Space 设置 › 成员里切服务器成员的开关。协调 Agent 没有这个入口。下一轮生效：正在跑的这一轮不受影响。 */
  setServerMode(id: string, agentId: string, mode: "agent" | "hand"): Promise<void> {
    if (mode !== "agent" && mode !== "hand") throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid server mode: ${String(mode)}`);
    return this.#mutate(id, async (state) => {
      this.#active(state);
      await this.#setMode(state, agentId, mode);
    });
  }
  /** 在 Space 的写队列里调用。 */
  async #setMode(state: State, agentId: string, mode: "agent" | "hand"): Promise<void> {
    const member = state.record.members.find((m) => m.agentId === agentId);
    const name = this.#agents.get(agentId)?.name ?? agentId;
    if (!member || member.location !== "server")
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverMemberOnly", { name }));
    if (member.serverMode === mode) return;
    if (mode === "agent" && !this.#agents.get(agentId)?.model)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverNoModel", { name }));
    await this.#save(
      state,
      freezeSpace({
        ...state.record,
        members: state.record.members.map((m) => (m.agentId === agentId ? { ...m, serverMode: mode } : m)),
      }),
    );
    this.#emit(state.record.id, { type: "members-changed", members: this.#detail(state).members });
    // 刚打开：它信箱里已有的信现在叫醒它。
    if (mode === "agent" && !this.#serverHeld(state.record, member.sessionId))
      await this.options
        .runtime()
        .wakePendingSessions([member.sessionId], {
          resumePaused: true,
          prepare: (s) => this.#prepare(state, member.sessionId, s),
        });
  }
  /** 服务器去掉了模型：它在每个 Space 里开着的成员变成手。名册监听调用，不等结果。 */
  /** 服务器 Agent 改名：成员记录里存的显示名跟着改（服务器移除后名字靠它）。 */
  #syncServerName(agent: AgentRecord): void {
    for (const state of this.#states.values())
      if (state.record.members.some((m) => m.agentId === agent.id && m.location === "server" && m.displayName !== agent.name))
        void this.#mutate(state.record.id, async (current) => {
          if (!current.record.members.some((m) => m.agentId === agent.id && m.location === "server" && m.displayName !== agent.name)) return;
          await this.#save(
            current,
            freezeSpace({
              ...current.record,
              members: current.record.members.map((m) => (m.agentId === agent.id && m.location === "server" ? { ...m, displayName: agent.name } : m)),
            }),
          );
        }).catch((error) => this.options.onError?.(error));
  }
  #serverLostModel(agentId: string): void {
    for (const state of this.#states.values())
      if (state.record.members.some((m) => m.agentId === agentId && m.serverMode === "agent"))
        void this.#mutate(state.record.id, (current) => this.#setMode(current, agentId, "hand")).catch((error) =>
          this.options.onError?.(error),
        );
  }
  /** 派活前先问一声：这个成员收不收信（手不收）。不收就抛 `SERVER_IS_HAND`，派活不会在看板上留下任务。读内存。 */
  assertCanReceive(spaceId: string, agentId: string): void {
    const member = this.#states.get(spaceId)?.record.members.find((m) => m.agentId === agentId);
    if (member?.location === "server" && member.serverMode === "hand")
      throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverIsHand", { name: this.#agents.get(agentId)?.name ?? agentId }));
  }
  /** 一个 Space 里开着的服务器成员（Worker Agent 状态）；协调 Agent 的 `send_file` 只在有这样的成员时可见。读内存。 */
  openServerMembers(spaceId: string): ReadonlyArray<{ readonly agentId: string; readonly name: string }> {
    const state = this.#states.get(spaceId);
    if (!state || state.record.state !== "active") return [];
    return state.record.members
      .filter((m) => m.location === "server" && m.serverMode === "agent")
      .map((m) => ({ agentId: m.agentId, name: this.#agents.get(m.agentId)?.name ?? m.agentId }));
  }
  /**
   * 服务器连回来了：叫醒信箱里有信的服务器成员（开着的）。桌面主进程在连接恢复时调。
   * 返回检查了几个成员；没信的成员 `wakePendingSessions` 自己什么都不做。
   */
  async wakeServerMembers(hostId: string): Promise<number> {
    await this.ready();
    let checked = 0;
    for (const state of this.#states.values()) {
      if (state.record.state !== "active") continue;
      for (const member of state.record.members) {
        if (member.location !== "server" || member.serverMode !== "agent" || hostIdOfServerAgent(member.agentId) !== hostId) continue;
        checked += 1;
        try {
          await this.options.runtime().wakePendingSessions([member.sessionId], {
            resumePaused: true,
            prepare: (s) => this.#prepare(state, member.sessionId, s),
          });
        } catch (error) {
          this.options.onError?.(error);
        }
      }
    }
    return checked;
  }
  /**
   * 收服务器发来的文件：写进 `spaces/<id>/received/<服务器名>/`，重名在扩展名前加 ` (2)`，校验大小和 sha256，
   * 在库里记一条交付（发送者是这个成员，`from` 是服务器）。名字、Space、服务器都从成员会话认出来。
   */
  async receiveServerFile(input: SpaceReceiveFileInput): Promise<{ path: string; deliveryId: string }> {
    await this.ready();
    const ref = this.#bySession.get(input.sessionId);
    if (!ref?.agentId) throw new SpaceServiceError("NOT_MEMBER", this.#t("serverMemberOnly", { name: input.sessionId }));
    return this.#mutate(ref.spaceId, async (state) => {
      this.#active(state);
      const member = state.record.members.find((m) => m.sessionId === input.sessionId);
      const hostId = member ? hostIdOfServerAgent(member.agentId) : null;
      const name = member ? (this.#agents.get(member.agentId)?.name ?? member.agentId) : input.sessionId;
      if (!member || member.location !== "server" || hostId === null)
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverMemberOnly", { name }));
      if (member.serverMode !== "agent") throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverMemberClosed", { name }));
      if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > HOST_LIMITS.fileBytes)
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileTooLarge", { limit: String(HOST_LIMITS.fileBytes / 1024 / 1024), path: input.name }));
      const dir = join(homePath(this.options.dataRoot, "spaces", state.record.id), "received", safeSegment(name, hostId));
      await mkdir(dir, { recursive: true });
      const staging = join(dir, `.${randomUUID()}.part`);
      const hash = createHash("sha256");
      let bytes = 0;
      const handle = await open(staging, "wx", 0o600);
      try {
        for await (const chunk of input.chunks) {
          bytes += chunk.byteLength;
          if (bytes > input.size) break;
          hash.update(chunk);
          await handle.write(chunk);
        }
      } finally {
        await handle.close();
      }
      if (bytes !== input.size || hash.digest("hex") !== input.sha256.toLowerCase()) {
        await rm(staging, { force: true });
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileCorrupt"));
      }
      try {
        const path = await claimName(staging, dir, safeSegment(input.name, "file"));
        const deliveryId = randomUUID();
        await state.deliveries.record(input.sessionId, member.agentId, [{ path, callId: deliveryId, at: new Date().toISOString() }], { hostId });
        return { path, deliveryId };
      } finally {
        await rm(staging, { force: true });
      }
    });
  }
  /**
   * 协调 Agent 的 `send_file`：电脑上 Space 工作目录或库里的普通文件发给 Space 里开着的服务器成员。
   * 路径检查（真实路径、不跟符号链接、普通文件、20 MiB）在这里做，传输交给桌面主进程的端口。返回文件在服务器上的路径。
   */
  async sendFileToServer(input: SpaceSendFileToServerInput): Promise<{ path: string; size: number }> {
    await this.ready();
    const ref = this.#bySession.get(input.sessionId);
    if (!ref || ref.agentId) throw new SpaceServiceError("NOT_MEMBER", this.#t("serverMemberOnly", { name: input.sessionId }));
    const state = this.#states.get(ref.spaceId);
    if (!state) throw new SpaceServiceError("NOT_FOUND", this.#t("spaceNotFound", { id: ref.spaceId }));
    this.#active(state);
    const matches = state.record.members.filter((m) => m.agentId === input.to || this.#agents.get(m.agentId)?.name === input.to);
    const member = matches.length === 1 ? matches[0] : undefined;
    const name = member ? (this.#agents.get(member.agentId)?.name ?? member.agentId) : input.to;
    const hostId = member ? hostIdOfServerAgent(member.agentId) : null;
    if (!member || member.location !== "server" || hostId === null)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverMemberOnly", { name }));
    if (member.serverMode !== "agent") throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverMemberClosed", { name }));
    const port = this.options.servers?.();
    if (port?.status(hostId)?.state !== "connected")
      throw new SpaceServiceError("DELIVERY_FAILED", this.#t("serverOffline", { name }));
    const { path: filePath, size } = await this.#sendableFile(state, input.path);
    const placed = await port.sendFile({
      hostId,
      spaceId: state.record.id,
      spaceName: state.record.name,
      memberSessionId: member.sessionId,
      filePath,
      name: basename(filePath),
      ...(input.description ? { description: input.description } : {}),
    });
    // 字节数是这里 lstat 量出来的，端口只回服务器上的路径；带上它，工具卡片才能显示「· 2 KB」。
    return { path: placed.path, size };
  }
  /** 工作目录或库（交付记录、`received/`）里的普通文件：真实路径在范围内，路径本身不是符号链接，大小不超限。返回真实路径和字节数。 */
  async #sendableFile(state: State, input: string): Promise<{ path: string; size: number }> {
    const denied = () => new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileNotAllowed", { path: input }));
    if (typeof input !== "string" || !input.trim()) throw denied();
    const base = state.record.workDir ?? this.options.defaultWorkDir ?? process.cwd();
    const target = resolve(base, input);
    const info = await lstat(target).catch(() => undefined);
    if (!info?.isFile()) throw denied();
    const real = await realpath(target);
    const roots = [base, join(homePath(this.options.dataRoot, "spaces", state.record.id), "received")];
    let allowed = false;
    for (const root of roots) {
      const realRoot = await realpath(root).catch(() => undefined);
      if (realRoot && (real === realRoot || real.startsWith(realRoot + sep))) allowed = true;
    }
    if (!allowed)
      for (const entry of state.deliveries.entries())
        if (entry.path === target || (await realpath(entry.path).catch(() => undefined)) === real) allowed = true;
    if (!allowed) throw denied();
    if (info.size > HOST_LIMITS.fileBytes)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileTooLarge", { limit: String(HOST_LIMITS.fileBytes / 1024 / 1024), path: input }));
    return { path: real, size: info.size };
  }
  /** What the left rail shows for one Space. `awaitingDecision` only counts things the user can still act on, so an archived Space is 0. */
  #summary(state: State): SpaceSummary {
    const record = state.record;
    let awaitingDecision = 0;
    if (record.state === "active") {
      for (const sessionId of this.#sessionIds(record)) awaitingDecision += this.#approvalCounts.get(sessionId) ?? 0;
      awaitingDecision += this.#pendingKeep(record).length + (this.#proposals.get(record.id)?.size ?? 0);
    }
    const workDir = record.workDir ?? this.options.defaultWorkDir;
    return {
      id: record.id,
      name: record.name,
      avatar: record.avatar,
      state: record.state,
      memberCount: record.members.length,
      awaitingDecision,
      ...(workDir ? { workDir } : {}),
      createdAt: record.createdAt,
      ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
    };
  }
  /** Keep suggestions the user can still answer: the Agent is still a member and still local (a promoted one is already kept). */
  #pendingKeep(record: SpaceRecord): string[] {
    return (record.keepSuggested ?? []).filter(
      (agentId) => record.members.some((m) => m.agentId === agentId) && this.#agents.get(agentId)?.scope !== "global",
    );
  }
  /** `always`: send even if the summary looks the same (the record itself changed). Otherwise only when it differs from the last one sent. */
  #emitSummary(state: State, type: "added" | "updated", always = true): void {
    if (!this.#allListeners.size) return;
    const summary = this.#summary(state);
    const key = JSON.stringify(summary);
    if (!always && this.#lastSummary.get(summary.id) === key) return;
    this.#lastSummary.set(summary.id, key);
    for (const listener of this.#allListeners) this.#callAll(listener, { type, summary });
  }
  #callAll(listener: (change: SpaceListChange) => void, change: SpaceListChange): void {
    try {
      listener(change);
    } catch (e) {
      this.options.onError?.(e);
    }
  }
  /**
   * Keep the pending subscription proposal ids of one Space current: one relay per Space from the subscription service (which is
   * resolved at call time and may not exist yet, then the next call tries again) plus one initial read of the existing proposals.
   */
  #trackProposals(state: State): Promise<void> {
    try {
      return this.#startTracking(state);
    } catch (error) {
      // The subscription side is optional extra information for the count; it must never break list() or create().
      this.options.onError?.(error);
      return Promise.resolve();
    }
  }
  #startTracking(state: State): Promise<void> {
    const id = state.record.id;
    const existing = this.#proposalRelays.has(id) ? this.#proposalLoads.get(id) : undefined;
    if (existing) return existing;
    const subscription = this.options.subscriptions?.();
    if (!subscription) return Promise.resolve();
    // Proposal events that arrive while the first read is in flight win over the older snapshot.
    const seen = new Map<string, boolean>();
    let loaded = false;
    const set = (proposalId: string, pending: boolean) => {
      const ids = this.#proposals.get(id) ?? new Set<string>();
      if (pending) ids.add(proposalId);
      else ids.delete(proposalId);
      this.#proposals.set(id, ids);
    };
    this.#proposalRelays.set(
      id,
      subscription.observe(id, (change) => {
        if (change.type !== "proposed") return;
        const pending = change.proposal.status === "pending";
        if (!loaded) seen.set(change.proposal.id, pending);
        set(change.proposal.id, pending);
        this.#emitSummary(state, "updated", false);
      }),
    );
    const load = subscription
      .listProposals(id)
      .then((proposals: readonly SubscriptionProposal[]) => {
        const ids = new Set(proposals.filter((p) => p.status === "pending").map((p) => p.id));
        for (const [proposalId, pending] of seen) pending ? ids.add(proposalId) : ids.delete(proposalId);
        loaded = true;
        this.#proposals.set(id, ids);
        this.#emitSummary(state, "updated", false);
      })
      .catch((error) => {
        // Give up on this relay so the next call starts over; a failed read must not leave a half-tracked Space behind.
        this.#proposalRelays.get(id)?.();
        this.#proposalRelays.delete(id);
        this.#proposalLoads.delete(id);
        this.options.onError?.(error);
      });
    this.#proposalLoads.set(id, load);
    return load;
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
    await Promise.allSettled([...this.#archiving.values(), ...this.#deleting.values(), ...this.#viewedWrites.values()]);
    for (const state of this.#states.values()) {
      await state.log.close();
      await state.deliveries.close();
    }
    for (const remove of this.#proposalRelays.values()) remove();
    this.#proposalRelays.clear();
    this.#allListeners.clear();
    for (const id of this.#relays.keys()) this.#disconnect(id);
    for (const release of this.#holds.values()) release();
    this.#holds.clear();
    this.#contexts.clear();
    this.#listeners.clear();
  }
}

/** 目录名或文件名的一段：不留路径分隔符、控制字符和开头的点；空了用 `fallback`。 */
function safeSegment(value: string, fallback: string): string {
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned && cleaned !== ".." ? cleaned.slice(0, 120) : fallback;
}
/** 把暂存文件放到 `dir/<name>`；重名在扩展名前加 ` (2)`、` (3)`。用硬链接占名字，两个同时来的文件不会互相覆盖。 */
async function claimName(staging: string, dir: string, name: string): Promise<string> {
  const ext = extname(name),
    stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; ; n += 1) {
    const candidate = join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    if (dirname(candidate) !== dir) throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid file name.");
    try {
      await link(staging, candidate);
      await unlink(staging);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}
