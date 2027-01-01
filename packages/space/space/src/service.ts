import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { editLocalMember, memberDirectory, memberModel } from "./member-edit.js";
import { createAgentConfig, onMainAdvance, readAgentGuidance } from "@actspace/harness-repo";
import { MainAgentInbox } from "@actspace/agent";
import { isDeepStrictEqual } from "node:util";
import type { createConnections } from "@actspace/connections";
import { localMember, remoteMember, isRemote, stopLocalMember } from "./members.js";
import { HOST_LIMITS, type MemberBinding, type CallRecord } from "@actspace/shared/host-protocol";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import {
  DEFAULT_AGENT_ID, serverAgentAddress, type RemoteSpaceMember,
  homePath,
  SpaceServiceError,
  type ContextTextGetter,
  type AddMemberInput,
  type UpdateMemberInput,
  type UsableModelSummary,
  type AgentRecord,
  type RosterService,
  type SpaceBoardService,
  type SpaceChange,
  type SpaceCreateInput,
  type SpaceListChange,
  type SpaceSummary,
  type SubscriptionProposal,
  type SpaceDeliverRequest,
  type SpaceResultNotice,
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
} from "./ports.js";
import { SpaceMessages } from "./messages.js";
import { sendMemberFile } from "./member-tools.js";
import { SpaceDeliveries } from "./deliveries.js";
import { sessionFacts, type FinishedRun, type SessionFacts } from "./session-state.js";
import {
  assertInstructionsInput,
  assertSpaceId,
  assertWorkDirInput,
  freezeSpace,
  loadSpaces,
  loadViewed,
  readInstructions,
  SPACE_INSTRUCTIONS_LIMIT_BYTES,
  spaceInstructionsPath,
  withInstructions,
  writeInstructions,
  writeSpace,
  writeViewed,
  type StoredSpace,
} from "./storage.js";

export interface SpaceOptions {

