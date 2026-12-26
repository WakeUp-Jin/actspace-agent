// Space 消息流的纯函数（front-space-消息流收敛.md）：把每一轮拆成条目，按真实时间和 Space 事件穿插，
// 再按两档收起。不碰 store，不依赖 React。
import { SPACE_MESSAGE_PREVIEW_CHARS, hasReadableText, repeatsReport, type MessageBlock, type SpaceMessageFlow, type SpaceParty } from "@actspace/shared";
import { foldedRowCount, hasToolLikeItem, workDurationMs, type AssistantMessageBlock, type ConversationTurn } from "../../conversation/turns";
import { COORD_TAB, partyKey, type SpaceEvent, type TabKey } from "../model/space-selectors";

/** 隔了这么久没有新内容，就在下一块前面放一条时间分隔。 */
export const DIVIDER_GAP_MS = 30 * 60_000;
/** 待处理卡的时间是远未来哨兵值：不参与时间分隔。 */
const FAR_FUTURE_MS = Date.UTC(3000, 0, 1);
/** 一段里的来往超过这么多条才收成一行；最后一段还没汇报时留最新的这么多条。 */
export const FOLD_KEEP = 3;
/** 已经汇报完的一段，来往超过这么多条就收成一行。 */
export const FOLD_OVER = 2;
/** 旧会话或详情延后加载时没有编号，按时间认 Space 记录的最大差距。 */
const MATCH_WINDOW_MS = 60_000;

export type ToolBlock = Extract<MessageBlock, { kind: "tool" }>;
type EventOf<T extends SpaceEvent["type"]> = Extract<SpaceEvent, { type: T }>;
export type TrafficEvent = EventOf<"mail" | "result" | "external" | "reply" | "board">;

type Base = { readonly key: string; readonly at: string };
type InTurn = Base & { readonly turnId: string };

export type PromptItem = InTurn & { readonly kind: "prompt"; readonly turn: ConversationTurn };
export type ProcessItem = InTurn & { readonly kind: "process"; readonly message: MessageBlock; readonly active: boolean; /** 汇报完的收尾话，「均衡」不画。 */ readonly closing?: true };
export type ReportItem = InTurn & {
  readonly kind: "report";
  readonly message: AssistantMessageBlock;
  readonly turn: ConversationTurn;
  /** 这一轮还在跑。 */
  readonly active: boolean;
  /** 正在写的就是这一段。 */
  readonly writing: boolean;
  /** 这一轮结束后的最后一段汇报。 */
  readonly last: boolean;
  /** 轮尾（交付卡等）跟在这段下面。 */
  readonly tail: boolean;
};
/** 原样画、不收进过程也不进收起行的消息：错误、压缩分隔、待审批的工具行等。 */
export type BlockItem = InTurn & { readonly kind: "block"; readonly message: MessageBlock; readonly active: boolean };
export type TailItem = InTurn & { readonly kind: "tail"; readonly turn: ConversationTurn };
export type TurnItem = PromptItem | ProcessItem | ReportItem | BlockItem | TailItem;

/** 一行来往。`reply` 为真时画的是外部事件（或孤立回复事件）的回复。 */
export type TrafficItem = Base & { readonly kind: "traffic"; readonly event: TrafficEvent; readonly reply: boolean };
export type CardItem = Base & { readonly kind: "card"; readonly event: EventOf<"keep" | "proposal"> };
export type TaskItem = Base & { readonly kind: "task"; readonly event: EventOf<"dispatch">; readonly mailKey?: string | undefined };
export type DispatchItem = Base & { readonly kind: "dispatch"; readonly event: EventOf<"dispatch">; readonly mailKey?: string | undefined };
export type JoinItem = Base & { readonly kind: "join"; readonly event: EventOf<"join"> };
export type FlatItem = TurnItem | TrafficItem | CardItem | TaskItem | DispatchItem | JoinItem;

export type FoldSummary = { readonly messages: number; readonly process: string; readonly members: readonly string[] };
type ShownFlat = Exclude<FlatItem, DispatchItem | JoinItem>;
export type ViewItem =
  | ShownFlat
  | (Base & { readonly kind: "divider" })
  | (Base & { readonly kind: "dispatches"; readonly items: readonly DispatchItem[] })
  | (Base & { readonly kind: "joins"; readonly items: readonly JoinItem[] })
  | (Base & { readonly kind: "process-group"; readonly items: readonly ProcessItem[]; readonly label: string })
  | (Base & { readonly kind: "worked"; readonly items: readonly FlatItem[]; readonly durationMs: number | undefined })
  /** 还在跑的一轮里更早的、已经有结果的步骤；`count` 是其中的步骤数。 */
  | (Base & { readonly kind: "earlier"; readonly items: readonly FlatItem[]; readonly count: number })
  | (Base & { readonly kind: "fold"; readonly items: readonly FlatItem[]; readonly summary: FoldSummary; readonly unsent: readonly TrafficItem[] });

// ---------- 一轮拆成条目 ----------

const FAILED_STATUSES: ReadonlySet<string> = new Set(["failed", "denied", "aborted", "outcome-unknown"]);
export const isFailedTool = (message: ToolBlock): boolean => Boolean(message.isError) || (message.status !== undefined && FAILED_STATUSES.has(message.status));

