import { ChevronDown, ChevronRight } from "lucide-react";
import { Children, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { formatWorkedDuration } from "./workedDuration";

/**
 * 工具活动组：把一个 turn 内连续的 thinking / 工具 / 工具间旁白 content 聚合展示。
 *
 * - running：平铺过程行（不做固定高度滚动视口，执行中保持正常阅读节奏）。行数多了只挂最近的一段，
 *   更早的、已经有结果的行收进一行「更早的 N 步」，点开才挂上（见 `foldedRowCount`）。
 * - done：塌缩成单行 `Worked for Xs`，默认折叠，点击展开完整过程。最终回复由父组件渲染在折叠块外。
 *
 * 折叠交互与子 Agent transcript panel 同源，共用 `formatWorkedDuration` 文案。
 */

const RUNNING_FLOW_CLASS = "message-flow flex flex-col";
const DONE_GROUP_CLASS = "tool-activity-done flex flex-col gap-[9px]";
const TOGGLE_CLASS =
  "tool-activity-toggle inline-flex w-fit items-center gap-1.5 rounded-act-sm border-0 bg-transparent px-[var(--conversation-text-inset)] py-0.5 text-act-sm font-normal leading-5 text-text-muted transition-colors duration-(--motion-base) ease-in-out hover:text-text-main";
const DONE_FLOW_CLASS = "message-flow flex flex-col";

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

function FoldToggle({ expanded, onToggle, children }: { expanded: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button className={TOGGLE_CLASS} type="button" aria-expanded={expanded} onClick={onToggle}>
      <span>{children}</span>
      {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
    </button>
  );
}

export function ToolActivityGroup({
  running,
  durationMs,
  settledRows = 0,
  children,
}: {
  running: boolean;
  durationMs?: number;
  /** 从头数起已经有结果的过程行数；运行中只有这一段可以收起。 */
  settledRows?: number;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showEarlier, setShowEarlier] = useState(false);

  useEffect(() => { setExpanded(false); setShowEarlier(false); }, [running]);

  if (running) {
    const rows = Children.toArray(children);
    const folded = foldedRowCount(rows.length, settledRows);
    return (
      <div className={RUNNING_FLOW_CLASS}>
        {folded > 0 ? <FoldToggle expanded={showEarlier} onToggle={() => setShowEarlier((value) => !value)}>更早的 {folded} 步</FoldToggle> : null}
        {folded > 0 && !showEarlier ? rows.slice(folded) : rows}
      </div>
    );
  }

  return (
    <div className={DONE_GROUP_CLASS}>
      <FoldToggle expanded={expanded} onToggle={() => setExpanded((value) => !value)}>{formatWorkedDuration(durationMs)}</FoldToggle>
      {expanded ? <div className={DONE_FLOW_CLASS}>{children}</div> : null}
    </div>
  );
}
