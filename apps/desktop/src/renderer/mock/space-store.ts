import {
  SpaceServiceError,
  serverAgentAddress,
  toSpaceCallFailure,
  type AddMemberResult,
  type AgentConfigSummary,
  type AgentDetail,
  type AgentRecord,
  type BoardChange,
  type BoardChangeBody,
  type BoardNotice,
  type BoardTask,
  type MemberStatus,
  type RosterChange,
  type ChannelStatus,
  type ChannelView,
  type SpaceCallResult,
  type SpaceChange,
  type SpaceDetail,
  type SpaceLibraryEntry,
  type SpaceUsageStats,
  type SpaceListChange,
  type SpaceMember,
  type SpaceMemberState,
  type SpaceMemberView,
  type SpaceMessageIndexEntry,
  type SpaceRecord,
  type SpaceSummary,
  type SubscriptionProposal,
  type SubscriptionSaved,
  type SubscriptionView,
} from "@actspace/shared";
import type { ApprovalReceipt, MemberBinding, MemberStatusSnapshot } from "@actspace/shared/host-protocol";
import { decodeSessionLocator, encodeSessionLocator } from "@actspace/shared/session-locator";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { MockClock } from "./clock";
import { appendMockMessage, createMockSession, type MockSession } from "./mock-db";
import { MOCK_SOURCES } from "./space-sources-fixture";

/** 一个 Space 在 mock 里的全部数据：记录、每条会话的状态、看板、消息流水、库、订阅和提议。 */
export type MockSpace = {
  record: SpaceRecord;
  /** 会话 id → 状态（协调 Agent 和成员）。 */
  readonly states: Map<string, SpaceMemberState>;
  board: { version: number; tasks: BoardTask[]; notices: BoardNotice[] };
  messages: SpaceMessageIndexEntry[];
  /** 交付记录合并后的库（最近一次交付的在前）；`exists` 是造数据时定的。 */
  library: SpaceLibraryEntry[];
  /** 统计库里这个 Space 的用量（按会话、模型、工具）；没有种数据的 Space 当作全 0。 */
  usage?: SpaceUsageStats;
  subscriptions: SubscriptionView[];
  proposals: SubscriptionProposal[];
};

const iso = (offsetMs = 0): string => new Date(Date.now() + offsetMs).toISOString();

/** mock 里远程成员的连接上限：「完全权限」收紧到它。 */
export const MOCK_REMOTE_CEILING: PermissionMode = "default";

/** 服务按绑定报的远程成员状态；默认在线、没有在途的调用。 */
export function remoteStatus(over: Partial<MemberStatusSnapshot> = {}): MemberStatusSnapshot {
  return { connection: "online", pending: 0, queued: 0, running: 0, approval: 0, approvalIds: [], version: 0, stale: false, ...over };
}
const ok = <T>(value: T): SpaceCallResult<T> => ({ ok: true, value });

/** mock 里的名册、Space、订阅数据和推送。默认是空的（只有「我的 Agent」）；`?mock=space` 场景在它上面铺 demo 数据。 */
export class MockSpaceStore {
  readonly agents = new Map<string, AgentRecord>();
  readonly spaces = new Map<string, MockSpace>();
  /** 渠道（V1-07）：全局的，不属于某个 Space。状态不存，按默认 Space 和 `channelHealth` 现算。 */
  channels: Omit<ChannelView, "status">[] = [];
  /** 渠道上报的健康状况；没记的当作已连接。 */
  readonly channelHealth = new Map<string, ChannelStatus>();
  /** 统计里有一部分请求缺定价（界面写「部分未知」）；默认关，`?mock=space&unknownCost=on` 打开。 */
  unknownCost = false;
  /** 对外回复的结局（事件 id → 失败原因）；只有失败过的才记，没记的当作已发出。 */
  readonly failedReplies = new Map<string, string>();
  readonly #watch = { agents: false, list: false, spaces: new Set<string>() };
  #counter = 0;