const isReportCall = (message: MessageBlock): message is ToolBlock =>
  message.kind === "tool" && message.space?.tool === "report_to_user" && !isFailedTool(message) && Boolean(message.space.text?.trim());

/** 放在原位、不收进过程也不参与收起的消息。 */
function isStandalone(message: MessageBlock): boolean {
  if (message.kind === "error" || message.kind === "context_compaction" || message.kind === "workspace_preparation" || message.kind === "todo") return true;
  if (message.kind === "background_notice") return true;
  return "status" in message && message.status === "pending";
}

/** 后台命令的通知在 Space 里不单独画；模型等待提示由尾部的「正在运行」代替。 */
function isHidden(message: MessageBlock): boolean {
  if (message.kind === "status") return message.id === "model-wait" || message.id.endsWith(":model-wait");
  if (message.kind === "background_notice") return message.taskKind === "bash" || message.taskKind === "pwsh";
  return message.kind === "assistant" && !hasReadableText(message.content);
}

export type TurnEntries = {
  readonly turn: ConversationTurn;
  readonly active: boolean;
  readonly items: readonly TurnItem[];
  /** 这一轮里可能由 Space 行代替的工具条目。 */
  readonly tools: readonly ProcessItem[];
};

/**
 * 没用过 `report_to_user` 的轮次拿什么当汇报：协调 Agent 取这一轮最后一段文字（还在跑时它后面接了工具就收进过程）；
 * 成员和普通会话一样，取末尾的回复。
 */
function fallbackReports(messages: readonly MessageBlock[], coordinator: boolean, active: boolean): ReadonlySet<MessageBlock> {
  const rest = messages.filter((message) => !isHidden(message) && message.kind !== "error" && !(message.kind === "background_notice" && message.taskKind === "plugin-edit"));
  let end = rest.length - 1;
  if (coordinator && !active) while (end >= 0 && rest[end]?.kind !== "assistant") end -= 1;
  const found = new Set<MessageBlock>();
  for (let index = end; index >= 0 && rest[index]?.kind === "assistant"; index -= 1) found.add(rest[index] as MessageBlock);
  return found;
}

const isSpoken = (message: MessageBlock): boolean => message.kind === "assistant" || message.kind === "thinking";

/** 最后一次 `report_to_user` 之后只剩文字和思考时，收尾的话从第几条开始；没汇报过、或后面又动了工具，返回 Infinity。 */
function closingFrom(messages: readonly MessageBlock[]): number {
  let index = messages.length - 1;
  while (index >= 0) {
    const message = messages[index] as MessageBlock;
    if (isReportCall(message)) return index + 1;
    if (!isSpoken(message) && !isHidden(message) && message.kind !== "error" && message.kind !== "background_notice") return Infinity;
    index -= 1;
  }
  return Infinity;
}

type TurnOptions = { readonly active: boolean; readonly coordinator: boolean; readonly timeOf: (message: MessageBlock) => string; readonly after: string };

export function turnEntries(turn: ConversationTurn, { active, coordinator, timeOf, after }: TurnOptions): TurnEntries {
  // 一轮内部的顺序不变：时间只增不减。
  let at = after;
  const later = (message: MessageBlock): string => {
    const time = timeOf(message);
    if (time.localeCompare(at) > 0) at = time;
    return at;
  };
  const items: TurnItem[] = [];
  const tools: ProcessItem[] = [];
  const opener = turn.user ?? turn.notice;
  if (opener && !isHidden(opener)) items.push({ kind: "prompt", key: `prompt:${turn.id}`, turnId: turn.id, at: later(opener), turn });

  const reports = turn.messages.filter(isReportCall).map((message) => message.space?.text ?? "");
  const reported = reports.length > 0;
  const fallback = reported ? new Set<MessageBlock>() : fallbackReports(turn.messages, coordinator, active);
  const lastMessage = turn.messages.at(-1);
  const closing = closingFrom(turn.messages);
  // 汇报来自工具结果，本身没有用量和分叉点：沿用这一轮模型回复的。
  const model = turn.messages.findLast((message): message is AssistantMessageBlock => message.kind === "assistant");
  const origin = { ...(model?.turnId ? { turnId: model.turnId } : {}), ...(model?.usage ? { usage: model.usage } : {}) };
  for (const [index, message] of turn.messages.entries()) {
    // 有提问的轮次，待办清单挂在提问卡片下面。
    if (isHidden(message) || (message.kind === "todo" && turn.user)) continue;
    // 汇报完又用普通文字复述一遍的，不再画第二次。
    if (message.kind === "assistant" && repeatsReport(message.content, reports)) continue;
    const key = message.renderKey ?? message.id;
    const base = { key: `m:${key}`, turnId: turn.id, at: later(message) };
    const report: AssistantMessageBlock | null = isReportCall(message)
      ? { kind: "assistant", id: message.id, renderKey: key, content: message.space?.text ?? "", createdAt: message.createdAt, ...(message.runId ? { runId: message.runId } : {}), ...origin }
      : message.kind === "assistant" && fallback.has(message) ? message : null;
    if (report) {
      items.push({ ...base, kind: "report", message: report, turn, active, writing: active && message === lastMessage, last: false, tail: false });
    } else if (isStandalone(message)) {
      items.push({ ...base, kind: "block", message, active });
    } else {
      const item: ProcessItem = { ...base, kind: "process", message, active, ...(index >= closing && isSpoken(message) ? { closing: true as const } : {}) };
      items.push(item);
      if (message.kind === "tool" && message.space) tools.push(item);
    }
  }

  if (!active) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (item?.kind !== "report") continue;
      const tail = index === items.length - 1;
      items[index] = { ...item, last: true, tail };
      if (!tail) items.push({ kind: "tail", key: `tail:${turn.id}`, turnId: turn.id, at, turn });
      break;
    }
  }
  return { turn, active, items, tools };
}

