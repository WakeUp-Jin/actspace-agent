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
  if (block.kind === "bash") return block.status === "failed" || (typeof block.exitCode === "number" && block.exitCode !== 0);
  return "status" in block && (block.status === "failed" || block.status === "denied");
};

/** 合并行的文案：「读取了 3 个文件」「搜索了 2 次」「执行了 4 个命令」。 */
export function groupLabel(group: GroupKind, count: number): string {
  return group === "read" ? `读取了 ${count} 个文件` : group === "search" ? `搜索了 ${count} 次` : `执行了 ${count} 个命令`;
}

/** 展开后每一行的动作和目标（命令用等宽字体，由调用方按 kind 判断）。 */
export function groupItemLine(block: MessageBlock): { readonly verb: string; readonly target: string; readonly mono: boolean } {
  const scope = (value?: string) => (value ? `（${value}）` : "");
  switch (block.kind) {
    case "read": return { verb: "读取", target: block.document?.name ?? block.filePath, mono: false };
    case "grep": return { verb: "搜索", target: `${block.pattern}${scope(block.scope)}`, mono: false };
    case "glob": return { verb: "查找", target: `${block.pattern}${scope(block.scope)}`, mono: false };
    case "search": return { verb: "搜索", target: `${block.query}${scope(block.scope)}`, mono: false };
    case "web_search": return { verb: block.mode === "url" ? "获取" : "搜索", target: block.url ?? block.query ?? block.displayText, mono: false };
    case "deep_search": return { verb: "深度搜索", target: block.question, mono: false };
    case "bash": return { verb: "", target: block.command || block.title, mono: true };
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
