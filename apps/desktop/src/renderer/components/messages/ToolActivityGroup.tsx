import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { formatProcessLabel } from "@actspace/shared";

/**
 * 工具活动组：把一个 turn 内连续的 thinking / 工具 / 工具间旁白 content 聚合展示。
 *
 * - running：全部过程行按顺序平铺，不收起、不限量，也不做固定高度滚动视口。
 * - done：塌缩成单行 「过程 · N 步 · X」，默认折叠，点击展开完整过程。最终回复由父组件渲染在折叠块外。
 *
 * 折叠交互与子 Agent transcript panel 同源，共用 `formatProcessLabel` 文案。
 */

const RUNNING_FLOW_CLASS = "message-flow flex flex-col";
const DONE_GROUP_CLASS = "tool-activity-done flex flex-col gap-[9px]";
const TOGGLE_CLASS =
  "tool-activity-toggle inline-flex w-fit items-center gap-1.5 rounded-act-sm border-0 bg-transparent px-[var(--conversation-text-inset)] py-0.5 text-act-sm font-normal leading-5 text-text-muted transition-colors duration-(--motion-base) ease-in-out hover:text-text-main";
const QUIET_CHEVRON_CLASS = "opacity-0 group-hover/toggle:opacity-100 group-focus-visible/toggle:opacity-100";
const DONE_FLOW_CLASS = "message-flow flex flex-col";

function FoldToggle({ expanded, onToggle, quiet = false, children }: { expanded: boolean; onToggle: () => void; quiet?: boolean; children: ReactNode }) {
  return (
    <button className={quiet ? `group/toggle ${TOGGLE_CLASS}` : TOGGLE_CLASS} type="button" aria-expanded={expanded} onClick={onToggle}>
      <span className={quiet ? "min-w-0" : undefined}>{children}</span>
      {expanded ? (
        <ChevronDown size={15} aria-hidden="true" />
      ) : (
        <ChevronRight size={15} aria-hidden="true" {...(quiet ? { className: QUIET_CHEVRON_CLASS, "data-quiet-chevron": true } : {})} />
      )}
    </button>
  );
}

export function ToolActivityGroup({
  running,
  durationMs,
  steps,
  label,
  open,
  onToggle,
  quietChevron = false,
  children,
}: {
  running: boolean;
  durationMs?: number;
  /** 工具调用次数；只读到半轮时不给。 */
  steps?: number;
  /** 折叠头文字；缺省是「过程 · N 步 · X」。 */
  label?: ReactNode;
  /** 展开状态由外面管（Space 消息流要在定位时展开）；缺省自己管。 */
  open?: boolean;
  onToggle?: () => void;
  /** 箭头平时只占位，悬停、聚焦、展开时才出现（Space 消息流）。 */
  quietChevron?: boolean;
  children: ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const expanded = open ?? own;

  useEffect(() => { setOwn(false); }, [running]);

  if (running) return <div className={RUNNING_FLOW_CLASS}>{children}</div>;

  return (
    <div className={DONE_GROUP_CLASS}>
      <FoldToggle expanded={expanded} quiet={quietChevron} onToggle={onToggle ?? (() => setOwn((value) => !value))}>{label ?? formatProcessLabel(steps, durationMs)}</FoldToggle>
      {expanded ? <div className={DONE_FLOW_CLASS}>{children}</div> : null}
    </div>
  );
}
