// Space 界面的纯函数：成员状态文案与分组、标签、一句话、事件时间线。不碰 store，不依赖 React。
import type {
  BoardSnapshot, BoardTask, BoardTaskStatus, MemberStatus, SpaceDetail, SpaceMemberView, SpaceMessageIndexEntry, SpaceParty,
  SpaceResultOutcome, SubscriptionProposal, SubscriptionView,
} from "@actspace/shared";
import { boardTreeOf } from "./board-tree";
import { memberSessionKey } from "./remote-member";
import type { SpaceModel } from "./space-store";

/** 标签 key：协调 Agent 固定一个，成员用 agentId。 */
export const COORD_TAB = "coordinator";
export type TabKey = string;

export const STATUS_LABEL: Record<MemberStatus, string> = {
  "awaiting-decision": "等你决定", error: "出错", working: "运行中", "has-result": "有结果", idle: "空闲", stopped: "已停下", halted: "停住",
};
/** 成员面板分组顺序（规范 10.3）。 */
export const GROUP_ORDER: readonly MemberStatus[] = ["awaiting-decision", "error", "working", "has-result", "stopped", "idle", "halted"];
/** 状态胶囊的顺序：等你决定另算，其余按这个；已停下、停住不出胶囊。 */
export const PILL_ORDER: readonly MemberStatus[] = ["error", "working", "has-result", "idle"];

export const OUTCOME_LABEL: Record<SpaceResultOutcome, string> = {
  done: "做完一轮", failed: "失败", "step-limit": "卡住", "approval-wait": "卡住", stopped: "被你停下", interrupted: "被打断",
};

export const TASK_STATUS_LABEL: Record<BoardTaskStatus, string> = {
  planned: "待派", assigned: "已派", "in-progress": "进行中", done: "做完", blocked: "卡住", cancelled: "取消",
};

// ---------- 成员与标签 ----------

export type TabInfo = {
  readonly key: TabKey;
  /** 打开这个标签用的会话。远程成员按地址（带发往哪个服务），第一次调用之前没有会话，是 null。 */
  readonly sessionId: string | null;
  readonly agentId: string | null;
  readonly name: string;
  readonly status: MemberStatus;
  readonly member: SpaceMemberView | null;
};

export function tabInfo(detail: SpaceDetail, key: TabKey): TabInfo | null {
  if (key === COORD_TAB) {
    return { key, sessionId: detail.space.coordinator.sessionId, agentId: null, name: "协调 Agent", status: detail.coordinator.status, member: null };
  }
  const member = detail.members.find((item) => item.agentId === key);
  if (!member) return null;
  return { key, sessionId: memberSessionKey(member), agentId: member.agentId, name: member.name, status: member.status, member };
}

export function tabKeyOfSession(detail: SpaceDetail, sessionId: string): TabKey | null {
  if (detail.space.coordinator.sessionId === sessionId) return COORD_TAB;
  return detail.members.find((member) => memberSessionKey(member) === sessionId)?.agentId ?? null;
}

/** 标签上的点：只认等你决定 / 出错 / 有结果；其余不画（规范第 6 节）。 */
export type TabDot = "awaiting" | "error" | "result";
export function tabDot(status: MemberStatus): TabDot | null {
  switch (status) {
    case "awaiting-decision": return "awaiting";
    case "error": return "error";
    case "has-result": return "result";
    default: return null;
  }
}

export type MemberGroup = { readonly status: MemberStatus; readonly members: readonly SpaceMemberView[] };
export function groupMembers(members: readonly SpaceMemberView[]): MemberGroup[] {
  return GROUP_ORDER.map((status) => ({ status, members: members.filter((member) => member.status === status) })).filter((group) => group.members.length > 0);
}

/** 状态胶囊（第 9 节）：等你决定的数由审批托盘数据给（不含当前成员）；其余每种状态按成员数，0 不显示。 */
export function pillCounts(detail: SpaceDetail): { status: MemberStatus; count: number }[] {
  // 协调 Agent 有自己的固定标签，不在右栏成员组里。
  return PILL_ORDER.map((status) => ({ status, count: detail.members.filter((item) => item.status === status).length })).filter((pill) => pill.count > 0);
}

