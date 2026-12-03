import type { MessageBlock } from "@actspace/shared";
import { itemBlocks, type TranscriptItem } from "./transcript-model";

// 时间线按轮次拆分（规则对齐桌面端 renderer/components/conversation/turns.ts）：
// 用户消息开一轮；过程（thinking、工具、工具间旁白）收进「Worked for」，末尾连续的助手回复留在外面，错误和状态提示放在最后。

export type UserBlock = Extract<MessageBlock, { kind: "user" }>;
export type AssistantBlock = Extract<MessageBlock, { kind: "assistant" }>;

export type Turn = {
  readonly key: string;
  readonly user: UserBlock | null;
  readonly process: readonly TranscriptItem[];
  readonly reply: readonly TranscriptItem[];
  /** 错误、状态提示（已停止等）、上下文压缩：不收进过程组。 */
  readonly tail: readonly TranscriptItem[];
};

const isKind = (item: TranscriptItem, kinds: ReadonlySet<string>) => item.type === "block" && kinds.has(item.block.kind);
const TAIL_KINDS: ReadonlySet<string> = new Set(["error", "status"]);
const ASSISTANT: ReadonlySet<string> = new Set(["assistant"]);
const SEPARATE: ReadonlySet<string> = new Set(["context_compaction", "workspace_preparation", "background_notice"]);

export function buildTurns(items: readonly TranscriptItem[]): Turn[] {
  const raw: { key: string; user: UserBlock | null; items: TranscriptItem[] }[] = [];
  let current: (typeof raw)[number] | null = null;
  for (const item of items) {
    if (item.type === "block" && item.block.kind === "user") {
      current = { key: item.key, user: item.block, items: [] };
      raw.push(current);
      continue;
    }
    // 子智能体完成通知不显示（派发卡片已经变成完成）：轮内读到的跳过；唤醒空闲会话的只断开上一轮。
    if (item.type === "block" && item.block.kind === "background_notice" && item.block.taskKind === "subagent") {
      if (!current || item.block.opensTurn !== false) current = null;
      continue;
    }
    // 轮内读到的通知留在这一轮里它被读到的位置；唤醒空闲会话的通知单独成一段。
    if (current && item.type === "block" && item.block.kind === "background_notice" && item.block.opensTurn === false) {
      current.items.push(item);
      continue;
    }
    if (isKind(item, SEPARATE)) {
      current = null;
      raw.push({ key: item.key, user: null, items: [item] });
      continue;
    }
    if (!current) { current = { key: `turn-${item.key}`, user: null, items: [] }; raw.push(current); }
    current.items.push(item);
  }
  return raw.map(({ key, user, items: list }) => {
    if (list.length === 1 && isKind(list[0], SEPARATE)) return { key, user, process: [], reply: [], tail: list };
    // 插件修改的结果行入队就显示，常出现在最终回复之后：和错误一样放轮尾，不把回复挤进过程。
    const isTail = (item: TranscriptItem) => isKind(item, TAIL_KINDS) || (item.type === "block" && item.block.kind === "background_notice" && item.block.taskKind === "plugin-edit");
    const tail = list.filter(isTail);
    const rest = list.filter(item => !isTail(item));
    let split = rest.length;
    while (split > 0 && isKind(rest[split - 1], ASSISTANT)) split -= 1;
    return { key, user, process: rest.slice(0, split), reply: rest.slice(split), tail };
  });
}

/** 过程耗时：第一个过程块到回复开始（没有回复就到最后一个过程块）。拿不到时间时为 undefined。 */
export function workedMs(turn: Turn): number | undefined {
  const blocks = turn.process.flatMap(itemBlocks);
  if (blocks.length === 0) return undefined;
  const start = Date.parse(blocks[0].createdAt);
  const endBlock = turn.reply.length ? itemBlocks(turn.reply[0])[0] : blocks[blocks.length - 1];
  const end = endBlock ? Date.parse(endBlock.createdAt) : Number.NaN;
  return Number.isFinite(start) && Number.isFinite(end) ? end - start : undefined;
}

/** 「Worked for 1m 12s」，和桌面端 formatWorkedDuration 一致。 */
export function formatWorked(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return "Worked";
  const total = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60), seconds = total % 60;
  if (minutes <= 0) return `Worked for ${seconds}s`;
  return seconds === 0 ? `Worked for ${minutes}m` : `Worked for ${minutes}m ${seconds}s`;
}

export const replyAssistants = (turn: Turn): AssistantBlock[] => turn.reply.flatMap(itemBlocks).filter((block): block is AssistantBlock => block.kind === "assistant");
