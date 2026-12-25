// 对话时间线：会话里的轮次和 Space 自己的块（信、结果、派活…）按时间合成一列，相隔久了插一条时间分隔。
import type { ConversationTurn } from "../../conversation/turns";
import type { SpaceEvent } from "../model/space-selectors";

export type TimelineItem =
  | { readonly kind: "turn"; readonly key: string; readonly at: string; readonly turn: ConversationTurn }
  | { readonly kind: "event"; readonly key: string; readonly at: string; readonly event: SpaceEvent }
  | { readonly kind: "divider"; readonly key: string; readonly at: string };

/** 隔了这么久没有新内容，就在下一块前面放一条时间分隔。 */
export const DIVIDER_GAP_MS = 30 * 60_000;
/** 待处理的卡（「留下」、订阅提议）时间被放到很远的未来，让它们排在最底下；不参与时间分隔。 */
const FAR_FUTURE_MS = Date.UTC(3000, 0, 1);

export function turnTime(turn: ConversationTurn): string | undefined {
  return turn.user?.createdAt ?? turn.notice?.createdAt ?? turn.messages[0]?.createdAt;
}

function sameDay(a: number, b: number): boolean {
  const left = new Date(a);
  const right = new Date(b);
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate();
}

/** 合并两条已按时间升序的序列；轮次没有时间时沿用上一轮的时间（正在流式的那一轮在最后）。同一时刻轮次排在块前面。 */
export function mergeTimeline(turns: readonly ConversationTurn[], events: readonly SpaceEvent[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let lastTurnAt = "";
  const turnItems = turns.map((turn): TimelineItem => {
    const at = turnTime(turn) ?? lastTurnAt;
    lastTurnAt = at || lastTurnAt;
    return { kind: "turn", key: `turn:${turn.id}`, at, turn };
  });
  let t = 0;
  let e = 0;
  while (t < turnItems.length || e < events.length) {
    const turnItem = turnItems[t];
    const event = events[e];
    if (turnItem && (!event || turnItem.at <= event.at)) {
      items.push(turnItem);
      t += 1;
    } else if (event) {
      items.push({ kind: "event", key: `event:${event.key}`, at: event.at, event });
      e += 1;
    }
  }
  return items;
}

/** 在需要的位置插入时间分隔（第一块前面一定有；已经有「开始」分隔行的事件前面不重复放由调用方决定，这里只看时间）。 */
export function withDividers(items: readonly TimelineItem[]): TimelineItem[] {
  const result: TimelineItem[] = [];
  let previous: number | null = null;
  for (const item of items) {
    const time = Date.parse(item.at);
    if (Number.isFinite(time) && time < FAR_FUTURE_MS) {
      if (previous === null || time - previous >= DIVIDER_GAP_MS || !sameDay(previous, time)) {
        result.push({ kind: "divider", key: `divider:${item.key}`, at: item.at });
      }
      previous = time;
    }
    result.push(item);
  }
  return result;
}

export function buildTimeline(turns: readonly ConversationTurn[], events: readonly SpaceEvent[]): TimelineItem[] {
  return withDividers(mergeTimeline(turns, events));
}

/** 打开一个标签时挂载末尾这么多轮，连同它们之间和之后的块；更早的点「加载更早的」再挂。 */
export const TAIL_TURNS = 3;
/** 末尾一直没有轮次时（协调 Agent 标签里连着的派活、通知），最多挂这么多项。 */
export const TAIL_ITEMS = 40;
/** 点一次「加载更早的」多挂这么多轮，连同它们之间的块；一轮可能很长（几十步工具调用、一大段回复），一次挂太多会卡一下。 */
export const REVEAL_TURNS = 5;
/** 点一次「加载更早的」最多多挂这么多项（连着的派活、通知里没有轮次时按这个数停）。 */
export const REVEAL_ITEMS = 20;
/** 点一次「加载更早的」最多连着读这么多页：读回的一页没让时间线多出东西就接着读下一页。 */
export const EARLIER_PAGES_PER_CLICK = 12;

/**
 * 点「加载更早的」前后比这个值，变了才算界面上多了东西：时间线多了一项，或者最上面那一轮从半截补到了开头。
 * 半截的一轮没有开头（用户输入、通知），读回的一页只给它添步骤时，步骤收在折叠里，看不出变化。
 */
export function earliestShown(timeline: readonly TimelineItem[]): string {
  const first = timeline.find((item) => item.kind === "turn");
  const opening = first?.kind === "turn" ? first.turn.messages[0]?.kind : undefined;
  const partial = first?.kind === "turn" && first.turn.user === null && first.turn.notice === undefined
    && opening !== "context_compaction" && opening !== "workspace_preparation";
  return `${timeline.length}:${partial ? "partial" : "whole"}`;
}

/**
 * 打开标签时从哪一项起挂载。返回的那一项不是时间分隔（分隔行跟着它后面那一项走，见 `mountedFrom`）。
 * 只从末尾往回数，最多看 `TAIL_ITEMS` 项，和时间线多长无关。
 */
export function tailStart(timeline: readonly TimelineItem[]): number {
  const floor = Math.max(0, timeline.length - TAIL_ITEMS);
  let index = timeline.length;
  let turns = 0;
  while (index > floor) {
    index -= 1;
    if (timeline[index]?.kind === "turn" && ++turns === TAIL_TURNS) break;
  }
  return timeline[index]?.kind === "divider" && index + 1 < timeline.length ? index + 1 : index;
}

/** 已经挂到 `from` 时，点一次「加载更早的」往前挂到哪一项：往回数到第 `REVEAL_TURNS` 轮，最多 `REVEAL_ITEMS` 项。 */
export function earlierStart(timeline: readonly TimelineItem[], from: number): number {
  const floor = Math.max(0, from - REVEAL_ITEMS);
  let index = from;
  let turns = 0;
  while (index > floor) {
    index -= 1;
    if (timeline[index]?.kind === "turn" && ++turns === REVEAL_TURNS) break;
  }
  return index;
}

/** 从 `index` 这一项起挂载时实际的起点：它前面紧挨着的时间分隔一起挂。 */
export function mountedFrom(timeline: readonly TimelineItem[], index: number): number {
  return index > 0 && timeline[index - 1]?.kind === "divider" ? index - 1 : index;
}

/** 分隔行上的文字：「今天 09:12」「昨天 09:12」「12月3日 09:12」。 */
export function dividerText(at: string, now: number = Date.now()): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (sameDay(time, now)) return `今天 ${clock}`;
  if (sameDay(time, now - 86_400_000)) return `昨天 ${clock}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

/** 连续的派活行挨在一起（设计规范 4.1）：这一项是派活，前一项也是派活。 */
export function joinsPreviousRow(previous: TimelineItem | undefined, item: TimelineItem): boolean {
  return previous?.kind === "event" && previous.event.type === "dispatch" && item.kind === "event" && item.event.type === "dispatch";
}
