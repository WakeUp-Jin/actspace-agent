import type { MessageBlock } from "@actspace/shared";
import { sliceWholeChars } from "@actspace/shared/runtime-v2";
import type { ConversationTurnNavigationItem } from "../ConversationTurnRail";

// 会话消息按轮次分组、拆分过程和最终回复等纯函数，ConversationView 和 TurnView 共用。

export type UserMessageBlock = Extract<MessageBlock, { kind: "user" }>;
export type AssistantMessageBlock = Extract<MessageBlock, { kind: "assistant" }>;
export type BackgroundNoticeBlock = Extract<MessageBlock, { kind: "background_notice" }>;
type TodoMessageBlock = Extract<MessageBlock, { kind: "todo" }>;

export type ConversationTurn = {
  id: string;
  user: UserMessageBlock | null;
  /** 后台任务通知唤醒的轮次没有用户输入，以这条分隔行开头；子智能体完成唤醒的轮次没有开头行。 */
  notice?: BackgroundNoticeBlock;
  messages: MessageBlock[];
};

/** 子智能体一次激活结束的通知：对话里不显示，结果看派发时那张卡片。 */
export function isSubagentCompletionNotice(message: BackgroundNoticeBlock): boolean {
  return message.taskKind === "subagent";
}

const TOOL_LOG_MESSAGE_KINDS = new Set<MessageBlock["kind"]>([
  "read",
  "search",
  "grep",
  "glob",
  "web_search",
  "deep_search",
  "media_analysis",
  "image_generation",
  "directory_list",
  "delete",
  "present",
  "agent",
  "tool",
]);
const DIFF_MESSAGE_KINDS = new Set<MessageBlock["kind"]>(["edit_diff", "write_diff"]);

/** Space 通知（信、结果通知、外部消息被收信会话读到）：Space 的标签里由消息流里的行代替，不再画成这一轮的开头。 */
export function isSpaceNotice(message: MessageBlock): message is BackgroundNoticeBlock {
  return message.kind === "background_notice" && message.taskKind === "space";
}

export type GroupTurnsOptions = {
  /** 不画 Space 通知（Space 标签用）：处理方式和子智能体完成通知一样，唤醒空闲会话的只断开上一轮。 */
  readonly hideSpaceNotices?: boolean;
};

export function groupMessagesIntoTurns(messages: MessageBlock[], options: GroupTurnsOptions = {}): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let currentTurn: ConversationTurn | null = null;

  for (const message of messages) {
    if (message.kind === "user") {
      currentTurn = {
        id: message.renderKey ?? message.id,
        user: message,
        messages: []
      };
      turns.push(currentTurn);
      continue;
    }

    const opensTurn = message.kind === "background_notice" && (message.opensTurn !== false || !currentTurn);

    // 子智能体完成通知不显示（派发卡片已经变成完成）：轮内读到的直接跳过；唤醒空闲会话的只断开上一轮，后面的回复自成一轮。
    if (message.kind === "background_notice" && (isSubagentCompletionNotice(message) || (options.hideSpaceNotices && isSpaceNotice(message)))) {
      if (opensTurn) currentTurn = null;
      continue;
    }

    // 轮内读到的通知留在这一轮里它被读到的位置；唤醒空闲会话的通知开启新的一轮。
    if (message.kind === "background_notice" && !opensTurn && currentTurn) {
      currentTurn.messages.push(message);
      continue;
    }

    if (message.kind === "background_notice") {
      currentTurn = { id: message.renderKey ?? message.id, user: null, notice: message, messages: [] };
      turns.push(currentTurn);
      continue;
    }

    if (message.kind === "context_compaction" || message.kind === "workspace_preparation") {
      currentTurn = null;
      turns.push({
        id: message.renderKey ?? message.id,
        user: null,
        messages: [message],
      });
      continue;
    }

    if (!currentTurn) {
      currentTurn = {
        id: `turn-${message.renderKey ?? message.id}`,
        user: null,
        messages: []
      };
      turns.push(currentTurn);
    }

    currentTurn.messages.push(message);
  }

  return turns;
}

// 工具活动组：哪些消息算「过程行」（thinking + 工具 + diff），有它才把过程聚合成活动组。
const WORK_TOOL_LIKE_KINDS = new Set<MessageBlock["kind"]>([
  ...TOOL_LOG_MESSAGE_KINDS,
  ...DIFF_MESSAGE_KINDS,
  "thinking",
  "bash",
]);

export function hasToolLikeItem(messages: MessageBlock[]): boolean {
  return messages.some((message) => WORK_TOOL_LIKE_KINDS.has(message.kind));
}

/**
 * 从头数起，已经有结果的消息有几条：数到第一条等审批或还在跑的为止。
 * 运行中的过程只收起这一段（`ToolActivityGroup`），要用户处理、还在变的行一直留在外面。
 */