function sameTurn(before: ConversationTurn, after: ConversationTurn): boolean {
  return before === after || (before.user === after.user && before.notice === after.notice
    && before.messages.length === after.messages.length && before.messages.every((message, index) => message === after.messages[index]));
}

export type TurnCache = ReadonlyMap<string, TurnEntries>;

// ---------- 流式时沿用没变的对象 ----------

/** 两个平铺对象的内容是否一样；嵌套值通常是同一个引用，不是时按序列化比。 */
function sameShallow(a: object, b: object, skip?: string): boolean {
  if (a === b) return true;
  const keys = Object.keys(a).filter((key) => key !== skip);
  if (keys.length !== Object.keys(b).filter((key) => key !== skip).length) return false;
  return keys.every((key) => {
    const x = (a as Record<string, unknown>)[key];
    const y = (b as Record<string, unknown>)[key];
    return Object.is(x, y) || (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y));
  });
}

export type StableMessages = {
  readonly list: MessageBlock[];
  /** 这一帧还没落盘的块，下一帧拿来比。 */
  readonly live: ReadonlyMap<string, MessageBlock>;
  /** 上一次的输入，和 `list` 一一对应。 */
  readonly source: readonly MessageBlock[];
};
export const EMPTY_STABLE: StableMessages = { list: [], live: new Map(), source: [] };

/** 上一次结果里落盘的块：事件 id → 块（同一个 id 出现两次的不认），key → 用着它的事件 id。 */
function settledBlocks(list: readonly MessageBlock[]) {
  const byId = new Map<string, MessageBlock | null>();
  const owner = new Map<string, string>();
  for (const block of list) {
    if (block.sourceSeq === undefined || block.renderKey === undefined) continue;
    byId.set(block.id, byId.has(block.id) ? null : block);
    owner.set(block.renderKey, block.id);
  }
  return { byId, owner };
}

/**
 * 让块在两次渲染之间保持同一个对象、同一个 key。
 *
 * - 流式时还没落盘的块每一帧都是新对象（`createdAt` 也跟着变）：内容没变的沿用上一帧的那个。
 * - 落盘的块，回复和思考的 `renderKey` 是「这一轮里第几段」，从已加载的窗口开头数。最前面的一轮只读到后半截时，
 *   往前补一页，这一轮已经画着的每一段序号都往后挪，key 跟着变，回复整段卸掉重挂、Markdown 重新解析一遍。
 *   所以一个事件第一次出现时用的 key 一直用下去；新补进来的块如果和它撞了 key，新块换一个。
 *   只在窗口开头变了（补了页）的那一次才按事件 id 查，平时每个块只比一次引用。
 */
export function stableMessages(previous: StableMessages, messages: readonly MessageBlock[]): StableMessages {
  const live = new Map<string, MessageBlock>();
  const prepended = previous.source.length > 0 && messages[0] !== previous.source[0];
  let settled: ReturnType<typeof settledBlocks> | undefined;
  const list = messages.map((message, index) => {
    if (message.sourceSeq !== undefined) {
      const was = previous.source[index];
      if (message === was) return previous.list[index] as MessageBlock;
      if (message.renderKey === undefined) return message;
      if (!prepended) {
        // 同一个位置、同一个事件，只是对象换了（比如用量挪到了后一段回复上）：上次给它留的 key 接着用。
        const kept = previous.list[index];
        return was?.sourceSeq !== undefined && was.id === message.id && kept?.renderKey !== undefined && kept.renderKey !== message.renderKey
          ? { ...message, renderKey: kept.renderKey } : message;
      }
      settled ??= settledBlocks(previous.list);
      const before = settled.byId.get(message.id);
      if (before) {
        if (before.renderKey === message.renderKey) return message;
        return sameShallow(before, message, "renderKey") ? before : { ...message, renderKey: before.renderKey };
      }
      const taken = settled.owner.get(message.renderKey);
      return taken !== undefined && taken !== message.id ? { ...message, renderKey: `${message.renderKey}@${message.id}` } : message;
    }
    const key = message.renderKey ?? message.id;
    const before = previous.live.get(key);
    const kept = before && sameShallow(before, message, "createdAt") ? before : message;
    live.set(key, kept);
    return kept;
  });
  return { list, live, source: messages };
}

