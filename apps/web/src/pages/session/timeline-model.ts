import type { MessageBlock } from "@actspace/shared";
import { blockCallId, type TranscriptItem } from "../../sessions/transcript-model";

// 进行中 / 已完成一轮的「过程」怎么摆（前端规范 §6.2）：
// 相邻的同类工具合并成一行，点开逐条显示；审批卡挂在对应工具那一行之后。

export type GroupKind = "read" | "search" | "bash";

export type ProcessRow =
  | { readonly type: "group"; readonly key: string; readonly group: GroupKind; readonly blocks: readonly MessageBlock[] }
  | { readonly type: "approval"; readonly key: string; readonly callId: string }
  | { readonly type: "item"; readonly key: string; readonly item: TranscriptItem };

const SEARCH_KINDS: ReadonlySet<string> = new Set(["search", "grep", "glob", "web_search", "deep_search"]);

export function groupOf(block: MessageBlock): GroupKind | null {
  if (block.kind === "read") return "read";
  if (SEARCH_KINDS.has(block.kind)) return "search";
  if (block.kind === "bash") return "bash";
  return null;
}

const blockKey = (block: MessageBlock) => block.renderKey ?? block.id;

/**
 * 把过程条目摊成行：读文件、搜索、执行命令各自按「相邻同类」合并；其余块（思考、编辑、清单、通知…）单独一行。
 * 有待审批请求的工具会截断合并：它自己（命令类由审批卡代替这一行）和后面的审批行单独放。
 */
export function buildProcessRows(items: readonly TranscriptItem[], approvalCallIds: ReadonlySet<string>): ProcessRow[] {
  const rows: ProcessRow[] = [];
  let open: { group: GroupKind; blocks: MessageBlock[] } | null = null;
  const flush = () => {
    if (open) rows.push({ type: "group", key: `group:${blockKey(open.blocks[0])}`, group: open.group, blocks: open.blocks });
    open = null;
  };
  for (const item of items) {
    const blocks = item.type === "explore" ? item.blocks : [item.block];
    for (const block of blocks) {
      const group = groupOf(block);
      const callId = blockCallId(block);
      const pending = callId !== null && approvalCallIds.has(callId);
      if (pending) {
        flush();
        if (block.kind !== "bash") {
          if (group) rows.push({ type: "group", key: `group:${blockKey(block)}`, group, blocks: [block] });
          else rows.push({ type: "item", key: `${item.key}:${block.id}`, item: { type: "block", key: `${item.key}:${block.id}`, block } });
        }
        rows.push({ type: "approval", key: `approval:${callId}`, callId });
        continue;
      }
      if (group) {
        if (open && open.group !== group) flush();
        if (open) open.blocks.push(block); else open = { group, blocks: [block] };
        continue;
      }
      flush();
      rows.push({ type: "item", key: item.type === "block" ? item.key : `${item.key}:${block.id}`, item: item.type === "block" ? item : { type: "block", key: `${item.key}:${block.id}`, block } });
    }
  }
  flush();
  return rows;
}

const RUNNING: ReadonlySet<string | undefined> = new Set(["running", "pending"]);
export const isRunningBlock = (block: MessageBlock): boolean => "status" in block && RUNNING.has(block.status as string | undefined);
export const isFailedBlock = (block: MessageBlock): boolean => {
  if (block.kind === "bash") return block.status === "failed" || block.status === "outcome-unknown" || (typeof block.exitCode === "number" && block.exitCode !== 0);
  return "status" in block && (block.status === "failed" || block.status === "denied" || block.status === "outcome-unknown");
};

/** 命令没有进入执行：没开始（服务重启前没派发）、被拒绝、审批过期，或块上明确带 notExecuted。实时和刷新后都按这条判断。 */
export const isNotExecutedBlock = (block: MessageBlock): boolean =>
  block.kind === "bash" && (block.notExecuted === true || block.status === "not-started" || block.status === "denied" || block.status === "expired");

/** 已开始但没拿到结果（服务重启把调用留在半路）：不能说执行了，也不能说未执行，单独一类。 */
export const isOutcomeUnknownBlock = (block: MessageBlock): boolean => "status" in block && block.status === "outcome-unknown";