export function settledPrefixLength(messages: readonly MessageBlock[]): number {
  const first = messages.findIndex((message) => "status" in message && (message.status === "pending" || message.status === "running"));
  return first < 0 ? messages.length : first;
}

/** 运行中一直挂着的最近几行。 */
export const RUNNING_TAIL_ROWS = 10;
/** 至少能收起这么多行才收：只多出一两行时不为它多画一行开关。 */
export const MIN_FOLDED_ROWS = 5;

/**
 * 运行中收起几行。一个成员一轮里调几十上百次工具很常见，全部平铺的话，挂载这一轮的耗时和之后每一帧的样式、
 * 布局都跟着行数涨；几个成员同时在跑、机器被占满时，切到这样的标签会明显卡一下。
 *
 * `settled` 是从头数起已经有结果的行数：等审批、还在跑的行不收，它们要一直看得见。
 */
export function foldedRowCount(total: number, settled: number): number {
  const count = Math.min(settled, total - RUNNING_TAIL_ROWS);
  return count >= MIN_FOLDED_ROWS ? count : 0;
}

/** 放在轮次末尾的消息：运行失败的错误、插件修改的结果行。 */
function isTurnTail(message: MessageBlock): boolean {
  return message.kind === "error" || (message.kind === "background_notice" && message.taskKind === "plugin-edit");
}

/**
 * 把一个 turn 的消息拆成「过程」「最终回复」「失败」三段。
 *
 * 失败 = 运行失败的错误，以及插件修改的结果行（入队就显示，常常出现在最终回复之后），单独放在轮次末尾，
 * 不收进活动组，也不把后面的最终回复挤进去。
 * 最终回复 = 其余消息末尾、后面不再跟任何工具/thinking 的连续 assistant 块。
 * 其余（thinking / 工具 / 工具间旁白 content）都归到过程段，统一收进一个 Worked for 活动组。
 */
export function splitTurnMessages(messages: MessageBlock[]): {
  workItems: MessageBlock[];
  finalReply: MessageBlock[];
  failures: MessageBlock[];
} {
  const failures = messages.filter(isTurnTail);
  const rest = failures.length === 0 ? messages : messages.filter((message) => !isTurnTail(message));
  let splitIndex = rest.length;
  while (splitIndex > 0 && rest[splitIndex - 1].kind === "assistant") {
    splitIndex -= 1;
  }
  return {
    workItems: rest.slice(0, splitIndex),
    finalReply: rest.slice(splitIndex),
    failures,
  };
}

/** 子智能体发来的消息（来信卡片）。 */
export function isSubagentMessageNotice(message: MessageBlock): message is BackgroundNoticeBlock {
  return message.kind === "background_notice" && message.taskKind === "agent_message";
}

/**
 * 一轮结束后，来信卡片不收进「Worked for」：从过程里拿出来，排在过程组后、最终回复前
 * （front-子Agent与后台任务规范 §2.1）。运行中保持原位。
 */
export function liftSubagentMessages(processItems: MessageBlock[], running: boolean): { process: MessageBlock[]; letters: MessageBlock[] } {
  if (running || !processItems.some(isSubagentMessageNotice)) return { process: processItems, letters: [] };
  return { process: processItems.filter((message) => !isSubagentMessageNotice(message)), letters: processItems.filter(isSubagentMessageNotice) };
}

/** 用户消息有没有要放进卡片的正文：文字或附件。只发回复批注时两样都没有，只显示批注胶囊。 */
export function userMessageHasBody(user: UserMessageBlock): boolean {
  return Boolean(user.content) || (user.attachments?.length ?? 0) > 0;
}

/** 一行摘要（顶部固定行、轮次导航）：文字 → `N 个附件` → `N 条批注`。 */
export function userMessageSummary(user: UserMessageBlock): string {
  if (user.content) return user.content;
  const attachmentCount = user.attachments?.length ?? 0;
  if (attachmentCount > 0) return `${attachmentCount} 个附件`;
  const annotationCount = user.responseAnnotations?.length ?? 0;
  return annotationCount > 0 ? `${annotationCount} 条批注` : "";
}

function normalizeTurnPreviewText(content: string): string {
  return content.replace(/\s+/g, " ").trim();
}

// 导航预览最多显示三行，回复只取开头这么多字符。整段拼接、归一的话，流式时每批文字的工作量跟着回复变长。
const TURN_PREVIEW_SOURCE_CHARS = 2_000;

/** 一轮的最终回复（和 `splitTurnMessages` 的 `finalReply` 相同）。从末尾往前走，不扫整轮。 */
export function finalReplyBlocks(messages: readonly MessageBlock[]): AssistantMessageBlock[] {
  const blocks: AssistantMessageBlock[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isTurnTail(message)) continue;
    if (message.kind !== "assistant") break;
    blocks.push(message);
  }
  return blocks.reverse();
}