// ---------- 成员一句话（规范 10.3 / 21） ----------

export function memberLine(member: SpaceMemberView, board: BoardSnapshot | null): string {
  // 从树里按成员取，不为每个成员把整块看板过一遍。
  const mine = board ? boardTreeOf(board.tasks).tasksOf(member.agentId) : [];
  const latestDone = [...mine].filter((task) => task.status === "done").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  switch (member.status) {
    case "halted": return "停住了，取回后恢复";
    case "awaiting-decision": return "等你批准一个操作";
    case "working": return mine.find((task) => task.status === "in-progress")?.title ?? mine.find((task) => task.status === "assigned")?.title ?? "正在运行";
    case "has-result": return latestDone ? `✓ ${latestDone.title}` : "✓ 做完了一轮";
    case "stopped": return `已停下 · ${member.pendingInbox ?? 0} 封来信等处理`;
    case "error": return "上一轮失败了";
    case "idle": return latestDone ? `上次：${latestDone.title}` : mine.length === 0 ? "还没有活" : `上次：${mine[mine.length - 1]?.title ?? ""}`;
  }
}

// ---------- 对方是谁 ----------

export type ResolvedParty =
  | { readonly kind: "user" }
  | { readonly kind: "coordinator"; readonly key: TabKey; readonly name: string }
  | { readonly kind: "agent"; readonly key: TabKey; readonly name: string; readonly avatar: number | null; readonly local: boolean; readonly deleted: boolean }
  | { readonly kind: "external"; readonly source: string; readonly name: string };

/** 平台给用户的内部 id（飞书 open_id `ou_…` 等）。早期飞书消息把它存成了名字，又长又认不出人，不给人看。 */
const OPAQUE_USER_ID = /^o[unc]_[0-9a-z]{16,}$/i;
export const isOpaqueUserId = (name: string | undefined): boolean => !!name && OPAQUE_USER_ID.test(name);

/**
 * 外部发送人的名字。没有名字、名字就是来源 id（如定时写进来的 `schedule`），或是平台内部的用户 id 时，
 * 用兜底的名字（渠道名或来源的显示名），不把内部 id 露给用户（规范消息流收敛 4.3）。
 */
export function externalSenderName(party: { readonly source: string; readonly name?: string }, sourceLabel?: (source: string) => string | undefined): string {
  if (party.name && party.name !== party.source && !isOpaqueUserId(party.name)) return party.name;
  return sourceLabel?.(party.source) ?? party.source;
}

export function resolveParty(detail: SpaceDetail, party: SpaceParty, sourceLabel?: (source: string) => string | undefined): ResolvedParty {
  switch (party.kind) {
    case "user": return { kind: "user" };
    case "coordinator": return { kind: "coordinator", key: COORD_TAB, name: "协调 Agent" };
    case "external": return { kind: "external", source: party.source, name: externalSenderName(party, sourceLabel) };
    case "agent": {
      const member = detail.members.find((item) => item.agentId === party.agentId);
      return member
        ? { kind: "agent", key: member.agentId, name: member.name, avatar: member.avatar, local: member.local, deleted: false }
        : { kind: "agent", key: party.agentId, name: party.name ?? "已删除的 Agent", avatar: null, local: false, deleted: true };
    }
  }
}

export const partyKey = (party: SpaceParty): TabKey | null => (party.kind === "coordinator" ? COORD_TAB : party.kind === "agent" ? party.agentId : null);

// ---------- 事件时间线 ----------

export type KeepState = "pending" | "kept" | "dismissed";

type Base = { readonly key: string; readonly at: string; readonly involves: readonly TabKey[] };
/** 派给了人的任务。 */
export type AssignedTask = BoardTask & { readonly assignee: string };
const isAssigned = (task: BoardTask): task is AssignedTask => task.assignee !== undefined;