const todoOf = (turn: ConversationTurn) => turn.messages.findLast((message) => message.kind === "todo");

/** 正在跑的那一轮每帧都重拆：内容没变的条目沿用上一帧的对象，对应的行才不会重画。 */
function reuseItem(previous: TurnItem | undefined, next: TurnItem): TurnItem {
  if (!previous || previous.kind !== next.kind) return next;
  const a = previous as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const same = Object.keys(b).every((key) => {
    if (key === "message") return sameShallow(a[key] as object, b[key] as object);
    if (key !== "turn") return Object.is(a[key], b[key]);
    const before = a[key] as ConversationTurn;
    const after = b[key] as ConversationTurn;
    if (next.kind === "tail" || (next.kind === "report" && next.tail)) return sameTurn(before, after);
    return before.user === after.user && before.notice === after.notice && (next.kind !== "prompt" || todoOf(before) === todoOf(after));
  });
  return same ? previous : next;
}

function reuseEntries(previous: TurnEntries, next: TurnEntries): TurnEntries {
  const byKey = new Map(previous.items.map((item) => [item.key, item]));
  const items = next.items.map((item) => reuseItem(byKey.get(item.key), item));
  const tools = items.filter((item): item is ProcessItem => item.kind === "process" && item.message.kind === "tool" && Boolean(item.message.space));
  return { ...next, items, tools };
}

/** 历史轮次沿用上一次的同一个结果对象，流式时只重算变化的那一轮。 */
export function buildTurnEntries(previous: TurnCache, turns: readonly ConversationTurn[], options: Omit<TurnOptions, "active" | "after"> & { readonly activeId: string | null }): TurnCache {
  const next = new Map<string, TurnEntries>();
  let after = "";
  for (const turn of turns) {
    const active = turn.id === options.activeId;
    const cached = previous.get(turn.id);
    let entries = cached;
    if (!entries || active || entries.active || !sameTurn(entries.turn, turn)) {
      const fresh = turnEntries(turn, { active, coordinator: options.coordinator, timeOf: options.timeOf, after });
      entries = cached ? reuseEntries(cached, fresh) : fresh;
    }
    next.set(turn.id, entries);
    after = entries.items.at(-1)?.at ?? after;
  }
  return next;
}

// ---------- 工具行和 Space 记录的对应 ----------

export type SpaceMatches = {
  /** 由 Space 行代表、不再画的工具条目。 */
  readonly replaced: ReadonlySet<ProcessItem>;
  /** 发出去的信、回复的全文：流水 id → `text`。 */
  readonly texts: ReadonlyMap<string, string>;
};

const previewOf = (text: string): string => [...text].slice(0, SPACE_MESSAGE_PREVIEW_CHARS).join("");
const distance = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b));

function nearest<T extends { readonly at: string }>(candidates: readonly T[], time: string, preferred: (candidate: T) => boolean): T | undefined {
  const liked = candidates.filter(preferred);
  return [...(liked.length > 0 ? liked : candidates)].sort((a, b) => distance(a.at, time) - distance(b.at, time))[0];
}

/**
 * 工具行标题里的收件人和流水记录对不对得上。标题是「发消息给 甲、乙、丙 等 N 位」，写的可能是名字，
 * 也可能是调用时填的成员 id；标题里没有收件人时不拿它排除。
 */
function sameRecipients(title: string, to: readonly SpaceParty[], nameOf: (key: TabKey) => string | undefined): boolean {
  const listed = /^发消息给 (.+?)(?: 等 (\d+) 位)?$/.exec(title);
  if (!listed) return true;
  const tokens = (listed[1] as string).split("、");
  if (to.length !== Number(listed[2] ?? tokens.length)) return false;
  const keys = to.map(partyKey);
  return tokens.every((token) => keys.some((key) => key !== null && (key === token || nameOf(key) === token)));
}

/**
 * 成功的发消息、派活、加成员、回复外部由对应的 Space 行代表。按编号认；没有编号（详情延后加载、旧流水）时按
 * 正文、收件人和时间认。每条记录只认一次；认不上的保留工具行，不会丢。`nameOf` 用来在工具行标题里核对收件人。
 */
