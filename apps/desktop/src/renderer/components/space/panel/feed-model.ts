// 动态面板的纯函数：把一个事件翻成一行要显示的东西（谁 → 谁、小标签、正文），以及点击后去哪。不碰 store，不依赖 React。
import type { SpaceDetail, SpaceParty } from "@actspace/shared";
import {
  COORD_TAB, OUTCOME_LABEL, resolveParty, type ResolvedParty, type SpaceEvent, type TabKey,
} from "../model/space-selectors";
import type { ReplyStage } from "../model/space-store";

export type FeedTone = "ok" | "warn" | "danger" | "muted";
export type FeedTag = { readonly label: string; readonly tone: FeedTone };
export type ReplyState = "pending" | "sent" | "failed";

export type FeedLine = {
  readonly from: SpaceParty;
  readonly to: readonly SpaceParty[];
  readonly text: string;
  readonly tag: FeedTag | null;
  /** 通知给全体：接收者画成一个「全部」图块，不逐个画头像。 */
  readonly toAll?: boolean;
  /** 加入：只画新成员头像，没有箭头和名字行。 */
  readonly solo?: boolean;
  /** 派活和任务更新：任务号单独画成小块，正文不再带「T1：」。 */
  readonly taskId?: string;
  /** 对外回复的发送状态（只有对外回复有）。 */
  readonly reply?: { readonly state: ReplyState; readonly error?: string };
};

const COORDINATOR: SpaceParty = { kind: "coordinator" };
const USER: SpaceParty = { kind: "user" };
const keyParty = (key: TabKey): SpaceParty => (key === COORD_TAB ? COORDINATOR : { kind: "agent", agentId: key });

const OUTCOME_TONE: Record<string, FeedTone> = {
  done: "ok", failed: "danger", "step-limit": "warn", "approval-wait": "warn", stopped: "muted", interrupted: "muted",
};

export const REPLY_STATE_LABEL: Record<ReplyState, string> = { pending: "发送中", sent: "已发", failed: "失败" };

function replyOf(eventId: string | undefined, stages: ReadonlyMap<string, ReplyStage>): { state: ReplyState; error?: string } {
  const stage = eventId ? stages.get(eventId) : undefined;
  if (stage?.stage === "reply-pending") return { state: "pending" };
  if (stage?.stage === "reply-failed") return stage.error ? { state: "failed", error: stage.error } : { state: "failed" };
  return { state: "sent" };
}

/** 一个事件在动态里怎么画（规范 10.1「行的类型」）。留下卡和订阅提议不在动态里，返回 null。 */
export function feedLine(event: SpaceEvent, stages: ReadonlyMap<string, ReplyStage>): FeedLine | null {
  switch (event.type) {
    case "mail":
      return { from: event.entry.from, to: event.entry.to, text: event.entry.preview, tag: null };
    case "result": {
      const outcome = event.entry.outcome;
      return {
        from: event.entry.from, to: event.entry.to, text: event.entry.preview,
        tag: outcome ? { label: OUTCOME_LABEL[outcome], tone: OUTCOME_TONE[outcome] ?? "muted" } : null,
      };
    }
    case "remind":
      return { from: event.entry.from, to: [USER], text: event.entry.preview, tag: { label: "等你决定", tone: "warn" } };
    case "external":
      return { from: event.entry.from, to: event.entry.to, text: event.entry.preview.trim() ? event.entry.preview : "（空内容）", tag: null };
    case "reply":
      return { from: event.entry.from, to: event.entry.to, text: event.entry.preview, tag: null, reply: replyOf(event.entry.eventId, stages) };
    case "dispatch":
      return { from: COORDINATOR, to: [keyParty(event.task.assignee)], text: event.task.title, tag: null, taskId: event.task.id };
    case "board": {
      if (event.task) {
        const id = event.task.id;
        return { from: keyParty(event.task.assignee), to: [COORDINATOR], text: event.text.startsWith(`${id} `) ? event.text.slice(id.length + 1) : event.text, tag: null, taskId: id };
      }
      // 通知：involves 第一个是作者，其余是全体成员。
      const [author = COORD_TAB, ...rest] = event.involves;
      return { from: keyParty(author), to: rest.filter((key) => key !== author).map(keyParty), text: event.text, tag: { label: "通知", tone: "muted" }, toAll: true };
    }
    case "plan":
      return { from: COORDINATOR, to: [], text: `计划了 ${event.count} 条任务`, tag: null };
    case "join":
      return {
        from: COORDINATOR, to: [keyParty(event.member.agentId)], tag: null, solo: true,
        text: event.member.local ? `新建了 ${event.member.name}，只在这个 Space` : `把 ${event.member.name} 拉进来了`,
      };
    case "keep":
    case "proposal":
      return null;
  }
}