export type SpaceEvent =
  | (Base & { readonly type: "mail"; readonly entry: SpaceMessageIndexEntry })
  | (Base & { readonly type: "result"; readonly entry: SpaceMessageIndexEntry })
  | (Base & { readonly type: "remind"; readonly entry: SpaceMessageIndexEntry })
  | (Base & { readonly type: "external"; readonly entry: SpaceMessageIndexEntry; readonly reply: SpaceMessageIndexEntry | null })
  | (Base & { readonly type: "reply"; readonly entry: SpaceMessageIndexEntry })
  | (Base & { readonly type: "dispatch"; readonly task: AssignedTask })
  | (Base & { readonly type: "board"; readonly text: string; readonly task: AssignedTask | null })
  /** 协调 Agent 一次记下的一批任务（`board_plan`）：动态里算一行。`taskId` 是这一批的第一条，点这一行时看板定位到它。 */
  | (Base & { readonly type: "plan"; readonly count: number; readonly taskId: string })
  | (Base & { readonly type: "join"; readonly member: SpaceMemberView })
  | (Base & { readonly type: "keep"; readonly agentId: string; readonly state: KeepState })
  | (Base & { readonly type: "proposal"; readonly proposal: SubscriptionProposal });

function involvesOf(entry: SpaceMessageIndexEntry): TabKey[] {
  const keys = [entry.from, ...entry.to].map(partyKey).filter((key): key is TabKey => key !== null);
  return [...new Set(keys)];
}

/** 待处理的卡放在最底下：时间用普通四位年份的 ISO 串，字符串比较才和真实时间排在一起（不要用 Date 的极限值，它以 + 开头会排到最前）。 */
const FAR_FUTURE_KEEP = "9999-12-31T23:59:59.999Z";
const FAR_FUTURE_PROPOSAL = "9999-12-31T23:59:59.998Z";