export function matchSpaceTools(tools: readonly ProcessItem[], events: readonly SpaceEvent[], tab: TabKey, nameOf: (key: TabKey) => string | undefined): SpaceMatches {
  const replaced = new Set<ProcessItem>();
  const texts = new Map<string, string>();
  if (tools.length === 0) return { replaced, texts };
  const claimed = new Set<string>();
  const mails: EventOf<"mail">[] = [];
  const mailById = new Map<string, EventOf<"mail">>();
  const tasks = new Map<string, EventOf<"dispatch">>();
  const joins: EventOf<"join">[] = [];
  const replies = new Map<string, string>();
  for (const event of events) {
    if (event.type === "mail" && partyKey(event.entry.from) === tab) { mails.push(event); mailById.set(event.entry.id, event); }
    else if (event.type === "dispatch") tasks.set(event.task.id, event);
    else if (event.type === "join") joins.push(event);
    else if (event.type === "external" && event.reply?.eventId) replies.set(event.reply.eventId, event.reply.id);
    else if (event.type === "reply" && event.entry.eventId) replies.set(event.entry.eventId, event.entry.id);
  }

  const claim = (item: ProcessItem, id: string, text?: string) => {
    claimed.add(id);
    replaced.add(item);
    if (text !== undefined) texts.set(id, text);
  };
  // 有编号的先认，免得按时间认的把它们的记录占走。
  const rest: ProcessItem[] = [];
  for (const item of tools) {
    const message = item.message as ToolBlock;
    const space = message.space;
    if (!space || isFailedTool(message)) continue;
    if (space.tool === "message_agents" && space.messageId && mailById.has(space.messageId)) claim(item, space.messageId, space.text);
    else if (space.tool === "assign_task" && space.taskId && tasks.has(space.taskId)) claim(item, `task:${space.taskId}`);
    else if (space.tool === "reply_external" && space.eventId) {
      const id = replies.get(space.eventId);
      if (id !== undefined && !claimed.has(id)) claim(item, id, space.text);
    } else rest.push(item);
  }
  for (const item of rest) {
    const message = item.message as ToolBlock;
    const space = message.space as NonNullable<ToolBlock["space"]>;
    if (space.tool === "message_agents" && !space.messageId && space.text) {
      const preview = previewOf(space.text);
      const match = nearest(
        mails.filter((event) => !claimed.has(event.entry.id) && event.entry.preview === preview),
        item.at,
        (event) => sameRecipients(message.title, event.entry.to, nameOf),
      );
      if (match) claim(item, match.entry.id, space.text);
    } else if (space.tool === "assign_task" && !space.taskId) {
      const match = nearest([...tasks.values()].filter((event) => !claimed.has(event.key) && distance(event.at, item.at) <= MATCH_WINDOW_MS), item.at, (event) => message.title.includes(event.task.title));
      if (match) claim(item, match.key);
    } else if (space.tool === "add_member") {
      const match = nearest(joins.filter((event) => !claimed.has(event.key) && distance(event.at, item.at) <= MATCH_WINDOW_MS), item.at, (event) => message.title.includes(event.member.name));
      if (match) claim(item, match.key);
    }
  }
  return { replaced, texts };
}

// ---------- 按时间穿插 ----------

/** Space 事件拆成流里的条目：外部事件的回复按自己的时间单独占一行。`events` 是这个标签要画的事件（升序）。 */
export function eventItems(events: readonly SpaceEvent[], tab: TabKey, mailOfTask: ReadonlyMap<string, string>): FlatItem[] {
  const items: FlatItem[] = [];
  let replied = false;
  for (const event of events) {
    const base = { key: event.key, at: event.at };
    switch (event.type) {
      case "mail":
      case "result":
      case "board":
        items.push({ ...base, kind: "traffic", event, reply: false });
        break;
      case "external":
        items.push({ ...base, kind: "traffic", event, reply: false });
        if (event.reply) {
          replied = true;
          items.push({ kind: "traffic", key: `msg:${event.reply.id}`, at: event.reply.at, event, reply: true });
        }
        break;
      case "reply": items.push({ ...base, kind: "traffic", event, reply: true }); break;
      case "dispatch": items.push({ ...base, kind: tab === COORD_TAB ? "dispatch" : "task", event, mailKey: mailOfTask.get(event.task.id) }); break;
      case "join": items.push({ ...base, kind: "join", event }); break;
      case "keep":
      case "proposal": items.push({ ...base, kind: "card", event }); break;
      case "remind": break;
    }
  }
  return replied ? items.sort((a, b) => a.at.localeCompare(b.at)) : items;
}

/** 两个升序列表按时间合并，各自内部的顺序不变；同一时刻轮次里的条目在前。 */
export function mergeFlat(turns: TurnCache, events: readonly FlatItem[], replaced: ReadonlySet<ProcessItem>): FlatItem[] {
  const items: FlatItem[] = [];
  let next = 0;
  for (const entries of turns.values()) {
    for (const item of entries.items) {
      if (item.kind === "process" && replaced.has(item)) continue;
      while (next < events.length && (events[next] as FlatItem).at.localeCompare(item.at) < 0) items.push(events[next++] as FlatItem);
      items.push(item);
    }
  }
  while (next < events.length) items.push(events[next++] as FlatItem);
  return items;
}

// ---------- 两档收起 ----------

const COUNTED: readonly { readonly match: (kind: MessageBlock["kind"]) => boolean; readonly text: (count: number) => string }[] = [
  { match: (kind) => kind === "bash", text: (count) => `运行 ${count} 条命令` },
  { match: (kind) => kind === "edit_diff" || kind === "write_diff", text: (count) => `编辑 ${count} 个文件` },
  { match: (kind) => kind === "delete", text: (count) => `删除 ${count} 个文件` },
  { match: (kind) => kind === "read", text: (count) => `读取 ${count} 个文件` },
  { match: (kind) => kind === "search" || kind === "grep" || kind === "glob" || kind === "web_search" || kind === "deep_search", text: (count) => `搜索 ${count} 次` },
  { match: (kind) => kind !== "thinking" && kind !== "assistant", text: (count) => `调用 ${count} 次工具` },
];