  constructor(readonly clock: MockClock) {
    this.agents.set("agt_my", {
      schemaVersion: 1, id: "agt_my", name: "我的 Agent", description: "以前攒下来的做法都在这里。想要它们，就在它下面开会话。",
      avatar: 1, model: null, scope: "global", origin: "migrated", createdAt: "2026-10-01T09:00:00.000Z",
    });
  }

  nextId(prefix: string): string { return `${prefix}_${++this.#counter}`; }

  // ---------- 推送（只在页面订阅了才发，和主进程一致） ----------

  pushAgents(change: RosterChange): void {
    if (this.#watch.agents) this.clock.emit("agentsChanged", { type: "change", change });
  }
  pushList(change: SpaceListChange): void {
    if (this.#watch.list) this.clock.emit("spacesChanged", { type: "change", change });
  }
  pushSpace(spaceId: string, change: SpaceChange): void {
    if (this.#watch.spaces.has(spaceId)) this.clock.emit("spaceChanged", { spaceId, type: "change", change });
  }
  /** 让一条对外回复变成失败（给界面「重试」用）：记下原因并推 `reply-failed`。 */
  failReply(space: MockSpace, subscriptionId: string, eventId: string, error: string): void {
    this.failedReplies.set(eventId, error);
    this.pushSpace(space.record.id, { type: "subscription", change: { type: "reply", subscriptionId, eventId, stage: "reply-failed", error } });
  }
  isObserved(spaceId: string): boolean { return this.#watch.spaces.has(spaceId); }
  setWatch(kind: "agents" | "list", on: boolean): void { this.#watch[kind] = on; }
  observe(spaceId: string, on: boolean): void {
    if (!on) { this.#watch.spaces.delete(spaceId); return; }
    this.#watch.spaces.add(spaceId);
    // 发送状态只走推送：订阅时把还没发出去的回复补推一次，一打开就能看到。
    if (this.failedReplies.size > 0) this.clock.schedule(() => this.replayFailedReplies(spaceId), 0);
  }
  replayFailedReplies(spaceId: string): void {
    const space = this.spaces.get(spaceId);
    for (const entry of space?.messages ?? []) {
      const error = entry.kind === "external" && entry.eventId ? this.failedReplies.get(entry.eventId) : undefined;
      if (error === undefined || !entry.eventId || !entry.subscriptionId) continue;
      this.pushSpace(spaceId, { type: "subscription", change: { type: "reply", subscriptionId: entry.subscriptionId, eventId: entry.eventId, stage: "reply-failed", error } });
    }
  }
  /** 模拟 Host 重启：让所有订阅者重新读现状。 */
  resync(): void {
    if (this.#watch.agents) this.clock.emit("agentsChanged", { type: "resync" });
    if (this.#watch.list) this.clock.emit("spacesChanged", { type: "resync" });
    for (const spaceId of this.#watch.spaces) this.clock.emit("spaceChanged", { spaceId, type: "resync" });
  }

  // ---------- 读 ----------

  require(spaceId: string): MockSpace {
    const space = this.spaces.get(spaceId);
    if (!space) throw new SpaceServiceError("NOT_FOUND", `没有这个 Space：${spaceId}。`);
    return space;
  }

  requireAgent(agentId: string): AgentRecord {
    const agent = this.agents.get(agentId);
    if (!agent) throw new SpaceServiceError("NOT_FOUND", `没有这个 Agent：${agentId}。`);
    return agent;
  }

  /** 左栏数字 = 没处理的审批 + 「留下」提议 + 订阅提议；已归档是 0。 */
  awaitingDecision(space: MockSpace): number {
    if (space.record.state === "archived") return 0;
    let count = space.record.keepSuggested?.length ?? 0;
    // 审批数直接读 mock 会话的待审批表：用户在会话里批准或拒绝后，下一次汇总自然少一条。
    for (const sessionId of this.sessionIdsOf(space)) count += this.clock.db.pendingApprovals.get(sessionId)?.length ?? 0;
    return count + space.proposals.filter((proposal) => proposal.status === "pending").length;
  }

  summary(space: MockSpace): SpaceSummary {
    const { record } = space;
    return {
      id: record.id, name: record.name, avatar: record.avatar, state: record.state, memberCount: record.members.length,
      awaitingDecision: this.awaitingDecision(space), ...(record.workDir ? { workDir: record.workDir } : {}), createdAt: record.createdAt, ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
    };
  }

  #state(space: MockSpace, key: string): SpaceMemberState {
    return space.states.get(key) ?? { status: space.record.state === "archived" ? "halted" : "idle" };
  }

  /** 状态表的键：本机成员按本机会话编号；远程成员没有本机会话（`sessionId` 是空串），按显示编号。 */
  stateKeyOf(member: SpaceMember): string {
    return member.location === "server" && member.sessionId === "" ? member.agentId : member.sessionId;
  }

  /** 打开成员的会话：本机成员是本机会话编号；远程成员按地址，带发往哪个服务（和界面同一份编码）。没有会话是 null。 */
  openKeyOf(member: SpaceMember): string | null {
    if (member.location !== "server") return member.sessionId;
    return member.address?.sessionId ? encodeSessionLocator({ hostId: member.address.hostId, sessionId: member.address.sessionId }) : null;
  }

  /** `markViewed` 的 `viewId`（本机会话编号，或远程成员绑定的 memberId）对应的状态键。 */
  stateKeyOfView(space: MockSpace, viewId: string): string | undefined {
    const remote = space.record.members.find((member) => member.binding?.memberId === viewId);
    if (remote) return this.stateKeyOf(remote);
    return [space.record.coordinator.sessionId, ...space.record.members.map((member) => member.sessionId)].includes(viewId) ? viewId : undefined;
  }

  memberView(space: MockSpace, member: SpaceMember): SpaceMemberView {
    const agent = this.requireAgent(member.agentId);
    // 远程成员的工作目录是对方建会话时定的，只显示；第一次调用之前没有。
    const workDir = member.location === "server" && member.address?.sessionId ? `/srv/${member.address.hostId}/work` : undefined;
    return { ...member, ...this.#state(space, this.stateKeyOf(member)), name: agent.name, description: agent.description, avatar: agent.avatar, local: agent.scope !== "global", ...(workDir ? { workDir } : {}) };
  }

  /**
   * 在成员面板里给远程成员发一句话（`spaces.sendMember`）。第一次调用才建对方那条会话，把 `address.sessionId` 补上；
   * 之后回一句话，状态回到「有结果」。返回调用号。
   */
  sendRemote(space: MockSpace, member: SpaceMember, input: string): string {
    const address = member.address;
    if (!address) throw new SpaceServiceError("CONFLICT", "这个成员没有地址。");
    let key = this.openKeyOf(member);
    let current = member;
    if (!key) {
      const session = createMockSession(this.clock.db, { hostId: address.hostId, title: input.slice(0, 20) });
      key = session.id;
      const raw = decodeSessionLocator(key)?.sessionId;
      current = { ...member, address: { ...address, ...(raw ? { sessionId: raw } : {}) } };
      space.record = { ...space.record, members: space.record.members.map((item) => (item === member ? current : item)) };
      this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
    }
    const session = this.clock.db.sessions.get(key);
    const stateKey = this.stateKeyOf(current);
    // 首次调用：调用版本从 0 变成大于 0，面板才开始显示过程。
    const before = space.states.get(stateKey);
    if (before?.remote && before.remote.version === 0) space.states.set(stateKey, { ...before, remote: { ...before.remote, version: 1 } });
    if (session) appendMockMessage(this.clock.db, session, "user", input, this.nextId("remote-run"));
    this.setStatus(space, stateKey, "working");
    this.clock.schedule(() => {
      const target = this.clock.db.sessions.get(key!);
      if (target) appendMockMessage(this.clock.db, target, "assistant", "收到，已经按这条说明去做了。", this.nextId("remote-run"));
      this.setStatus(space, stateKey, "has-result");
    }, 1_500);
    return this.nextId("call");
  }

  /** 改远程成员自己的权限（`spaces.setMemberPermission`）：请求版本落后就返回现有的，标 stale；否则按连接上限收紧后生效，版本加一。 */
  setRemotePermission(space: MockSpace, member: SpaceMember, mode: PermissionMode, version: number): { permissionMode: PermissionMode; version: number; stale?: boolean } {
    const current = member.permissionVersion ?? 0;
    const currentMode = member.permissionMode ?? MOCK_REMOTE_CEILING;
    if (version < current) return { permissionMode: currentMode, version: current, stale: true };
    const permissionMode: PermissionMode = mode === "full-access" ? MOCK_REMOTE_CEILING : mode;
    const next = current + 1;
    space.record = { ...space.record, members: space.record.members.map((item) => (item === member ? { ...item, permissionMode, permissionVersion: next } : item)) };
    this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
    return { permissionMode, version: next };
  }

  detail(space: MockSpace): SpaceDetail {
    return {
      space: space.record,
      coordinator: { ...space.record.coordinator, ...this.#state(space, space.record.coordinator.sessionId) },
      members: space.record.members.map((member) => this.memberView(space, member)),
    };
  }

  agentDetail(agent: AgentRecord): AgentDetail {
    const spaces = [...this.spaces.values()].flatMap((space) => {
      const member = space.record.members.find((item) => item.agentId === agent.id);
      return member ? [{ spaceId: space.record.id, spaceName: space.record.name, sessionId: member.sessionId, role: "worker" as const }] : [];
    });
    const config: AgentConfigSummary = agent.id === "agt_my"
      ? { bundles: ["文件读写", "终端", "出周报"], contextFiles: ["AGENTS.md", "先说结论.md", "周报格式.md"] }
      : { bundles: ["文件读写", "终端"], contextFiles: ["AGENTS.md"] };
    const recentSessions = [...this.clock.db.sessions.values()]
      .filter((session) => session.ownerAgentId === agent.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5)
      .map((session) => ({ sessionId: session.id, ...(session.title ? { title: session.title } : {}), updatedAt: session.updatedAt, ...(session.space ? { spaceId: session.space.spaceId } : {}) }));
    return { agent, config, spaces, recentSessions };
  }

  sessionCountOf(agentId: string): number {
    return [...this.clock.db.sessions.values()].filter((session) => session.ownerAgentId === agentId).length;
  }

  // ---------- 写：Space、成员、会话 ----------

  newSession(spaceId: string, role: "coordinator" | "worker", agentId: string | undefined, title: string, workspaceRoot?: string): MockSession {
    const session = createMockSession(this.clock.db, { id: this.nextId(`ses_${spaceId}`), title, ...(workspaceRoot ? { workspaceRoot } : {}) });
    session.space = { spaceId, role };
    if (agentId) session.ownerAgentId = agentId;
    // Space 里的会话照 Space 的统一权限建（缺字段按「替我审批」），和真实服务一致。
    session.permissionMode = this.spaces.get(spaceId)?.record.memberPermission ?? "auto-review";
    return session;
  }

  /**
   * 一条会话的权限变了：记下；切到「完全权限」时，它排着的审批作废（和真实 Host 一样重新判断，mock 里当作都通过），
   * 「等你决定」随之清掉，托盘里它的审批就消失了。
   */
  applySessionPermission(sessionId: string, mode: PermissionMode): void {
    const db = this.clock.db;
    const session = db.sessions.get(sessionId);
    if (session) session.permissionMode = mode;
    const spaceId = session?.space?.spaceId;
    const space = spaceId ? this.spaces.get(spaceId) : undefined;
    if (!space || mode !== "full-access") return;
    db.pendingApprovals.delete(sessionId);
    if (space.states.get(sessionId)?.status === "awaiting-decision") {
      this.setStatus(space, sessionId, "working");
      this.refreshAwaiting(space);
    }
  }

  emptySpace(record: SpaceRecord): MockSpace {
    const space: MockSpace = { record: { memberPermission: "auto-review", ...record }, states: new Map(), board: { version: 0, tasks: [], notices: [] }, messages: [], library: [], subscriptions: [], proposals: [] };
    this.spaces.set(record.id, space);
    return space;
  }

  /** 改记录并推 `space-changed` 和列表的 updated。 */
  replaceRecord(space: MockSpace, patch: Partial<SpaceRecord>): SpaceRecord {
    space.record = { ...space.record, ...patch };
    this.pushSpace(space.record.id, { type: "space-changed", space: space.record });
    this.pushList({ type: "updated", summary: this.summary(space) });
    return space.record;
  }

  setStatus(space: MockSpace, sessionId: string, status: MemberStatus, extra: { pendingInbox?: number } = {}): void {
    const member = space.record.members.find((item) => this.stateKeyOf(item) === sessionId);
    // 远程成员的连接和计数（remote）跟着状态走：沿用原来的，只改变状态。
    const remote = space.states.get(sessionId)?.remote;
    space.states.set(sessionId, { status, ...extra, ...(remote ? { remote } : {}) });
    this.pushSpace(space.record.id, { type: "member-status", sessionId: member?.sessionId ?? sessionId, ...(member ? { agentId: member.agentId } : {}), role: member ? "worker" : "coordinator", state: space.states.get(sessionId)! });
  }

  /** 这个 Space 里所有有会话的对象的会话 key（远程成员按地址的 key，没有会话的不在内）。 */
  sessionIdsOf(space: MockSpace): string[] {
    return [space.record.coordinator.sessionId, ...space.record.members.flatMap((member) => this.openKeyOf(member) ?? [])];
  }

  /** 审批、提议这类影响「等你决定」的东西变了：重算并推列表更新。 */
  refreshAwaiting(space: MockSpace): void {
    this.pushList({ type: "updated", summary: this.summary(space) });
  }

  addMessage(space: MockSpace, entry: Omit<SpaceMessageIndexEntry, "seq" | "id" | "at"> & { at?: string }): SpaceMessageIndexEntry {
    const seq = (space.messages.at(-1)?.seq ?? 0) + 1;
    const full: SpaceMessageIndexEntry = { ...entry, seq, id: `msg_${space.record.id}_${seq}`, at: entry.at ?? iso() };
    space.messages.push(full);
    this.pushSpace(space.record.id, { type: "message", entry: full });
    return full;
  }

  /** 看板的一次变化：改任务、加通知；带顺序号，和真实服务一样推 `board-changed`。 */
  boardChange(space: MockSpace, body: BoardChangeBody, by: BoardChange["by"], at = iso()): void {
    const seq = ++space.board.version;
    const change = { ...body, seq, at, by } as BoardChange;
    // 和真实看板一样：第一次标成完成时记 `doneAt`，之后改回别的状态再做完也不更新。
    if (change.type === "task-added") space.board.tasks.push(change.task.status === "done" && !change.task.doneAt ? { ...change.task, doneAt: at } : change.task);
    else if (change.type === "task-updated") {
      space.board.tasks = space.board.tasks.map((task) => {
        if (task.id !== change.taskId) return task;
        const doneAt = task.doneAt ?? change.task.doneAt ?? (change.task.status === "done" ? at : undefined);
        return doneAt ? { ...change.task, doneAt } : change.task;
      });
    }
    else if (change.type === "tasks-planned") space.board.tasks.push(...change.tasks.map((task) => ({ ...task, planSeq: seq })));
    else if (change.type === "tasks-cancelled") {
      const ids = new Set(change.taskIds);
      space.board.tasks = space.board.tasks.map((task) => !ids.has(task.id) ? task : {
        ...task, status: "cancelled" as const, updatedAt: at,
        ...(task.id === change.taskId && change.note !== undefined ? { note: change.note } : {}),
      });
    }
    else if (change.type === "notice-added") space.board.notices.push(change.notice);
    else space.board.notices = space.board.notices.map((notice) => (notice.id === change.noticeId ? change.notice : notice));
    this.pushSpace(space.record.id, { type: "board-changed", change });
  }

  suggestKeep(space: MockSpace, agentId: string): void {
    const list = space.record.keepSuggested ?? [];
    if (list.includes(agentId)) return;
    this.replaceRecord(space, { keepSuggested: [...list, agentId] });
    this.pushSpace(space.record.id, { type: "keep-suggested", agentId });
  }

  propose(space: MockSpace, proposal: Omit<SubscriptionProposal, "id" | "spaceId" | "proposedAt" | "status">): SubscriptionProposal {
    const full: SubscriptionProposal = { ...proposal, id: this.nextId("prop"), spaceId: space.record.id, proposedAt: iso(), status: "pending" };
    space.proposals.push(full);
    this.pushSpace(space.record.id, { type: "subscription", change: { type: "proposed", proposal: full } });
    this.pushList({ type: "updated", summary: this.summary(space) });
    return full;
  }

  addMember(space: MockSpace, agentId: string, addedBy: "user" | "coordinator"): AddMemberResult {
    const agent = this.requireAgent(agentId);
    const target = agent.origin === "server" ? serverAgentAddress(agent.id) : null;
    if (target) {
      // 远程成员：没有本机会话，第一次调用之前对方也没有会话（地址里没有 sessionId）。
      const binding: MemberBinding = { pairingId: `pair-${target.hostId}`, ownerHostId: "mock-local", spaceId: space.record.id, memberId: this.nextId("join"), hostId: target.hostId, agentId: target.agentId };
      const member: SpaceMember = {
        agentId, sessionId: "", addedBy, location: "server", serverMode: "agent", joinedAt: iso(), binding, address: { hostId: target.hostId, agentId: target.agentId },
        permissionMode: space.record.memberPermission ?? "auto-review", permissionVersion: 0,
      };
      space.record = { ...space.record, members: [...space.record.members, member] };
      space.states.set(agentId, { status: "idle", remote: remoteStatus() });
      this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
      this.pushList({ type: "updated", summary: this.summary(space) });
      return { member, agent, created: false };
    }
    const session = this.newSession(space.record.id, "worker", agentId, agent.name, space.record.workDir);
    const member: SpaceMember = { agentId, sessionId: session.id, addedBy, location: "local", joinedAt: iso() };
    space.record = { ...space.record, members: [...space.record.members, member] };
    space.states.set(session.id, { status: "idle" });
    this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
    this.pushList({ type: "updated", summary: this.summary(space) });
    return { member, agent, created: false };
  }

  setServerMode(space: MockSpace, agentId: string, mode: "agent" | "hand"): void {
    const member = space.record.members.find((item) => item.agentId === agentId);
    if (!member) throw new SpaceServiceError("NOT_MEMBER", `这个 Agent 不在这个 Space 里：${agentId}。`);
    if (member.location !== "server") throw new SpaceServiceError("CONFLICT", "只有服务器成员能在 Agent 和手之间切换。");
    // 服务也拒绝给别的实例切换角色：只有服务器的默认 Agent 成员能切。
    if (member.address?.agentId !== "agt_main") throw new SpaceServiceError("CONFLICT", "只有服务器的默认 Agent 能在 Agent 和手之间切换。");
    space.record = { ...space.record, members: space.record.members.map((item) => (item === member ? { ...item, serverMode: mode } : item)) };
    this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
  }

  removeMember(space: MockSpace, agentId: string): void {
    const member = space.record.members.find((item) => item.agentId === agentId);
    if (!member) throw new SpaceServiceError("NOT_MEMBER", `这个 Agent 不在这个 Space 里：${agentId}。`);
    // 移出时留下名字和头像，统计和库还要写它；它交付过的文件照样留在库里，只是标成已移出。
    const who = this.agents.get(agentId);
    const removed = { agentId, sessionId: member.sessionId, ...(member.binding ? { binding: member.binding } : {}), ...(member.address ? { address: member.address } : {}), name: who?.name ?? agentId, avatar: who?.avatar ?? 0, removedAt: iso() };
    space.record = {
      ...space.record,
      members: space.record.members.filter((item) => item !== member),
      removedMembers: [...(space.record.removedMembers ?? []), removed],
      keepSuggested: space.record.keepSuggested?.filter((id) => id !== agentId),
    };
    space.library = space.library.map((entry) => (entry.deliveredBy.agentId === agentId ? { ...entry, deliveredBy: { ...entry.deliveredBy, removed: true } } : entry));
    space.states.delete(this.stateKeyOf(member));
    this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
    this.pushSpace(space.record.id, { type: "space-changed", space: space.record });
    this.pushList({ type: "updated", summary: this.summary(space) });
  }

  /**
   * 远程成员的审批决定落到执行方后的收据：决定、实际生效的权限和版本记在同一份里。
   * mock 的连接上限是「自动」（default）：点「完全权限」得到的生效模式仍是 default，成员记录只在版本更新时才改。
   * 返回 undefined 表示这条审批不属于远程成员。
   */
  settleRemoteApproval(sessionKey: string, requestId: string, decision: ApprovalReceipt["decision"]): ApprovalReceipt | undefined {
    for (const space of this.spaces.values()) {
      const member = space.record.members.find((item) => this.openKeyOf(item) === sessionKey);
      if (!member?.binding || !member.address?.sessionId) continue;
      const version = (member.permissionVersion ?? 0) + (decision === "full-access" ? 1 : 0);
      const permissionMode: PermissionMode = decision === "full-access" ? MOCK_REMOTE_CEILING : member.permissionMode ?? MOCK_REMOTE_CEILING;
      if (decision === "full-access") {
        space.record = { ...space.record, members: space.record.members.map((item) => (item === member ? { ...item, permissionMode, permissionVersion: version } : item)) };
        this.pushSpace(space.record.id, { type: "members-changed", members: space.record.members.map((item) => this.memberView(space, item)) });
      }
      const waiting = this.clock.db.pendingApprovals.get(sessionKey)?.length ?? 0;
      // 这条处理掉之后没有别的在等，成员回到「运行中」。
      if (waiting === 0 && space.states.get(this.stateKeyOf(member))?.status === "awaiting-decision") this.setStatus(space, this.stateKeyOf(member), "working");
      this.refreshAwaiting(space);
      return { binding: member.binding, sessionId: member.address.sessionId, callId: `call-${requestId}`, approvalId: requestId, requestId, decision, permissionMode, version };
    }
    return undefined;
  }

  activeSpace(spaceId: string): MockSpace {
    const space = this.require(spaceId);
    if (space.record.state === "archived") throw new SpaceServiceError("ARCHIVED", "这个 Space 已归档，取回后才能改。");
    return space;
  }

  /** 全局名册，「我的 Agent」排第一，其余按创建时间。 */
  globalAgents(): AgentRecord[] {
    return [...this.agents.values()].filter((agent) => agent.scope === "global")
      .sort((a, b) => Number(b.origin === "migrated") - Number(a.origin === "migrated") || a.createdAt.localeCompare(b.createdAt));
  }

  channelStatus(channel: Pick<ChannelView, "id" | "spaceId">): ChannelStatus {
    if (!channel.spaceId) return { state: "idle" };
    if (this.spaces.get(channel.spaceId)?.record.state === "archived") return { state: "space-archived" };
    return this.channelHealth.get(channel.id) ?? { state: "connected" };
  }

  channelView(channel: Omit<ChannelView, "status">): ChannelView {
    return { ...channel, status: this.channelStatus(channel) };
  }

  savedSubscription(view: SubscriptionView, generatedSecret?: string): SubscriptionSaved {
    return generatedSecret ? { ...view, generatedSecret } : view;
  }
}

const stores = new WeakMap<object, MockSpaceStore>();

/** 同一个 mock bridge 里默认实现和场景共用一份 store（按 `db` 找）。 */
export function mockSpaceStoreOf(clock: MockClock): MockSpaceStore {
  let store = stores.get(clock.db);
  if (!store) {
    store = new MockSpaceStore(clock);
    stores.set(clock.db, store);
  }
  return store;
}

export const MOCK_SOURCE_DEFINITIONS = MOCK_SOURCES;

/** 把一次调用里抛的错转成结果信封，和主进程同一个转换。 */
export async function mockCall<T>(run: () => Promise<T> | T): Promise<SpaceCallResult<T>> {
  try {
    return ok(await run());
  } catch (error) {
    return toSpaceCallFailure(error);
  }
}