function replyPreview(reply: readonly AssistantMessageBlock[]): string | null {
  const parts: string[] = [];
  let budget = TURN_PREVIEW_SOURCE_CHARS;
  for (const block of reply) {
    parts.push(sliceWholeChars(block.content, budget));
    budget -= block.content.length + 2;
    if (budget <= 0) break;
  }
  const source = parts.join("\n\n");
  return source ? normalizeTurnPreviewText(source) : null;
}

type TurnNavigationEntry = { item: ConversationTurnNavigationItem; reply: readonly AssistantMessageBlock[] };
// 每一轮的导航项按它的用户消息对象记着：最终回复没变就交回同一个对象，导航刻度的 memo 才成立。
// 消息对象被回收时条目跟着释放，不用另设上限。
const turnNavigationEntries = new WeakMap<UserMessageBlock, TurnNavigationEntry>();

function turnNavigationItem(turn: ConversationTurn & { user: UserMessageBlock }, pending: boolean): ConversationTurnNavigationItem {
  const cached = turnNavigationEntries.get(turn.user);
  const reply = finalReplyBlocks(turn.messages);
  const samePending = cached?.item.pending === pending;
  if (cached && samePending && reply.length === cached.reply.length && reply.every((block, index) => block === cached.reply[index])) return cached.item;
  const preview = replyPreview(reply);
  // 流式时最后一块每批文字都是新对象，但预览只取开头一段：文字和状态没变就沿用原来的对象。
  const item = cached && samePending && cached.item.reply === preview
    ? cached.item
    : { id: turn.id, input: cached?.item.input ?? normalizeTurnPreviewText(userMessageSummary(turn.user)), reply: preview, pending };
  turnNavigationEntries.set(turn.user, { item, reply });
  return item;
}

/** 每个用户轮一项。内容没变的轮交回上一次的同一个对象（见 `turnNavigationEntries`）。 */
export function createTurnNavigationItems(
  turns: ConversationTurn[],
  isStreaming: boolean,
): ConversationTurnNavigationItem[] {
  const userTurns = turns.filter((turn): turn is ConversationTurn & { user: UserMessageBlock } => Boolean(turn.user));
  return userTurns.map((turn, index) => turnNavigationItem(turn, isStreaming && index === userTurns.length - 1));
}

export function workDurationMs(workItems: MessageBlock[], finalReply: MessageBlock[]): number | undefined {
  if (workItems.length === 0) return undefined;
  const start = Date.parse(workItems[0].createdAt);
  const endSource = finalReply[0]?.createdAt ?? workItems[workItems.length - 1].createdAt;
  const end = Date.parse(endSource);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return end - start;
}

export function getLatestTodoMessage(messages: MessageBlock[]): TodoMessageBlock | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === "todo") return message;
  }
  return undefined;
}

/** 一轮里最终回复中的 assistant 消息：复制、可视化和用量都看它们。 */
export function finalAssistantMessages(turn: ConversationTurn): AssistantMessageBlock[] {
  return splitTurnMessages(turn.messages).finalReply.filter(
    (message): message is AssistantMessageBlock => message.kind === "assistant",
  );
}

/** Composer 里按 ↑ 翻出的历史输入：按顺序列出非空的用户消息。 */
export function userInputHistory(messages: MessageBlock[]): string[] {
  return messages
    .filter((message): message is UserMessageBlock => message.kind === "user" && message.content.length > 0)
    .map((message) => message.content);
}

/**
 * 取顶部已越过阅读线的最后一轮。上次位置只作提示，补页后也重新核对边界。
 * 连续滚动只测当前轮和邻居，远跳才二分。尚未挂载的位置不读布局。
 * `from` 之前的项没有挂载（会话区只挂载末尾一段，见 `mounted-turns.ts`），不在查找范围里：阅读线在所有已挂载的轮上面时取第 `from` 项。
 */
export function pickActiveTurnId(
  items: readonly { id: string }[],
  topOf: (turnId: string) => number | undefined,
  readingLine: number,
  cursor = { current: 0 },
  from = 0,
): string | null {
  if (from >= items.length) return null;
  let low = from;
  let high = items.length - 1;
  let found = from;
  let probe = Math.max(low, Math.min(cursor.current, high));
  let localSteps = 3;
  while (low <= high) {
    // ref 在挂载和卸载之间可能有空缺。只在本次探测的右半段找第一个有效位置。
    let index = probe;
    let top = topOf(items[index].id);
    while (top === undefined && index < high) top = topOf(items[++index].id);
    if (top === undefined || top > readingLine) {
      high = probe - 1;
      probe = high;
    } else {
      found = index;
      low = index + 1;
      probe = low;
    }
    if (--localSteps <= 0) probe = (low + high) >>> 1;
  }
  cursor.current = found;
  return items[found].id;
}