  readonly dataRoot: string;
  readonly roster: RosterService;
  readonly board: SpaceBoardService;
  readonly runtime: () => SpaceRuntimePort;
  readonly models?: () => readonly UsableModelSummary[];
  /** 创建时未选目录或重置目录时，使用 Host 的默认工作区。 */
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
  readonly connections?: () => { calls: ReturnType<typeof createConnections>["calls"]; peers: Pick<ReturnType<typeof createConnections>["peers"], "online" | "identity" | "localHostId"> } | undefined;
}
/** Initial permission for newly created Spaces. */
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
  /** Counts the saves of AGENTS.md made here, so a read of the file that started before one is dropped. */
  instructionWrites: number;
  /** The read of AGENTS.md in flight: sessions that start a Turn together share it. */
  instructionSync?: Promise<boolean>;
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
  readonly #guidance = new Map<string, Promise<string | undefined>>();
  readonly #removeGuidanceWatch: () => void;
  readonly #removeRoster: () => void;
  #started?: Promise<void>;
  #closed = false;
  #detach?: () => void;
  constructor(private readonly options: SpaceOptions) {
    this.#removeGuidanceWatch = onMainAdvance(options.dataRoot, () => this.#guidance.clear());
    this.#ready = this.#load();
    this.#removeRoster = options.roster.observe((change) => {
      if (change.type === "removed") {
        const gone = this.#agents.get(change.agentId);
        if (gone) this.#departed.set(change.agentId, gone);
        this.#agents.delete(change.agentId);
        // 服务器被移除：成员留着（状态「服务器已移除」），只能由用户移出；别的 Agent 被删就连成员一起移出。
        for (const state of this.#states.values()) {
          const member = state.record.members.find(m => m.agentId === change.agentId);
          if (!member) continue;
          if (isRemote(member)) this.#deactivate(member.binding);
          else void this.removeMember(state.record.id, change.agentId).catch((error) => this.options.onError?.(error));
        }
      } else {
        this.#agents.set(change.agent.id, change.agent);
        if (change.type === "promoted") this.#clearKeep(change.agent.id);
        // 服务器后来去掉了模型：开着的成员变成手，下一轮不再跑。
        if (change.type === "updated" && change.agent.server?.online && change.agent.server.agentId === DEFAULT_AGENT_ID && change.agent.model === null)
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
  #deliveries(id: string): SpaceDeliveries {
    return new SpaceDeliveries(this.options.dataRoot, id, () => this.#emit(id, { type: "library-changed" }));
  }
  async #load(): Promise<void> {
    for (const a of await this.options.roster.list({ scope: "all" })) this.#agents.set(a.id, a);
    for (const record of await loadSpaces(this.options.dataRoot)) {
      const log = new SpaceMessages(this.options.dataRoot, record.id, this.options.getText, this.options.textsForSession);
      await log.open();
      const deliveries = this.#deliveries(record.id);
      await deliveries.open();
      const state: State = { record, log, deliveries, version: 0, viewed: await loadViewed(this.options.dataRoot, record.id),
        results: await loadViewed(this.options.dataRoot, record.id, "results.json"), instructionWrites: 0 };
      for (const id of this.#sessionIds(record)) {
        const run = state.results.get(id);
        if (record.state === "archived") this.#memberStates.set(id, { status: "halted" });
        else if (run && state.viewed.get(id) !== run) this.#memberStates.set(id, { status: "has-result" });
      }
      this.#states.set(record.id, state);
      this.#refresh(state);
    }
    this.#attach();
  }
  /** Called after agent.runtime is available, never while the Host dependency tree is mounting. */
  start(): Promise<void> {
    return (this.#started ??= this.#recover());
  }
  async #recover(): Promise<void> {
    await this.ready();
    this.#attach();
    for (const state of this.#states.values()) {
      await this.#reconcile(state);
      if (state.record.state === "archived")
        for (const id of this.#sessionIds(state.record)) this.#hold(id);
      else await this.#resumeMail(state);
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
    // Opening a Space shows the file as it is now, also after the user edited it by hand.
    await this.syncInstructions(id).catch((error) => this.options.onError?.(error));
    const state = this.#states.get(id);
    return state ? this.#detail(state) : null;
  }
  /**
   * AGENTS.md is the source: the coordinator and the user edit the file itself. One bounded read (at most 64 KB)
   * per call, whatever the session length; memory, the session contexts and the UI change only when the text did.
   */
  async syncInstructions(id: string): Promise<void> {
    await this.ready();
    const state = this.#states.get(id);
    if (!state || this.#closed) return;
    await (state.instructionSync ??= this.#readInstructions(state).finally(() => { state.instructionSync = undefined; }));
  }
  /** Returns whether the file differed from what the service held. */
  async #readInstructions(state: State): Promise<boolean> {
    const writes = state.instructionWrites;
    const file = await readInstructions(this.options.dataRoot, state.record.id);
    // Deleted meanwhile, or saved from here after this read began: that save is newer than what was read.
    if (this.#states.get(state.record.id) !== state || writes !== state.instructionWrites) return false;
    const text = file?.text ?? "", oversize = file?.oversize === true;
    if (text === state.record.instructions && oversize === (state.record.instructionsOversize === true)) return false;
    state.record = freezeSpace(withInstructions(state.record, file));
    this.#refresh(state);
    this.#emit(state.record.id, { type: "space-changed", space: state.record });
    return true;
  }
  #workDir(input?: string | null): string {
    const root = input ?? this.options.defaultWorkDir;
    if (!root) throw new SpaceServiceError("INVALID_ARGUMENT", "工作目录不可用，请选择一个工作目录。");
    assertWorkDirInput(root);
    return root;
  }
  async create(input: SpaceCreateInput): Promise<SpaceDetail> {
    await this.ready();
    const id = `spc_${randomUUID()}`,
      runtime = this.options.runtime();
    const agents: AgentRecord[] = [];
    for (const agentId of new Set(input.memberAgentIds ?? [])) agents.push(await this.#globalAgent(agentId));
    if (!input.name?.trim()) throw new SpaceServiceError("INVALID_ARGUMENT", "Space name is required.");
    assertInstructionsInput(input.instructions);
    const workDir = this.#workDir(input.workDir);
    // Validate before creating any sessions. A failed operation retires the sessions it already made.
    const draft = freezeSpace({
      schemaVersion: 1,
      id,
      name: input.name.trim(),
      instructions: input.instructions ?? "",
      avatar: input.avatar ?? 0,
      workDir,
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
      const coordinator = await runtime.create(workDir, { space: { spaceId: id, role: "coordinator" } });
      created.push(coordinator);
      if (input.coordinatorModel) await runtime.prepare(await runtime.open(coordinator), input.coordinatorModel);
      // A failed switch fails the whole create: the catch below retires every session made so far.
      await runtime.setPermissionMode(coordinator, DEFAULT_MEMBER_PERMISSION);
      const members: SpaceMember[] = [];
      for (const agent of agents) {
        if (agent.server) {
          members.push(await this.#join(draft, agent, "user"));
          continue;
        }
        const worker = await this.#createWorker(
          id,
          workDir,
          agent.id,
          // 服务器成员不占工作目录，也不建工作树：只数本机成员。
          members.filter((m) => m.location === "local").length === 0,
          DEFAULT_MEMBER_PERMISSION,
        );
        undo.push(worker.undo);
        created.push(worker.sessionId);
        members.push({
          agentId: agent.id,
          sessionId: worker.sessionId,
          addedBy: "user" as const,
          location: "local",
          joinedAt: new Date().toISOString(),
          ...(worker.worktree ? { worktree: worker.worktree } : {}),
        });
      }
      const record = freezeSpace({ ...draft, coordinator: { ...draft.coordinator, sessionId: coordinator }, members });
      await writeSpace(this.options.dataRoot, record);
      if (record.instructions) await writeInstructions(this.options.dataRoot, id, record.instructions);
      log = new SpaceMessages(this.options.dataRoot, id, this.options.getText, this.options.textsForSession);
      await log.open();
      deliveries = this.#deliveries(id);
      await deliveries.open();
      const state: State = { record, log, deliveries, version: 0, viewed: new Map(), results: new Map(), instructionWrites: 0 };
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
      const { coordinatorModel, workDir: requestedDir, memberPermission, instructions, ...fields } = patch;
      const workDir = requestedDir === undefined ? undefined : this.#workDir(requestedDir);
      assertInstructionsInput(instructions);
      const rewrite = instructions !== undefined && instructions !== state.record.instructions;
      if (rewrite) {
        // The text being replaced must be the one the file holds now: the coordinator or the user may have edited the
        // file since the caller last saw it. The newer text is loaded and shown; saving again then replaces it knowingly.
        if (await this.#readInstructions(state)) throw new SpaceServiceError("CONFLICT", "指令刚被改过，还没保存。请看过新内容后再保存。");
        if (state.record.instructionsOversize)
          throw new SpaceServiceError("INVALID_ARGUMENT", `指令文件超过 ${SPACE_INSTRUCTIONS_LIMIT_BYTES / 1024} KB，还没保存。请先直接删减文件。`);
      }
      if (memberPermission !== undefined && !PERMISSION_MODES.includes(memberPermission))
        throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid member permission: ${String(memberPermission)}`);
      // Persist each confirmed change, but do not publish a new Space default if
      // a peer could not apply it. A failed request is never queued for later.
      if (memberPermission !== undefined) {
        for (const m of state.record.members.filter(isRemote)) {
          if (this.#removed(m)) continue;
          const version = this.#calls().memberPermission(m.binding)?.version ?? m.permissionVersion;
          const receipt = await this.#permission(state, m, memberPermission, version);
          if (receipt.stale) throw new SpaceServiceError("CONFLICT", `成员权限已变化，请刷新后重试：${m.agentId}`);
        }
        const failed = await this.#applyPermission(this.#sessionIds(state.record), memberPermission);
        const members = state.record.members.map(m => isRemote(m) || failed.includes(m.sessionId) ? m :
          { ...m, permissionMode: memberPermission, permissionVersion: (m.permissionVersion ?? 0) + 1 });
        if (failed.length) {
          await this.#save(state, freezeSpace({ ...state.record, members }));
          throw new SpaceServiceError("DELIVERY_FAILED", `未能切换会话权限：${failed.join(", ")}`);
        }
        await this.#save(state, freezeSpace({ ...state.record, members, memberPermission }));
      }
      const record = freezeSpace({
        ...state.record,
        ...fields,
        ...(workDir !== undefined ? { workDir } : {}),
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
          await this.options.runtime().workspace(sessionId, workDir);
      if (rewrite) {
        state.instructionWrites++;
        await writeInstructions(this.options.dataRoot, id, instructions);
        state.record = freezeSpace(withInstructions(state.record, { text: instructions, oversize: false }));
      }
      await this.#save(state, record);
      if (coordinatorModel !== undefined) {
        const runtime = this.options.runtime();
        await runtime.prepare(await runtime.open(record.coordinator.sessionId), coordinatorModel);
      }
      return state.record;
    });
  }
  updateMember(id: string, agentId: string, patch: UpdateMemberInput) {
    return this.#mutate(id, async state => {
      this.#active(state);
      const member = state.record.members.find(m => m.agentId === agentId && m.location === "local");
      if (!member) throw new SpaceServiceError("NOT_MEMBER", "这个 Space 里没有该本机成员。");
      if (patch.name !== undefined) this.#nameFree(state, patch.name, agentId);
      return editLocalMember(this.options, id, this.#workDir(state.record.workDir), member, patch);
    });
  }
  addMember(id: string, input: AddMemberInput) {
    return this.#mutate(id, async (state) => {
      this.#active(state);
      let agent: AgentRecord;
      if ("create" in input && typeof input.create.guidance !== "string")
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("guidanceRequired"));
      if ("create" in input) this.#nameFree(state, input.create.name);
      const directory = "create" in input && input.create.workDir !== undefined
        ? await memberDirectory(this.#workDir(state.record.workDir), input.create.workDir) : undefined;
      if ("agentId" in input) agent = await this.#globalAgent(input.agentId);
      else
        agent = await this.options.roster.create({
          name: input.create.name,
          description: input.create.description,
          avatar: input.create.avatar,
          model: await memberModel(this.options, input.create, state.record.coordinator.model),
          scope: { space: id },
          origin: "coordinator",
        });
      this.#agents.set(agent.id, agent);
      const existing = state.record.members.find((m) => m.agentId === agent.id);
      if (existing) return { member: existing, agent, created: false };
      if (agent.server) {
        const member = await this.#join(state.record, agent, input.addedBy);
        await this.#save(state, freezeSpace({ ...state.record, members: [...state.record.members, member] }));
        this.#emit(id, { type: "members-changed", members: this.#detail(state).members });
        return { member, agent, created: false };
      }
      let sessionId: string | undefined;
      let undoWorktree: (() => Promise<void>) | undefined;
      try {
        if ("create" in input) {
          await createAgentConfig(this.options.dataRoot, agent.id, input.create.guidance);
        }
        const worker = await this.#createWorker(
          id,
          directory ?? this.#workDir(state.record.workDir),
          agent.id,
          directory !== undefined || !state.record.members.some(m => m.location === "local"),
          state.record.memberPermission ?? DEFAULT_MEMBER_PERMISSION,
        );
        sessionId = worker.sessionId;
        undoWorktree = worker.undo;
        const member: SpaceMember = {
          agentId: agent.id,
          sessionId,
          addedBy: input.addedBy,
          location: "local",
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
  /** The coordinator and the user tell members apart by name: a new or renamed local member may not take one already in use here. */
  #nameFree(state: State, name: string, self?: string): void {
    const key = name.trim().toLowerCase();
    const taken = state.record.members.some(
      (m) => m.agentId !== self && (this.#agents.get(m.agentId)?.name ?? m.displayName ?? "").trim().toLowerCase() === key,
    );
    if (taken) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("memberNameTaken", { name: name.trim() }));
  }
  async removeMember(id: string, agentId: string): Promise<void> {
    const member = await this.#mutate(id, async (state) => {
      const member = state.record.members.find((m) => m.agentId === agentId);
      if (!member) return undefined;
      // Last look at the session before it is retired: files it handed over but the Space has not recorded yet.
      if (!isRemote(member)) await this.options
        .runtime()
        .open(member.sessionId)
        .then((session) => this.#drainDeliveries(state, member.sessionId, agentId, sessionFacts(session)))
        .catch((error) => this.options.onError?.(error));
      // Keep a name and avatar: a removed local Agent disappears from the roster, but stats and the library still name it.
      const who = this.#agents.get(agentId) ?? this.#departed.get(agentId);
      const removed: SpaceRemovedMember = {
        agentId,
        sessionId: member.sessionId,
        ...(isRemote(member) ? { binding: member.binding, address: this.#calls().address(member.binding) } : {}),
        name: who?.name ?? member.displayName ?? agentId,
        avatar: who?.avatar ?? 0,
        removedAt: new Date().toISOString(),
      };
      await this.#save(
        state,
        freezeSpace({
          ...state.record,
          removedMembers: [...(state.record.removedMembers ?? []).filter((r) => r.binding || r.agentId !== agentId), removed],
          members: state.record.members.filter((m) => m.agentId !== agentId),
          keepSuggested: (state.record.keepSuggested ?? []).filter((id) => id !== agentId),
          keepDismissed: (state.record.keepDismissed ?? []).filter((id) => id !== agentId),
        }),
      );
      if (isRemote(member)) {
        this.#deactivate(member.binding);
        state.results.delete(member.binding.memberId);
        state.viewed.delete(member.binding.memberId);
        this.#emit(id, { type: "members-changed", members: this.#detail(state).members });
        return member;
      }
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
    if (!isRemote(member)) await this.#retire(member.sessionId);
    const agent = this.#agents.get(agentId);
    if (agent && agent.scope !== "global") await this.options.roster.delete(agentId);
    this.#departed.delete(agentId);
  }
  async previewArchive(id: string) {
    const state = await this.#state(id);
    return {
      runningMembers: this.#sessionIds(state.record).filter((s) =>
        ["working", "awaiting-decision"].includes(this.#memberStates.get(s)?.status ?? ""),
      ).length + this.#detail(state).members.filter(m => m.remote && (m.remote.running || m.remote.approval)).length,
    };
  }
  archive(id: string): Promise<SpaceRecord> {
    const pending = this.#archiving.get(id);
    if (pending) return pending;
    // delete() starts its own archive synchronously. Once it has drained, a
    // second archive must not publish a fresh subscription record during deletion.
    if (this.#deleting.has(id)) return Promise.reject(new SpaceServiceError("CONFLICT", "Space is being deleted."));
    const archive = this.#mutate(id, async (state) => {
      for (const m of state.record.members.filter(isRemote)) {
        if (this.#removed(m)) continue;
        const peer = this.options.connections?.()?.peers.identity(m.binding.pairingId);
        if (peer && peer.direction !== "acceptor")
          throw new SpaceServiceError("CONFLICT", "没有归档远程会话的权限，请先移出该成员。");
      }
      if (state.record.state !== "archived")
        await this.#save(
          state,
          freezeSpace({ ...state.record, state: "archived", archivedAt: new Date().toISOString() }),
        );
      await this.#reconcile(state);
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
      // A failed delete may have already removed the proposals and their relay.
      // Reload before publishing the active summary, retaining any pre-commit proposals.
      await this.#proposalLoads.get(id);
      this.#untrackProposals(id);
      await this.#trackProposals(state);
      await this.#save(state, freezeSpace({ ...state.record, state: "active", archivedAt: undefined }));
      await this.#reconcile(state);
      await this.options.subscriptions?.()?.setSpaceArchived(id, false);
      for (const sessionId of this.#sessionIds(state.record)) {
        this.#holds.get(sessionId)?.();
        this.#holds.delete(sessionId);
        await this.options.runtime().wakePendingSessions([sessionId], {
          resumePaused: true, prepare: (s) => this.#prepare(state, sessionId, s),
        });
        // Restoration already woke this inbox, including any partially dispatched group mail.
        for (const batch of state.log.pending.items.values())
          if (batch.posted.includes(sessionId) && !batch.woken.includes(sessionId))
            await state.log.pending.mark(batch, "woken", sessionId);
      }
      return state.record;
    }).then(async record => {
      const state = this.#states.get(id);
      if (state) await this.#resumeMail(state);
      // Empty inboxes produce no runtime event on wake. Recompute and publish
      // their state outside the mutation queue: sessionChanged can deliver mail.
      for (const sessionId of this.#sessionIds(record)) {
        if (this.#memberStates.get(sessionId)?.status === "halted") await this.sessionChanged(sessionId);
      }
      return record;
    });
  }
  async #resumeMail(state: State) {
    for (const { id, request } of state.log.pending.items.values())
      await this.#deliver(request, id).catch(error => this.options.onError?.(error));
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
      this.#untrackProposals(id);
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
              deliveredBy: this.#deliverer(state, entry.agentId, entry.memberId),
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
      const path = resolve(facts.workspaceRoot || this.#workDir(state.record.workDir), input.path);
      try { if (!(await stat(path)).isFile()) throw new Error("Not a file"); }
      catch { throw new SpaceServiceError("NOT_FOUND", `文件不存在：${path}`); }
      const deliveryId = randomUUID();
      await state.deliveries.record(input.sessionId, context.self.agentId, [{ path, callId: deliveryId, at: new Date().toISOString() }]);
      return { deliveryId, path };
    });
  }
  /** 某个 Agent 现在叫什么、还在不在 Space 里；没有 agentId 的是协调 Agent。已移出的用移出时留下的快照。 */
  #deliverer(state: State, agentId: string | undefined, memberId?: string): SpaceLibraryEntry["deliveredBy"] {
    if (!agentId) return { role: "coordinator", name: "协调 Agent", removed: false };
    const member = state.record.members.some((m) => m.agentId === agentId && (!memberId || m.binding?.memberId === memberId));
    if (!member && memberId) return { role:"member",agentId,removed:true,
      name:state.record.removedMembers?.find(r=>r.binding?.memberId === memberId)?.name ?? agentId };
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
  deliver(request: SpaceDeliverRequest, stableId?: string) {
    return this.#deliver(request, stableId);
  }
  #deliver(request: SpaceDeliverRequest, stableId?: string) {
    return this.#mutate(request.spaceId, async (state) => {
      this.#active(state);
      // 手不收信：先于任何写入拒绝，派活的任务也就不会留在看板上。
      if (request.kind === "agent")
        for (const party of request.to) {
          if (party.kind === "agent") this.assertCanReceive(request.spaceId, party.agentId);
        }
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
        (member, id, text, sender) => this.#send(state, member, text, sender, id),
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
    if (ref.binding && ref.role === "worker" && ref.spaceId === ref.binding.spaceId &&
      this.options.connections?.()?.calls.admit(ref.binding, sessionId)) return { ok: true };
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
        : record.members.some((m) => m.location === "local" && m.sessionId === sessionId && this.#agents.has(m.agentId));
    if (!current)
      return {
        ok: false,
        code: "SPACE_NOT_MEMBER",
        message: admissionText("notMember", { name: record.name, role: ref.role }, this.options.getText),
      };
    return { ok: true };
  }
  /** One committed blob per active local member on first use after a Harness change. */
  workerGuidance(sessionId: string): Promise<string | undefined> {
    const context = this.#contexts.get(sessionId);
    const agent = context?.self.agentId && this.#agents.get(context.self.agentId);
    if (!agent || agent.scope === "global" || !("space" in agent.scope) || agent.scope.space !== context?.spaceId)
      return Promise.resolve(undefined);
    let pending = this.#guidance.get(agent.id);
    if (!pending) {
      pending = readAgentGuidance(this.options.dataRoot, agent.id).catch(error => {
        this.options.onError?.(error);
        return undefined;
      });
      this.#guidance.set(agent.id, pending);
    }
    return pending;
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
  markViewed(spaceId: string, id: string): void {
    const state = this.#states.get(spaceId);
    if (!state || !id) return;
    if (state.record.members.some(m => m.binding?.memberId === id)) {
      if (!state.results.has(id) || state.viewed.get(id) === state.results.get(id)) return;
      state.viewed.set(id, state.results.get(id)!);
      void this.#persistViewed(state);
      this.#changed(state);
      return;
    }
    if (this.#bySession.get(id)?.spaceId === spaceId)
      void this.#markLocalViewed(state, id).catch((e) => this.options.onError?.(e));
  }
  async #markLocalViewed(state: State, id: string): Promise<void> {
    const finished = sessionFacts(await this.options.runtime().open(id)).finished;
    if (finished && state.viewed.get(id) !== finished.id) {
      state.viewed.set(id, finished.id);
      void this.#persistViewed(state);
    }
    await this.sessionChanged(id);
  }
  #persistViewed(state: State, results = false): Promise<void> {
    const id = state.record.id;
    const write = (this.#viewedWrites.get(id) ?? Promise.resolve()).then(async () => {
      // A deleted Space must not get its directory back from a queued write.
      if (this.#states.get(id) !== state) return;
      if (results) await writeViewed(this.options.dataRoot, id, state.results, "results.json");
      else await writeViewed(this.options.dataRoot, id, state.viewed);
    });
    const settled = write.catch((error) => this.options.onError?.(error));
    this.#viewedWrites.set(id, settled);
    return write;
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
      void this.#persistViewed(state, true);
      await this.#viewedWrites.get(state.record.id);
    }
    const old = this.#memberStates.get(id);
    this.#memberStates.set(id, status);
    // A Turn that just stopped may have edited AGENTS.md: the panel shows it now, not when the next Turn starts.
    if (old?.status === "working" && status.status !== "working")
      void this.syncInstructions(ref.spaceId).catch((error) => this.options.onError?.(error));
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
  /** 结果通知里关于看板的那一段：成员名下没做完的任务、最近做完的一条，和它们的上级现在的进度。 */
  async #workOf(spaceId: string, agentId: string): Promise<Pick<SpaceResultNotice, "openTasks" | "lastDoneTask" | "taskGroups">> {
    try {
      const work = await this.options.board.openWorkOf(spaceId, agentId);
      return {
        openTasks: work.tasks,
        ...(work.lastDone ? { lastDoneTask: work.lastDone } : {}),
        ...(work.groups.length ? { taskGroups: work.groups } : {}),
      };
    } catch (error) {
      if (!(error instanceof SpaceServiceError) || error.code !== "NOT_IMPLEMENTED") throw error;
      return { openTasks: [] };
    }
  }
  async #notify(id: string, run: FinishedRun): Promise<void> {
    if (!run.wake) return;
    const ref = this.#bySession.get(id),
      state = ref && this.#states.get(ref.spaceId),
      member = state?.record.members.find((m) => m.sessionId === id);
    if (!state || !member || state.record.state === "archived") return;
    const work = await this.#workOf(state.record.id, member.agentId);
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
          ...work,
        },
      },
      `result_${createHash("sha256")
        .update(
          JSON.stringify([
            id,
            run.noticeRunId ?? run.id,
            run.outcome === "approval-wait" ? `approval-wait:${run.notificationKey}` : run.outcome,
          ]),
        )
        .digest("hex")}`,
    );
  }
  /**
   * Create a Worker session. An explicit directory is used as-is. Otherwise the first Worker of a Space uses the Space directory; the second and later ones of a git-repo
   * directory each get their own worktree, so several Agents never edit one checkout at once. No Host capability, a
   * directory that is not a repository, or a git refusal all fall back to the shared directory with one log line.
   */
  async #createWorker(
    spaceId: string,
    workDir: string,
    agentId: string,
    useProvidedDirectory: boolean,
    permission: PermissionMode,
  ): Promise<{ sessionId: string; worktree?: SpaceMemberWorktree; undo: () => Promise<void> }> {
    const ownership = { agentId, space: { spaceId, role: "worker" as const } };
    const runtime = this.options.runtime();
    const nothing = async () => {};
    // Every Worker session gets the Space permission right after it exists. A failed switch retires that session and rethrows,
    // so the caller treats it like a failed create (the worktree branch below also removes its worktree).
    const create = async (cwd: string, worktree?: SessionWorktreeContext): Promise<string> => {
      const sessionId = worktree ? await runtime.create(cwd, ownership, worktree) : await runtime.create(cwd, ownership);
      try {
        await runtime.setPermissionMode(sessionId, permission);
      } catch (error) {
        await this.#retire(sessionId).catch((e) => this.options.onError?.(e));
        throw error;
      }
      return sessionId;
    };
    if (useProvidedDirectory) return { sessionId: await create(workDir), undo: nothing };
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
          ...(isRemote(m) ? this.#remoteView(state, m) : status(m.sessionId)),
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
      ...record.members.filter(m => m.location === "local").map((m) => [m.sessionId, m.agentId]),
    ] as Array<[string, string | undefined]>) {
      this.#bySession.set(sessionId, { spaceId: record.id, ...(agentId ? { agentId } : {}) });
      this.#contexts.set(
        sessionId,
        Object.freeze({
          spaceId: record.id,
          spaceName: record.name,
          instructions: record.instructions,
          instructionsPath: spaceInstructionsPath(this.options.dataRoot, record.id),
          role: agentId ? "worker" : "coordinator",
          archived: record.state === "archived",
          ...(agentId && record.members.find((m) => m.agentId === agentId)?.worktree
            ? { worktree: record.members.find((m) => m.agentId === agentId)!.worktree }
            : {}),
          self: Object.freeze({
            ...(agentId ? { agentId } : {}),
            name: agentId ? (this.#agents.get(agentId)?.name ?? agentId) : "协调 Agent",
          }),
          members: agentId ? members : Object.freeze(members.map(m => m.local
            ? Object.freeze({ ...m, model: this.#agents.get(m.agentId)?.model ?? null }) : m)),
          version: state.version,
        }),
      );
    }
  }
  async #save(state: State, record: StoredSpace): Promise<void> {
    await writeSpace(this.options.dataRoot, record);
    // `record` was built from an earlier copy, and the file may have been read again since: the text stays what the file last said.
    const { instructions, instructionsOversize } = state.record;
    state.record = record.instructions === instructions && record.instructionsOversize === instructionsOversize
      ? record
      : freezeSpace(withInstructions(record, { text: instructions, oversize: instructionsOversize === true }));
    record = state.record;
    this.#refresh(state);
    this.#emit(record.id, { type: "space-changed", space: record });
    this.#emitSummary(state, "updated");
  }
  *memberCalls(id: string): Iterable<CallRecord> {
    const record = this.#states.get(id)?.record;
    if (!record) return;
    for (const { binding } of [...record.members, ...record.removedMembers ?? []]) {
      if (!binding) continue;
      let after = 0;
      for (;;) {
        const page = this.#calls().page(binding, after, 100);
        for (const row of page) {
          if (row.record.receipt?.result) yield row.record;
          after = row.cursor;
        }
        if (page.length < 100) break;
      }
    }
  }
  #calls() {
    const calls = this.options.connections?.()?.calls;
    if (!calls) throw new SpaceServiceError("NOT_FOUND", "成员服务不可用");
    return calls;
  }
  async #join(space: SpaceRecord, agent: AgentRecord, addedBy: SpaceMember["addedBy"]): Promise<RemoteSpaceMember> {
    const address = serverAgentAddress(agent.id);
    const service = this.options.connections?.();
    const peer = service?.peers.online().find(p => p.hostId === address?.hostId);
    if (!address || !service || !peer || service.peers.identity(peer.pairingId)?.hostId !== address.hostId)
      throw new SpaceServiceError("NOT_FOUND", this.#t("serverUnavailable", { name: agent.name }));
    const binding = { ...address, pairingId: peer.pairingId, ownerHostId: service.peers.localHostId(),
      spaceId: space.id, memberId: randomUUID() };
    const hand = !agent.model && address.agentId === DEFAULT_AGENT_ID;
    try {
      const caps = await service.calls.preflight(binding, hand);
      if (!caps.userForwarding) this.options.onNote?.("查看过程和答审批需要执行方的用户设备");
    } catch (cause) {
      throw new SpaceServiceError("SERVER_TOO_OLD", this.#t("serverTooOld"), { cause });
    }
    if (hand) service.calls.change(binding, "hand");
    return { binding, address, addedBy, agentId: agent.id, displayName: agent.name,
      location: "server", sessionId: "", joinedAt: new Date().toISOString(), serverMode: hand ? "hand" : "agent",
      permissionMode: space.memberPermission ?? DEFAULT_MEMBER_PERMISSION, permissionVersion: 0 };
  }
  #removed(m: RemoteSpaceMember) {
    const service = this.options.connections?.();
    return !this.#agents.has(m.agentId) || service?.peers.identity(m.binding.pairingId)?.hostId !== m.binding.hostId ||
      service.calls.bindingState(m.binding).inactive;
  }
  #deactivate(b: MemberBinding) {
    const service = this.options.connections?.();
    if (service?.peers.identity(b.pairingId)?.hostId === b.hostId && !service.calls.bindingState(b).inactive)
      service.calls.change(b, "deactivate");
  }
  async #reconcile(state: State) {
    const service = this.options.connections?.();
    if (!service) return;
    for (const m of state.record.removedMembers ?? []) if (m.binding) this.#deactivate(m.binding);
    for (const m of state.record.members.filter(isRemote)) {
      if (this.#removed(m)) continue;
      const lane = service.calls.bindingState(m.binding);
      if (lane.hand !== (m.serverMode === "hand")) service.calls.change(m.binding, m.serverMode);
      await remoteMember(service.calls, m, state.record.coordinator.sessionId).archive(state.record.state === "archived");
    }
  }
  #remoteView(state: State, m: RemoteSpaceMember) {
    const calls = this.options.connections?.()?.calls;
    const remote = calls?.status(m.binding) ?? { connection: "offline" as const, pending: 0, queued: 0,
      running: 0, approval: 0, stale: true, approvalIds: [], version: 0 };
    if (this.#removed(m)) Object.assign(remote, { connection: "removed", stale: true,
      running: 0, pending: 0, queued: 0, approval: 0, approvalIds: [] });
    const key = m.binding.memberId;
    const latest = state.results.get(key);
    const status: SpaceMemberState["status"] = state.record.state === "archived" ? "halted" :
      remote.connection === "removed" ? "error" : remote.approval ? "awaiting-decision" :
      remote.running || remote.pending || remote.queued ? "working" :
      latest && calls?.get(m.binding.pairingId, latest)?.receipt?.result?.outcome === "failed" ? "error" :
      latest && latest !== state.viewed.get(key) ? "has-result" : remote.stale ? "stopped" : "idle";
    return { remote, status, workDir: calls?.workDir(m.binding),
      address: calls?.address(m.binding) ?? m.address, ...this.#effective(m) };
  }
  #effective(m: RemoteSpaceMember) {
    const r = this.options.connections?.()?.calls.memberPermission(m.binding);
    return r && r.version > m.permissionVersion ? { permissionMode: r.permissionMode, permissionVersion: r.version } : {};
  }
  #changed(state: State) {
    if (this.#closed) return;
    this.#emit(state.record.id, { type: "members-changed", members: this.#detail(state).members });
    this.#emitSummary(state, "updated", false);
  }
  #attach() {
    const calls = this.options.connections?.()?.calls;
    if (this.#detach || !calls) return;
    this.#detach = calls.setDelivery({
      changed: b => {
        if (!b) { for (const state of this.#states.values()) this.#changed(state); return; }
        if (!this.#states.has(b.spaceId)) return;
        void this.#mutate(b.spaceId, async state => {
          const member = state.record.members.find(m => m.binding?.memberId === b.memberId);
          if (!member || !isRemote(member)) return;
          const address = calls.address(b), permission = this.#effective(member);
          if (address.sessionId !== member.address.sessionId || permission.permissionVersion !== undefined)
            await this.#save(state, freezeSpace({ ...state.record, members: state.record.members.map(m =>
              m === member ? { ...member, address, ...permission } : m) }));
          this.#changed(state);
        }).catch(e => this.options.onError?.(e));
      },
      post: (id, recipient, row) => this.#post(id, recipient, row),
      wake: async (_id, recipient, row) => {
        const state = this.#states.get(row.binding.spaceId);
        if (!state || state.record.state !== "active" || recipient !== state.record.coordinator.sessionId) return;
        await this.options.runtime().wakeSession(recipient, { resumePaused: false,
          resumeAfterFailure: row.receipt?.result?.outcome !== "interrupted", prepare: s => this.#prepare(state, recipient, s) });
      },
      remind: async (approvalId, row) => {
        const state = this.#states.get(row.binding.spaceId);
        if (state) await this.#post("approval-" + createHash("sha256").update(JSON.stringify([row.callId, approvalId])).digest("hex"),
          state.record.coordinator.sessionId, row, approvalId);
      },
    });
  }
  async #post(id: string, recipient: string, row: CallRecord, approvalId?: string) {
    const { binding, callId } = row;
    if (!this.#states.has(binding.spaceId)) return;
    await this.#mutate(binding.spaceId, async state => {
      const record = state.record;
      const member = record.members.find(m => isDeepStrictEqual(m.binding, binding));
      if (!member || !isRemote(member) || record.state !== "active" || recipient !== record.coordinator.sessionId) return;
      const result = row.receipt?.result;
      const agentName = this.#agents.get(member.agentId)?.name ?? member.displayName ?? member.agentId;
      const work = await this.#workOf(record.id, member.agentId);
      if (approvalId && !this.#calls().status(binding).approvalIds.includes(approvalId)) return;
      const request: SpaceDeliverRequest = result?.outcome === "cancelled" ?
        { kind: "agent", spaceId: record.id, from: { kind: "agent", agentId: member.agentId, name: agentName },
          to: [{ kind: "coordinator" }], text: agentName + " 已切成手，取消尚未开始的调用 " + callId } :
        { kind: "result", spaceId: record.id, notice: {
          agentId: member.agentId, agentName, sessionId: binding.memberId, ...work,
          outcome: !result ? "approval-wait" : result.outcome === "completed" ? "done" : result.outcome,
          lastReply: result?.reply ?? "", truncated: !!result?.truncated, failure: result?.error,
          transcriptPath: result?.address?.sessionId,
        } };
      const runtime = this.options.runtime();
      await state.log.deliver(record, request, { ...runtime, wakeSession: async (sid, opts) => {
        if (approvalId) await runtime.wakeSession(sid, { ...opts, prepare: s => this.#prepare(state, sid, s) });
      } }, entry => this.#emit(record.id, { type: "message", entry }), id);
      if (result && result.outcome !== "cancelled") {
        state.results.set(binding.memberId, callId);
        await this.#persistViewed(state, true);
        this.#changed(state);
      }
    });
  }
  remoteContext(binding: MemberBinding): SpaceSessionContext | undefined {
    const state = this.#states.get(binding.spaceId);
    const member = state?.record.members.find(m => isDeepStrictEqual(m.binding, binding));
    const context = state && this.#contexts.get(state.record.coordinator.sessionId);
    if (!member || !isRemote(member) || this.#removed(member) || !context || context.archived) return;
    // The file is on this computer; a server member gets the text, not the path.
    const { instructionsPath: _, ...shared } = context;
    return { ...shared, role: "worker", self: { agentId: member.agentId,
      name: this.#agents.get(member.agentId)?.name ?? member.displayName ?? member.agentId } };
  }
  #member(state: State, agentId: string) {
    this.#active(state);
    const member = state.record.members.find(m => m.agentId === agentId);
    if (!member || !this.#agents.has(agentId) || (isRemote(member) && this.#removed(member))) throw new SpaceServiceError("NOT_MEMBER", this.#t("recipientNotMember"));
    return member;
  }
  async #send(state: State, member: RemoteSpaceMember, text: string, sender: string, id: string) {
    this.#member(state, member.agentId);
    // A server member's Turn starts on another Host: what it gets is the file as it is when the message leaves.
    await this.syncInstructions(state.record.id);
    const callId = createHash("sha256").update(JSON.stringify([member.binding.memberId, id])).digest("hex");
    const space = this.remoteContext(member.binding);
    if (!space) throw new SpaceServiceError("NOT_MEMBER", this.#t("recipientNotMember"));
    const board = this.options.board.noticeDigest(state.record.id);
    return remoteMember(this.#calls(), member, state.record.coordinator.sessionId, callId).send(text, sender, { space, board });
  }
  sendMember(spaceId: string, agentId: string, input: string, requestId: string) {
    return this.#mutate(spaceId, async state => {
      const member = this.#member(state, agentId);
      if (isRemote(member)) return { callId: await this.#send(state, member, input, "user", requestId) };
      const port = localMember(this.options.runtime(), member.sessionId, { id: requestId, kind: "agent",
        at: new Date().toISOString(), previous() {}, wake: { resumePaused: true, prepare: s => this.#prepare(state, member.sessionId, s) } });
      const callId = await port.send(input, "user");
      await port.wake();
      return { callId };
    });
  }
  stopMember(spaceId: string, agentId: string, callId?: string) {
    return this.#mutate(spaceId, async state => {
      const member = this.#member(state, agentId);
      if (!isRemote(member)) {
        return { callIds: await stopLocalMember(this.options.runtime(), member.sessionId, callId) };
      }
      const calls = this.#calls();
      const callIds = calls.activeCalls(member.binding).filter(r => !callId || r.callId === callId).map(r => r.callId);
      await remoteMember(calls, member, state.record.coordinator.sessionId).stop(callId);
      return { callIds };
    });
  }
  setMemberPermission(spaceId: string, agentId: string, mode: PermissionMode, version: number) {
    return this.#mutate(spaceId, state => this.#permission(state, this.#member(state, agentId), mode, version));
  }
  async #permission(state: State, member: SpaceMember, mode: PermissionMode, version: number) {
    const effective = isRemote(member) ? this.#effective(member) : undefined;
    const known = effective?.permissionVersion ?? member.permissionVersion ?? 0;
    if (version !== known)
      return { version: known, permissionMode: effective?.permissionMode ?? member.permissionMode ?? state.record.memberPermission ?? DEFAULT_MEMBER_PERMISSION, stale: true };
    const port = isRemote(member) ? remoteMember(this.#calls(), member, state.record.coordinator.sessionId) :
      localMember(this.options.runtime(), member.sessionId);
    const receipt = await port.setPermission(mode, version);
    const stale = "stale" in receipt && receipt.stale === true;
    if (receipt.version > (member.permissionVersion ?? 0))
      await this.#save(state, freezeSpace({ ...state.record, members: state.record.members.map(m =>
        m.agentId === member.agentId ? { ...m, permissionMode: receipt.permissionMode, permissionVersion: receipt.version } : m) }));
    return { permissionMode: receipt.permissionMode, version: receipt.version, ...(stale ? { stale } : {}) };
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
    if (!member || !isRemote(member) || member.address.agentId !== DEFAULT_AGENT_ID || this.#removed(member))
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverMemberOnly", { name }));
    if (member.serverMode === mode) return;
    if (mode === "agent" && this.#agents.get(agentId)?.server?.online && !this.#agents.get(agentId)?.runnable)
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverNoModel", { name }));
    await this.#save(
      state,
      freezeSpace({
        ...state.record,
        members: state.record.members.map((m) => (m.agentId === agentId ? { ...m, serverMode: mode } : m)),
      }),
    );
    this.#emit(state.record.id, { type: "members-changed", members: this.#detail(state).members });
    this.#calls().change(member.binding, mode);
  }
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
    if (member && isRemote(member) && this.#removed(member))
      throw new SpaceServiceError("NOT_MEMBER", this.#t("recipientNotMember"));
    if (member?.location === "server" && member.serverMode === "hand")
      throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverIsHand", { name: this.#agents.get(agentId)?.name ?? agentId }));
  }
  /** 一个 Space 里开着的服务器成员（Worker Agent 状态）；协调 Agent 的 `send_file` 只在有这样的成员时可见。读内存。 */
  openServerMembers(spaceId: string): ReadonlyArray<{ readonly agentId: string; readonly name: string }> {
    const state = this.#states.get(spaceId);
    if (!state || state.record.state !== "active") return [];
    return state.record.members
      .filter((m) => isRemote(m) && !this.#removed(m) && m.serverMode === "agent")
      .map((m) => ({ agentId: m.agentId, name: this.#agents.get(m.agentId)?.name ?? m.agentId }));
  }
  receivedFile(binding: MemberBinding, deliveryId: string) {
    const row = this.#states.get(binding.spaceId)?.deliveries.received(deliveryId);
    if (row?.memberId !== binding.memberId || row.from?.hostId !== binding.hostId || !row.sha256) return null;
    return { path: row.path, deliveryId, sha256: row.sha256 };
  }
  async receiveServerFile(input: SpaceReceiveFileInput): Promise<{ path: string; deliveryId: string }> {
    await this.ready();
    const {binding, deliveryId} = input;
    return this.#mutate(binding.spaceId, async (state) => {
      this.#active(state);
      const member = state.record.members.find(m => isRemote(m) && isDeepStrictEqual(m.binding,binding));
      const {hostId,memberId} = binding;
      if (!member || !isRemote(member) || this.#removed(member) || (member.address.sessionId && member.address.sessionId !== input.sessionId))
        throw new SpaceServiceError("NOT_MEMBER", this.#t("serverMemberOnly", { name: memberId }));
      await state.deliveries.recover(deliveryId);
      const previous = state.deliveries.received(deliveryId);
      if (previous) {
        if (previous.memberId !== memberId || previous.sha256 !== input.sha256 || previous.sessionId !== input.sessionId)
          throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileCorrupt"));
        return { path:previous.path, deliveryId };
      }
      const name = this.#agents.get(member.agentId)?.name ?? member.displayName ?? member.agentId;
      // 角色切换不撤销已经开跑的任务。首次提交的确认可能还在路上。
      if (member.serverMode !== "agent" && !this.#calls().activeCalls(binding).some(row =>
        row.callId === input.callId && (row.kept || row.receipt?.state === "running" ||
          row.receipt?.state === "approval" || (!row.receipt && row.attempted))))
        throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverMemberClosed", { name }));
      if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > HOST_LIMITS.fileBytes)
        throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileTooLarge", { limit: String(HOST_LIMITS.fileBytes / 1024 / 1024), path: input.name }));
      const received = join(homePath(this.options.dataRoot, "spaces", state.record.id), "received");
      const dir = join(received, safeSegment(name, hostId));
      for (const folder of [received, dir]) {
        await mkdir(folder, { recursive: true });
        if (!(await lstat(folder)).isDirectory())
          throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileNotAllowed", { path: input.name }));
      }
      const target = join(dir, safeSegment(input.name, "file"));
      if (dirname(target) !== dir || dirname(dir) !== received)
        throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid file name.");
      const hash = createHash("sha256");
      let bytes = 0;
      const path = await state.deliveries.place({
        path: target, size: input.size, sessionId: input.sessionId, agentId: member.agentId, callId: deliveryId,
        from: { hostId, memberId, sha256: input.sha256 },
      }, async handle => {
        for await (const chunk of input.chunks) {
          bytes += chunk.byteLength;
          if (bytes > input.size) break;
          hash.update(chunk);
          await handle.writeFile(chunk);
        }
        if (bytes !== input.size || hash.digest("hex") !== input.sha256.toLowerCase()) {
          throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileCorrupt"));
        }
      });
      return { path, deliveryId };
    });
  }
  /**
   * 协调 Agent 的 `send_file`：电脑上 Space 工作目录或库里的普通文件发给 Space 里开着的服务器成员。
   * 路径检查（真实路径、不跟符号链接、普通文件、20 MiB）在这里做，按绑定分块传输。返回文件在服务器上的路径。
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
    if (!member || !isRemote(member) || this.#removed(member))
      throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("serverMemberOnly", { name }));
    if (member.serverMode !== "agent") throw new SpaceServiceError("SERVER_IS_HAND", this.#t("serverMemberClosed", { name }));
    const connection = this.options.connections?.();
    if (!connection?.peers.online().some(p => p.pairingId === member.binding.pairingId && p.hostId === member.binding.hostId))
      throw new SpaceServiceError("DELIVERY_FAILED", this.#t("serverOffline", { name }));
    const { path: filePath, size } = await this.#sendableFile(state, input.path);
    const path = await sendMemberFile(connection.calls, member.binding, state.record.name, filePath, size,input.deliveryId);
    return { path, size };
  }
  /** 工作目录或库（交付记录、`received/`）里的普通文件：真实路径在范围内，路径本身不是符号链接，大小不超限。返回真实路径和字节数。 */
  async #sendableFile(state: State, input: string): Promise<{ path: string; size: number }> {
    const denied = () => new SpaceServiceError("INVALID_ARGUMENT", this.#t("fileNotAllowed", { path: input }));
    if (typeof input !== "string" || !input.trim()) throw denied();
    const base = this.#workDir(state.record.workDir);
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
      for (const m of record.members.filter(isRemote)) if (!this.#removed(m)) awaitingDecision += this.options.connections?.()?.calls.status(m.binding).approvalIds.length ?? 0;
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
  #untrackProposals(id: string): void {
    this.#proposalRelays.get(id)?.();
    this.#proposalRelays.delete(id);
    this.#proposalLoads.delete(id);
    this.#proposals.delete(id);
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
    return [record.coordinator.sessionId, ...record.members.filter(m => m.location === "local").map((m) => m.sessionId)];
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
    this.#detach?.();
    this.#removeRoster();
    this.#removeGuidanceWatch();
    this.#guidance.clear();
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