export function partyName(party: ResolvedParty): string {
  switch (party.kind) {
    case "user": return "你";
    case "coordinator": return "协调 Agent";
    case "agent": return party.name;
    case "external": return party.name;
  }
}

/** 「A → B」：接收者多于两个时写「X 等 N 人」。 */
export function routeText(from: ResolvedParty, to: readonly ResolvedParty[]): string {
  const names = to.map(partyName);
  const target = names.length === 0 ? "" : names.length <= 2 ? names.join("、") : `${names[0]}等 ${names.length} 人`;
  return target ? `${partyName(from)} → ${target}` : partyName(from);
}

/** 左栏名字行用的短名：协调 Agent 写「协调」。 */
export function shortName(party: ResolvedParty): string {
  return party.kind === "coordinator" ? "协调" : partyName(party);
}

export type FeedClick =
  | { readonly kind: "board"; readonly target: { readonly kind: "task" | "notice"; readonly id: string } }
  | { readonly kind: "tab"; readonly tab: TabKey; readonly messageKey: string };

/** 点一行去哪（规范 10.1）：看板类切到看板并高亮；其他切到对应标签（协调 Agent 优先，否则第一个还在的成员）。 */
export function feedClick(event: SpaceEvent, detail: SpaceDetail): FeedClick {
  if (event.type === "dispatch") return { kind: "board", target: { kind: "task", id: event.task.id } };
  if (event.type === "plan") return { kind: "board", target: { kind: "task", id: event.taskId } };
  if (event.type === "board") {
    return event.task
      ? { kind: "board", target: { kind: "task", id: event.task.id } }
      : { kind: "board", target: { kind: "notice", id: event.key.replace(/^notice:/, "") } };
  }
  const alive = (key: TabKey) => key === COORD_TAB || detail.members.some((member) => member.agentId === key);
  const tab = event.involves.includes(COORD_TAB) ? COORD_TAB : (event.involves.find(alive) ?? COORD_TAB);
  return { kind: "tab", tab, messageKey: event.key };
}

/** 当前筛选的完整名字；已不在的 Agent 写「已删除的 Agent」。 */
export function filterNames(filter: readonly TabKey[], detail: SpaceDetail): string {
  return filter
    .map((key) => partyName(resolveParty(detail, key === COORD_TAB ? COORDINATOR : { kind: "agent", agentId: key })))
    .join("、");
}

export function toggleFilterKey(filter: readonly TabKey[], key: TabKey): TabKey[] {
  if (filter.includes(key)) return filter.filter((item) => item !== key);
  return filter.length >= 2 ? [key] : [...filter, key];
}

const NO_STAGES: ReadonlyMap<string, ReplyStage> = new Map();

/** 搜索范围与动态行一致，只在输入关键词后匹配，按完整参与者名字查找。 */
export function matchesFeedQuery(event: SpaceEvent, detail: SpaceDetail, query: string): boolean {
  const line = feedLine(event, NO_STAGES);
  if (!line) return false;
  const names = [line.from, ...(line.toAll ? [] : line.to)].map((party) => partyName(resolveParty(detail, party)));
  return [line.text, line.taskId, line.tag?.label, line.toAll ? "全部" : "", ...names].some((text) => text?.toLowerCase().includes(query));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => item === b[index]);
  return false;
}

function sameEvent(a: SpaceEvent, b: SpaceEvent): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => sameValue(left[key], right[key]));
}

/**
 * 每次重建时间线都会得到新的事件对象；底下的消息、任务、成员对象没变的，沿用上一次那个对象，
 * 这样 memo 的行不会因为别处（比如另一个成员的状态）变化而整体重画。
 */
export function stabilizeEvents(previous: ReadonlyMap<string, SpaceEvent>, next: readonly SpaceEvent[]): { list: SpaceEvent[]; map: Map<string, SpaceEvent> } {
  const map = new Map<string, SpaceEvent>();
  const list = next.map((event) => {
    const before = previous.get(event.key);
    const kept = before && sameEvent(before, event) ? before : event;
    map.set(kept.key, kept);
    return kept;
  });
  return { list, map };
}