/** 「运行 3 条命令，读取 1 个文件，搜索 1 次」；思考和文字不计数。 */
export function processSummary(messages: readonly MessageBlock[]): string {
  const counts = COUNTED.map(() => 0);
  for (const message of messages) {
    const index = COUNTED.findIndex((entry) => entry.match(message.kind));
    if (index >= 0) counts[index] = (counts[index] as number) + 1;
  }
  return COUNTED.flatMap((entry, index) => (counts[index] ? [entry.text(counts[index] as number)] : [])).join("，");
}

function trafficMembers(traffic: readonly TrafficItem[]): string[] {
  const ids = new Set<string>();
  for (const item of traffic) {
    if (item.event.type === "board") continue;
    const { entry } = item.event;
    for (const party of [entry.from, ...entry.to]) if (party.kind === "agent") ids.add(party.agentId);
  }
  return [...ids];
}

function foldOf(items: readonly FlatItem[], unsent: (item: TrafficItem) => boolean): ViewItem {
  const first = items[0] as FlatItem;
  const traffic = items.filter((item): item is TrafficItem => item.kind === "traffic");
  return {
    kind: "fold",
    key: `fold:${first.key}`,
    at: first.at,
    items,
    summary: {
      messages: traffic.length,
      process: processSummary(items.flatMap((item) => (item.kind === "process" ? [item.message] : []))),
      members: trafficMembers(traffic),
    },
    unsent: traffic.filter(unsent),
  };
}

const isWaiting = (item: FlatItem): boolean =>
  item.kind === "card" || item.kind === "tail" || (item.kind === "block" && "status" in item.message && item.message.status === "pending");

type Folded = FlatItem | ViewItem;

/**
 * 「均衡」的协调 Agent 标签：两段汇报之间的来往超过 2 条，整段收成一行。汇报、你说的话、成员加入、派活、待处理的卡
 * 和单独占位的块会断开。最后一段还没有汇报时，超过 3 条才收，最新 3 条来往和它们之后的过程留在外面。
 */
function foldTraffic(items: readonly FlatItem[], unsent: (item: TrafficItem) => boolean): Folded[] {
  const result: Folded[] = [];
  let segment: FlatItem[] = [];
  // 轮尾（改动的文件、交付的卡）不断开一段来往，排到这一段后面。
  let tails: FlatItem[] = [];
  const close = (open: boolean) => {
    const traffic = segment.reduce((count, item) => count + (item.kind === "traffic" ? 1 : 0), 0);
    if (traffic <= (open ? FOLD_KEEP : FOLD_OVER)) result.push(...segment);
    else if (!open) result.push(foldOf(segment, unsent));
    else {
      let cut = segment.length;
      for (let left = FOLD_KEEP; left > 0 && cut > 0;) {
        cut -= 1;
        if (segment[cut]?.kind === "traffic") left -= 1;
      }
      result.push(foldOf(segment.slice(0, cut), unsent), ...segment.slice(cut));
    }
    result.push(...tails);
    segment = [];
    tails = [];
  };
  for (const [index, item] of items.entries()) {
    if (item.kind === "tail") {
      if (segment.length > 0) tails.push(item);
      else result.push(item);
      continue;
    }
    if (item.kind === "process" || item.kind === "traffic") { segment.push(item); continue; }
    // 后面只剩等你处理的东西（卡、待审批的工具行）和轮尾时，这一段仍算还没汇报。
    if (segment.length > 0) close(items.slice(index).every(isWaiting));
    result.push(item);
  }
  if (segment.length > 0) close(true);
  return result;
}

/** 「均衡」的协调 Agent 标签：连续的几步过程收成一行；只有一步（或全是文字）时原样。 */
function groupProcess(items: readonly Folded[]): Folded[] {
  const result: Folded[] = [];
  let run: ProcessItem[] = [];
  const flush = () => {
    const first = run[0];
    if (first && run.length > 1 && run.some((item) => item.message.kind !== "assistant")) {
      result.push({ kind: "process-group", key: `steps:${first.key}`, at: first.at, items: run, label: processSummary(run.map((item) => item.message)) });
    } else result.push(...run);
    run = [];
  };
  for (const item of items) {
    if (item.kind === "process") {
      if (run[0] && run[0].turnId !== item.turnId) flush();
      run.push(item);
    } else { flush(); result.push(item); }
  }
  flush();
  return result;
}

/** 「均衡」的成员标签：结束了的一轮，第一步到最后一步之间收成「工作了 X」。 */
function collapseWorked(items: readonly FlatItem[], turns: TurnCache): Folded[] {
  const ranges = new Map<string, { first: number; last: number }>();
  items.forEach((item, index) => {
    if (item.kind !== "process" || turns.get(item.turnId)?.active) return;
    const found = ranges.get(item.turnId);
    if (found) found.last = index;
    else ranges.set(item.turnId, { first: index, last: index });
  });
  const starts = new Map([...ranges.values()].map((range) => [range.first, range]));
  const result: Folded[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const range = starts.get(index);
    const slice = range ? items.slice(range.first, range.last + 1) : [];
    const process = slice.flatMap((item) => (item.kind === "process" ? [item.message] : []));
    if (!range || !hasToolLikeItem(process)) { result.push(items[index] as FlatItem); continue; }
    const first = items[index] as ProcessItem;
    const reply = items.slice(range.last + 1).find((item): item is ReportItem => item.kind === "report" && item.turnId === first.turnId);
    result.push({ kind: "worked", key: `worked:${first.turnId}`, at: first.at, items: slice, durationMs: workDurationMs(process, reply ? [reply.message] : []) });
    index = range.last;
  }
  return result;
}