/** 被停止的命令：可能已经跑了一半、产生了效果，既不说执行了也不说未执行。 */
export const isCancelledBlock = (block: MessageBlock): boolean => block.kind === "bash" && block.status === "cancelled" && block.notExecuted !== true;

const NOT_EXECUTED_VERB: Readonly<Record<string, string>> = { denied: "已拒绝", expired: "已过期" };

const GROUP_UNIT: Readonly<Record<GroupKind, { readonly ran: (count: number) => string; readonly lead: (word: string, count: number) => string }>> = {
  read: { ran: count => `读取了 ${count} 个文件`, lead: (word, count) => `${word} ${count} 个文件` },
  search: { ran: count => `搜索了 ${count} 次`, lead: (word, count) => `${word} ${count} 次搜索` },
  bash: { ran: count => `执行了 ${count} 个命令`, lead: (word, count) => `${word} ${count} 个命令` },
};

/** 合并行的文案：「读取了 3 个文件」「搜索了 2 次」「执行了 4 个命令」；命令分四类：执行了、未执行（没开始/拒绝/过期）、取消（停止）、结果未知（开始了但没拿到结果，读取和搜索也有这一类）。例：「未执行 1 个命令」「执行了 2 个命令，取消 1 个，结果未知 1 个」。 */
export function groupLabel(group: GroupKind, blocks: readonly MessageBlock[]): string {
  const unknown = blocks.filter(isOutcomeUnknownBlock).length;
  const skipped = group === "bash" ? blocks.filter(block => isNotExecutedBlock(block) && !isOutcomeUnknownBlock(block)).length : 0;
  const cancelled = group === "bash" ? blocks.filter(isCancelledBlock).length : 0;
  const ran = blocks.length - unknown - skipped - cancelled;
  const unit = GROUP_UNIT[group];
  const parts = [
    ...(ran > 0 ? [{ word: "", count: ran }] : []),
    ...(skipped > 0 ? [{ word: "未执行", count: skipped }] : []),
    ...(cancelled > 0 ? [{ word: "取消", count: cancelled }] : []),
    ...(unknown > 0 ? [{ word: "结果未知", count: unknown }] : []),
  ];
  return parts.map(({ word, count }, index) => (index === 0 ? (word ? unit.lead(word, count) : unit.ran(count)) : `${word} ${count} 个`)).join("，");
}

/** 展开后每一行的动作和目标（命令用等宽字体，由调用方按 kind 判断）。 */
export function groupItemLine(block: MessageBlock): { readonly verb: string; readonly target: string; readonly mono: boolean } {
  const line = toolItemLine(block);
  return isOutcomeUnknownBlock(block) ? { ...line, verb: "结果未知" } : line;
}

function toolItemLine(block: MessageBlock): { readonly verb: string; readonly target: string; readonly mono: boolean } {
  const scope = (value?: string) => (value ? `（${value}）` : "");
  switch (block.kind) {
    case "read": return { verb: "读取", target: block.document?.name ?? block.filePath, mono: false };
    case "grep": return { verb: "搜索", target: `${block.pattern}${scope(block.scope)}`, mono: false };
    case "glob": return { verb: "查找", target: `${block.pattern}${scope(block.scope)}`, mono: false };
    case "search": return { verb: "搜索", target: `${block.query}${scope(block.scope)}`, mono: false };
    case "web_search": return { verb: block.mode === "url" ? "获取" : "搜索", target: block.url ?? block.query ?? block.displayText, mono: false };
    case "deep_search": return { verb: "深度搜索", target: block.question, mono: false };
    case "bash": return { verb: isNotExecutedBlock(block) ? NOT_EXECUTED_VERB[block.status] ?? "未执行" : isCancelledBlock(block) ? "已取消" : "", target: block.command || block.title, mono: true };
    default: return { verb: "", target: "", mono: false };
  }
}

/** 「工作了 2 分 14 秒」；拿不到耗时时是「查看过程」。 */
export function formatWorkedZh(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return "查看过程";
  const total = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60), seconds = total % 60;
  if (minutes <= 0) return `工作了 ${seconds} 秒`;
  return seconds === 0 ? `工作了 ${minutes} 分` : `工作了 ${minutes} 分 ${seconds} 秒`;
}