/** 把消息流水、看板、成员加入、提议合成一条时间线（升序）。动态面板和各个对话都从它里面挑。 */
export function buildEvents(model: SpaceModel): SpaceEvent[] {
  const detail = model.detail;
  if (!detail) return [];
  const events: SpaceEvent[] = [];
  const entries = model.messages.status === "ready" ? model.messages.value : [];
  const replies = new Map<string, SpaceMessageIndexEntry>();
  for (const entry of entries) if (entry.kind === "reply" && entry.eventId) replies.set(entry.eventId, entry);
  const externalIds = new Set(entries.filter((entry) => entry.kind === "external" && entry.eventId).map((entry) => entry.eventId as string));

  for (const entry of entries) {
    const key = `msg:${entry.id}`;
    const base = { key, at: entry.at, involves: involvesOf(entry) };
    if (entry.kind === "agent") {
      if (entry.from.kind === "user") continue; // 用户自己说的话是对话里的用户消息，不是信
      events.push({ ...base, type: "mail", entry });
    } else if (entry.kind === "result") {
      events.push({ ...base, type: entry.outcome === "approval-wait" ? "remind" : "result", entry });
    } else if (entry.kind === "external") {
      events.push({ ...base, involves: [COORD_TAB], type: "external", entry, reply: entry.eventId ? replies.get(entry.eventId) ?? null : null });
    } else if (entry.kind === "reply" && !(entry.eventId && externalIds.has(entry.eventId))) {
      events.push({ ...base, involves: [COORD_TAB], type: "reply", entry });
    }
  }

  if (model.board.status === "ready") {
    const plans = new Map<number, { first: BoardTask; count: number }>();
    for (const task of model.board.value.tasks) {
      if (task.planSeq !== undefined) {
        const plan = plans.get(task.planSeq);
        if (plan) plan.count += 1;
        else plans.set(task.planSeq, { first: task, count: 1 });
      }
      // 还没派人的任务（待派、分组）不是谁的事件。
      if (!isAssigned(task)) continue;
      // 计划好之后才派的、换过人的，派活的时间是派给现在这个人的时间。
      events.push({ key: `task:${task.id}`, at: task.assignedAt ?? task.createdAt, involves: [COORD_TAB, task.assignee], type: "dispatch", task });
      if (task.updatedAt !== task.createdAt && task.status !== "assigned") {
        const note = task.note ? `：${task.note}` : "";
        events.push({ key: `task-update:${task.id}`, at: task.updatedAt, involves: [COORD_TAB, task.assignee], type: "board", text: `${task.id} ${TASK_STATUS_LABEL[task.status]}${note}`, task });
      }
    }
    for (const [seq, plan] of plans) {
      events.push({ key: `plan:${seq}`, at: plan.first.createdAt, involves: [COORD_TAB], type: "plan", count: plan.count, taskId: plan.first.id });
    }
    for (const notice of model.board.value.notices) {
      const author = notice.author.kind === "coordinator" ? COORD_TAB : notice.author.agentId;
      events.push({ key: `notice:${notice.id}`, at: notice.createdAt, involves: [author, ...detail.members.map((member) => member.agentId)], type: "board", text: `发了通知：${notice.text}`, task: null });
    }
  }

  for (const member of detail.members) {
    events.push({ key: `join:${member.agentId}`, at: member.joinedAt, involves: [COORD_TAB, member.agentId], type: "join", member });
  }

  // 「留下」卡：提议中（还在 keepSuggested）、已不用（在 keepDismissed）、已留下（这次打开期间提议过，现在已是全局）。
  const suggested = new Set(detail.space.keepSuggested ?? []);
  const dismissed = new Set(detail.space.keepDismissed ?? []);
  const anchor = (agentId: string): string => {
    const last = [...entries].reverse().find((entry) => entry.kind === "result" && entry.from.kind === "agent" && entry.from.agentId === agentId);
    return last?.at ?? detail.members.find((member) => member.agentId === agentId)?.joinedAt ?? new Date(0).toISOString();
  };
  const keepIds = new Set([...suggested, ...dismissed, ...model.everSuggestedKeep]);
  for (const agentId of keepIds) {
    const member = detail.members.find((item) => item.agentId === agentId);
    if (!member) continue;
    const state: KeepState = suggested.has(agentId) ? "pending" : !member.local ? "kept" : "dismissed";
    if (state === "dismissed" && !dismissed.has(agentId)) continue;
    // 待处理的放在最底下（它在等你）；处理过的跟着它做完的那一轮。
    events.push({ key: `keep:${agentId}`, at: state === "pending" ? FAR_FUTURE_KEEP : anchor(agentId), involves: [COORD_TAB], type: "keep", agentId, state });
  }

  if (model.proposals.status === "ready") {
    for (const proposal of model.proposals.value) {
      events.push({ key: `proposal:${proposal.id}`, at: proposal.status === "pending" ? FAR_FUTURE_PROPOSAL : proposal.proposedAt, involves: [COORD_TAB], type: "proposal", proposal });
    }
  }

  return events.sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

/** 旧流水（没有 `taskId`）认派活自动发的信：任务创建之后这么久之内发出的那一封。 */
export const LEGACY_DISPATCH_MAIL_WINDOW_MS = 5_000;

/**
 * 哪些信是派活时自动发的（设计规范 4.5）：信的事件 key → 任务号。
 * 新流水看 `entry.taskId`（任务要在看板里、收信人是它现在的负责人才算，否则这封信没有可合并的派活行，照常当一封信）；
 * 旧流水没有这个字段：协调 Agent 发的、收信人只有这条任务的负责人、时间在任务创建之后 5 秒内的最早一封没被认领的信。
 * 每条任务最多认领一封。工作量和事件数成正比，只在事件列表变化时算一次。
 */
export function dispatchMailLinks(events: readonly SpaceEvent[]): ReadonlyMap<string, string> {
  const tasks = new Map<string, BoardTask>();
  const mails: Extract<SpaceEvent, { type: "mail" }>[] = [];
  for (const event of events) {
    if (event.type === "dispatch") tasks.set(event.task.id, event.task);
    else if (event.type === "mail") mails.push(event);
  }
  const links = new Map<string, string>();
  if (tasks.size === 0 || mails.length === 0) return links;
  const claimed = new Set<string>();
  const legacy: Extract<SpaceEvent, { type: "mail" }>[] = [];
  for (const mail of mails) {
    const taskId = mail.entry.taskId;
    if (taskId !== undefined) {
      // 任务换过人之后，发给前一个负责人的那封信不并进派活行：派活行现在是给新负责人的。
      const assignee = tasks.get(taskId)?.assignee;
      if (assignee !== undefined && mail.entry.to.some((party) => party.kind === "agent" && party.agentId === assignee)) { links.set(mail.key, taskId); claimed.add(taskId); }
    } else if (mail.entry.from.kind === "coordinator" && mail.entry.to.length === 1 && mail.entry.to[0]?.kind === "agent") {
      legacy.push(mail);
    }
  }
  if (legacy.length === 0) return links;
  const byCreated = [...tasks.values()].filter((task) => !claimed.has(task.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const task of byCreated) {
    const created = Date.parse(task.createdAt);
    if (!Number.isFinite(created)) continue;
    const match = legacy.find((mail) => {
      if (links.has(mail.key)) return false;
      const to = mail.entry.to[0];
      const delay = Date.parse(mail.entry.at) - created;
      return to?.kind === "agent" && to.agentId === task.assignee && delay >= 0 && delay <= LEGACY_DISPATCH_MAIL_WINDOW_MS;
    });
    if (match) links.set(match.key, task.id);
  }
  return links;
}

const COORD_TYPES: ReadonlySet<SpaceEvent["type"]> = new Set(["mail", "result", "external", "reply", "dispatch", "join", "keep", "proposal"]);
const MEMBER_TYPES: ReadonlySet<SpaceEvent["type"]> = new Set(["mail", "dispatch", "board"]);

/**
 * 某个标签的消息流里要插进去的 Space 块（设计规范第 3、5 节）。
 * 协调 Agent：不画提醒、处理过的「留下」和订阅提议、派活自动发的信；成员：不画看板任务更新、派活自动发的信。
 * `links` 是 `dispatchMailLinks` 的结果；不给就现算。
 */
export function conversationEvents(events: readonly SpaceEvent[], tab: TabKey, links: ReadonlyMap<string, string> = dispatchMailLinks(events)): SpaceEvent[] {
  if (tab === COORD_TAB) {
    // 看板通知不挂任务，发给全体：谁发的协调 Agent 都画。
    return events.filter((event) => (event.type === "board" ? event.task === null : COORD_TYPES.has(event.type) && event.involves.includes(COORD_TAB)) && !links.has(event.key)
      && (event.type !== "keep" || event.state === "pending") && (event.type !== "proposal" || event.proposal.status === "pending"));
  }
  return events.filter((event) => MEMBER_TYPES.has(event.type) && event.involves.includes(tab) && !links.has(event.key) && (event.type !== "board" || event.task === null));
}

/** 两人之间有明确方向的记录。加入、全员通知和审批提醒即使恰好涉及两人也不是双方往来。 */
function isDirectExchange(event: SpaceEvent): boolean {
  if (event.type === "dispatch" || (event.type === "board" && event.task)) return true;
  return (event.type === "mail" || event.type === "result") && event.entry.to.length === 1;
}

/** 只反转动态的副本，对话仍使用 buildEvents 的升序。 */
export function feedEvents(events: readonly SpaceEvent[], filter: ReadonlySet<TabKey>, oldest?: string): SpaceEvent[] {
  return events.filter((event) => {
    if (oldest && event.at < oldest && !("entry" in event)) return false;
    if (event.type === "keep" || event.type === "proposal") return false;
    if (!filter.size) return true;
    if (filter.size === 1) return event.involves.some((key) => filter.has(key));
    return isDirectExchange(event) && event.involves.length === 2 && event.involves.every((key) => filter.has(key));
  }).reverse();
}

// ---------- 提议摘要、订阅查找 ----------

/** 只认投递时选定的主订阅 id；当前来源唯一也不能证明旧流水的历史归属。 */
export function subscriptionForSource(subscriptions: readonly SubscriptionView[], _source: string, subscriptionId?: string): SubscriptionView | null {
  return subscriptionId === undefined ? null : subscriptions.find((subscription) => subscription.id === subscriptionId) ?? null;
}