const isUnsettled = (item: Folded): boolean =>
  (item.kind === "process" || item.kind === "block") && "status" in item.message && (item.message.status === "pending" || item.message.status === "running");

/**
 * 「均衡」的成员标签：还在跑的一轮步骤很多时，只平铺最近几步，更早的、已经有结果的收成「更早的 N 步」，点开才挂上。
 * 规则和普通会话一样（`foldedRowCount`）：等审批、还在跑的那一步和它后面的都不收。只从末尾往回找这一轮，和流有多长无关。
 */
function foldRunning(items: readonly Folded[], turns: TurnCache): readonly Folded[] {
  let start = items.length;
  let turnId: string | undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index] as Folded;
    if (!("turnId" in item)) continue;
    if (turnId === undefined) {
      if (!turns.get(item.turnId)?.active) return items;
      turnId = item.turnId;
    } else if (item.turnId !== turnId) break;
    if (item.kind === "process") start = index;
  }
  if (turnId === undefined || start === items.length) return items;
  let total = 0;
  let waiting = false;
  // 第 n 个已经有结果的步骤之后的位置。
  const ends: number[] = [];
  for (let index = start; index < items.length; index += 1) {
    const item = items[index] as Folded;
    if (!("turnId" in item) || item.turnId !== turnId) continue;
    waiting ||= isUnsettled(item);
    if (item.kind !== "process") continue;
    total += 1;
    if (!waiting) ends.push(index + 1);
  }
  const count = foldedRowCount(total, ends.length);
  if (count === 0) return items;
  const end = ends[count - 1] as number;
  const first = items[start] as ProcessItem;
  return [...items.slice(0, start), { kind: "earlier", key: `earlier:${turnId}`, at: first.at, items: items.slice(start, end) as FlatItem[], count }, ...items.slice(end)];
}

/** 连续派的几件合成一组，连续加入的合成一行。 */
function groupRows(items: readonly Folded[]): ViewItem[] {
  const result: ViewItem[] = [];
  for (const item of items) {
    const previous = result.at(-1);
    if (item.kind === "dispatch") {
      if (previous?.kind === "dispatches") result[result.length - 1] = { ...previous, items: [...previous.items, item] };
      else result.push({ kind: "dispatches", key: `dispatches:${item.key}`, at: item.at, items: [item] });
    } else if (item.kind === "join") {
      if (previous?.kind === "joins") result[result.length - 1] = { ...previous, items: [...previous.items, item] };
      else result.push({ kind: "joins", key: `joins:${item.key}`, at: item.at, items: [item] });
    } else result.push(item);
  }
  return result;
}

const endTime = (item: ViewItem): string => ("items" in item ? item.items.at(-1)?.at ?? item.at : item.at);

/** 第一块前面、间隔满 30 分钟处、跨天处插入时间分隔。 */
export function withDividers(items: readonly ViewItem[]): ViewItem[] {
  const result: ViewItem[] = [];
  let previous: number | undefined;
  for (const item of items) {
    const time = Date.parse(item.at);
    if (Number.isFinite(time) && time < FAR_FUTURE_MS) {
      if (previous === undefined || time - previous >= DIVIDER_GAP_MS || new Date(time).toDateString() !== new Date(previous).toDateString()) {
        result.push({ kind: "divider", key: `divider:${item.key}`, at: item.at });
      }
      const end = Date.parse(endTime(item));
      previous = Number.isFinite(end) && end < FAR_FUTURE_MS ? Math.max(time, end) : time;
    }
    result.push(item);
  }
  return result;
}

export function buildStream(input: {
  turns: TurnCache;
  events: readonly FlatItem[];
  replaced: ReadonlySet<ProcessItem>;
  coordinator: boolean;
  mode: SpaceMessageFlow;
  /** 这条回复没发出去：收起时仍露在外面。 */
  unsent: (item: TrafficItem) => boolean;
}): ViewItem[] {
  const flat = mergeFlat(input.turns, input.events, input.replaced);
  const collapsed: readonly Folded[] = input.mode === "detailed"
    ? flat
    : input.coordinator ? groupProcess(foldTraffic(flat.filter((item) => item.kind !== "process" || !item.closing), input.unsent)) : foldRunning(collapseWorked(flat, input.turns), input.turns);
  return withDividers(groupRows(collapsed));
}

/**
 * 动态面板点某个事件：它在流里的哪一块（`data-event-key` 用的键），要先展开哪些收起的块。找不到返回 null。
 */
