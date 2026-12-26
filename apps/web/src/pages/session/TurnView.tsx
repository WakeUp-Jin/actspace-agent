import { countSteps, formatProcessLabel, type MessageBlock } from "@actspace/shared";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { ChevronRight } from "lucide-react";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { blockCallId, itemBlocks, type TranscriptItem } from "../../sessions/transcript-model";
import { reportText, workedMs, type Turn } from "../../sessions/turn-model";
import { Pressable } from "../../ui/Pressable";
import { cn } from "../../ui/cn";
import { AssistantText } from "./blocks/AssistantText";
import { EditLine } from "./blocks/EditLine";
import { ErrorRow } from "./blocks/ErrorRow";
import { EventRow } from "./blocks/EventRow";
import { GenericToolRow } from "./blocks/GenericToolRow";
import { SubagentLetter } from "./blocks/SubagentLetter";
import { ThinkingRow } from "./blocks/ThinkingRow";
import { TodoCard } from "./blocks/TodoCard";
import { ToolGroup } from "./blocks/ToolGroup";
import { UserBubble } from "./blocks/UserBubble";
import { buildProcessRows, groupOf } from "./timeline-model";

function BlockView({ block }: { readonly block: MessageBlock }) {
  switch (block.kind) {
    case "user": return <UserBubble block={block} />;
    case "assistant": return <AssistantText content={block.content} />;
    case "thinking": return <ThinkingRow content={block.content} running={block.status === "running"} />;
    case "edit_diff":
    case "write_diff": return <EditLine block={block} />;
    case "todo": return <TodoCard todos={block.todos} completedCount={block.completedCount} />;
    case "error": return <ErrorRow title={block.title} content={block.content} />;
    case "background_notice": return block.taskKind === "agent_message" ? <SubagentLetter block={block} /> : <EventRow block={block} />;
    case "status":
    case "context_compaction": return <EventRow block={block} />;
    default: {
      const report = reportText(block);
      return report ? <AssistantText content={report} /> : <GenericToolRow block={block} />;
    }
  }
}

// 单行过程（工具行、思考）之间 6px，其余块之间 14px。
const LINE_KINDS: ReadonlySet<string> = new Set(["assistant", "todo", "error", "status", "context_compaction", "background_notice", "user"]);
const isLine = (item: TranscriptItem) => item.type === "explore" || (!LINE_KINDS.has(item.block.kind) && !reportText(item.block));
// 来信卡片和汇报正文不收进过程折叠。
const isKeptOut = (item: TranscriptItem) => item.type === "block" && ((item.block.kind === "background_notice" && item.block.taskKind === "agent_message") || reportText(item.block) !== undefined);

export function ItemView({ item }: { readonly item: TranscriptItem }) {
  if (item.type === "explore") return <ToolGroup group="read" blocks={item.blocks} />;
  const group = groupOf(item.block);
  return (
    <div className={cn(isLine(item) && "tl-proc")}>
      {group ? <ToolGroup group={group} blocks={[item.block]} /> : <BlockView block={item.block} />}
    </div>
  );
}

type TurnViewProps = {
  readonly turn: Turn;
  /** 正在进行的一轮：过程直接展开。 */
  readonly active: boolean;
  /** 待审批请求，按工具的 callId 索引；卡片挂在对应工具那一行之后。 */
  readonly approvalsByCall: ReadonlyMap<string, readonly ApprovalRequest[]>;
  readonly renderApproval: (request: ApprovalRequest) => ReactNode;
  /** 已经决定过的审批（approvalsByCall 里也有）：工具行照常显示，审批结果的灰字挂在它后面。 */
  readonly settledCallIds?: ReadonlySet<string>;
  /** 等模型首个输出时的占位、找不到工具的审批卡等，放在过程最后。 */
  readonly trailing?: ReactNode;
};

/** 一轮：用户消息 →（完成后折叠成「过程 · 23 步 · 2 分 14 秒 ›」的）过程 → 回复 → 错误 / 状态。 */
export function TurnView({ turn, active, approvalsByCall, renderApproval, settledCallIds, trailing }: TurnViewProps) {
  const [open, setOpen] = useState(false);
  const settled = settledCallIds;
  const isPending = (id: string | null): id is string => id !== null && approvalsByCall.has(id) && !settled?.has(id);
  const hasApprovals = turn.process.some(item => itemBlocks(item).some(block => isPending(blockCallId(block))));
  const folded = !active && !hasApprovals && turn.process.length > 0 && turn.reply.length > 0;
  // 折叠后来信卡片和汇报正文不收进「过程」，排在过程后、回复前（与桌面端一致）。
  const letters = folded ? turn.process.filter(isKeptOut) : [];
  const processItems = letters.length ? turn.process.filter(item => !isKeptOut(item)) : turn.process;
  const callIds = useMemo(() => new Set([...approvalsByCall.keys()].filter(id => !settled?.has(id))), [approvalsByCall, settled]);
  const settledAfter = (blocks: readonly MessageBlock[]) => blocks.flatMap(block => { const id = blockCallId(block); return id !== null && settled?.has(id) ? approvalsByCall.get(id) ?? [] : []; }).map(request => <div key={request.requestId}>{renderApproval(request)}</div>);
  const rows = useMemo(() => buildProcessRows(processItems, callIds), [processItems, callIds]);
  const process = rows.map(row => {
    if (row.type === "group") return <Fragment key={row.key}><div className="tl-proc"><ToolGroup group={row.group} blocks={row.blocks} /></div>{settledAfter(row.blocks)}</Fragment>;
    if (row.type === "approval") return <Fragment key={row.key}>{(approvalsByCall.get(row.callId) ?? []).map(request => <div key={request.requestId}>{renderApproval(request)}</div>)}</Fragment>;
    return <Fragment key={row.key}><ItemView item={row.item} />{settledAfter(itemBlocks(row.item))}</Fragment>;
  });
  return (
    <>
      {turn.user ? <div className="tl-user flex flex-col"><UserBubble block={turn.user} /></div> : null}
      {folded ? (
        <div className="tl-proc">
          <Pressable className="tl flex rounded-act-xs active:bg-transparent" aria-expanded={open} onClick={() => setOpen(value => !value)}>
            <span className="tl-verb">{formatProcessLabel(countSteps(processItems.flatMap(itemBlocks)), workedMs(turn))}</span>
            <ChevronRight size={14} aria-hidden className={cn("transition-transform duration-(--motion-fast)", open && "rotate-90")} />
          </Pressable>
          {open ? <div className="timeline mt-2">{process}</div> : null}
        </div>
      ) : process}
      {letters.map(item => <ItemView key={item.key} item={item} />)}
      {trailing}
      {turn.reply.map(item => <ItemView key={item.key} item={item} />)}
      {turn.tail.map(item => <ItemView key={item.key} item={item} />)}
    </>
  );
}