export function locateEvent(items: readonly ViewItem[], eventKey: string): { readonly domKey: string; readonly open: readonly string[] } | null {
  const inside = (item: Folded): { domKey: string; open: string[] } | null => {
    if (item.kind === "dispatches") {
      const row = item.items.find((entry) => entry.key === eventKey || entry.mailKey === eventKey);
      return row ? { domKey: row.key, open: [item.key] } : null;
    }
    if (item.kind === "joins") return item.items.some((entry) => entry.key === eventKey) ? { domKey: item.key, open: [] } : null;
    if (item.kind === "fold" || item.kind === "worked" || item.kind === "earlier") {
      for (const child of item.items) {
        const found = inside(child);
        if (found) return { domKey: found.domKey, open: [item.key, ...found.open] };
      }
      return null;
    }
    const mailKey = item.kind === "task" || item.kind === "dispatch" ? item.mailKey : undefined;
    return item.key === eventKey || mailKey === eventKey ? { domKey: item.key, open: [] } : null;
  };
  for (const item of items) {
    const found = inside(item);
    if (found) return found;
  }
  return null;
}

// ---------- 只挂末尾一段 ----------

/** 打开一个标签时最多挂末尾这么多轮，连同它们之间和之后的块；更早的往上滚到接近顶部时再挂。 */
export const TAIL_TURNS = 3;
/** 打开标签时最多挂这么多块：「详细」档一轮就有几十块，连着的来往里也可能一轮都没有。 */
export const TAIL_ITEMS = 40;
/** 往上滚一次最多多挂这么多轮。 */
export const REVEAL_TURNS = 5;
/** 往上滚一次最多多挂这么多块。 */
export const REVEAL_ITEMS = 40;
/**
 * 一次挂上的汇报文字到了这么多字，就不再往前多挂一轮（至少挂一轮）。
 * 挂一段汇报的开销主要是解析它的 Markdown，和字数成正比：几段很长的汇报一起挂会卡一下，这么多字也够填满一屏。
 */
export const MOUNT_CHARS = 2000;
/** 往上滚一次最多连着读这么多页：读回的一页没有带来可挂的块就接着读下一页。内容不满一屏时自己往前补的页数也是这个上限。 */
export const EARLIER_PAGES_PER_REQUEST = 12;

/** 这一块属于哪一轮。Space 事件、时间分隔、跨轮的收起行不属于任何一轮。 */
function turnOf(item: ViewItem): string | undefined {
  if ("turnId" in item) return item.turnId;
  if (item.kind !== "worked" && item.kind !== "earlier" && item.kind !== "process-group") return undefined;
  const first = item.items[0];
  return first && "turnId" in first ? first.turnId : undefined;
}

/** 挂上这一块要解析多少字的 Markdown：只有汇报算，收起的行里面不挂。 */
const mountChars = (item: ViewItem): number => (item.kind === "report" ? item.message.content.length : 0);

/**
 * 从 `from` 往回数，数满 `turns` 轮、`limit` 块，或者汇报文字满了 `MOUNT_CHARS`（至少一轮）就停；返回要挂的第一块。
 * 只在轮和轮之间停。只看数到的这一段，和流有多长无关。
 */
function stepBack(items: readonly ViewItem[], from: number, turns: number, limit: number): number {
  const floor = Math.max(0, from - limit);
  const seen: string[] = [];
  let chars = 0;
  let index = from;
  while (index > floor) {
    const item = items[index - 1] as ViewItem;
    const turn = turnOf(item);
    if (turn !== undefined && !seen.includes(turn)) {
      if (seen.length === turns || (seen.length > 0 && chars >= MOUNT_CHARS)) break;
      seen.push(turn);
    }
    chars += mountChars(item);
    index -= 1;
  }
  return index;
}

/** 打开标签时从哪一块起挂载。返回的那一块不是时间分隔（分隔行跟着它后面那一块走，见 `mountedFrom`）。 */
export function tailStart(items: readonly ViewItem[]): number {
  const index = stepBack(items, items.length, TAIL_TURNS, TAIL_ITEMS);
  return items[index]?.kind === "divider" && index + 1 < items.length ? index + 1 : index;
}

/** 已经挂到 `from` 时，再往前挂一段，挂到哪一块。 */
export function earlierStart(items: readonly ViewItem[], from: number): number {
  return stepBack(items, from, REVEAL_TURNS, REVEAL_ITEMS);
}

/** 从 `index` 这一块起挂载时实际的起点：它前面紧挨着的时间分隔一起挂。 */
export function mountedFrom(items: readonly ViewItem[], index: number): number {
  return index > 0 && items[index - 1]?.kind === "divider" ? index - 1 : index;
}

/** 某个事件落在顶层的哪一块里（`locateEvent` 的结果）：收起的块是最外层那一个，否则是它自己。 */
export function topLevelKey(found: { readonly domKey: string; readonly open: readonly string[] }): string {
  return found.open[0] ?? found.domKey;
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** 分隔行上的文字：「今天 09:12」「昨天 09:12」「12月3日 09:12」 */
export function dividerText(at: string, now: number = Date.now()): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay(time, now)) return `今天 ${clock}`;
  if (sameDay(time, now - 86_400_000)) return `昨天 ${clock}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}
