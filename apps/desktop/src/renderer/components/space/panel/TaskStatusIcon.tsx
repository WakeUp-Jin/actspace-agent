import type { BoardTaskStatus } from "@actspace/shared";
import { cn } from "../../ui/cn";
import { TASK_STATUS_LABEL } from "../model/space-selectors";

/** 只有在做的和卡住的带颜色；做完的回到灰色，一列里不抢没做完的。 */
const TONE_CLASS: Record<BoardTaskStatus, string> = {
  planned: "text-text-subtle",
  assigned: "text-text-faint",
  "in-progress": "text-operational",
  done: "text-text-subtle",
  blocked: "text-warning",
  cancelled: "text-text-subtle",
};

function Glyph({ status }: { status: BoardTaskStatus }) {
  switch (status) {
    case "planned":
      return <circle cx="12" cy="12" r="9" strokeDasharray="0.01 4.7" />;
    case "assigned":
      return <circle cx="12" cy="12" r="9" />;
    case "in-progress":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 6.45a5.55 5.55 0 0 1 0 11.1z" fill="currentColor" stroke="none" />
        </>
      );
    case "done":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m7.95 12.3 2.85 2.85 5.25-5.85" />
        </>
      );
    case "blocked":
      return (
        <>
          <circle cx="12" cy="12" r="10.1" fill="currentColor" stroke="none" />
          <path d="M9.45 8.25v7.5M14.55 8.25v7.5" className="stroke-surface" />
        </>
      );
    case "cancelled":
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m9 9 6 6M15 9l-6 6" />
        </>
      );
  }
}

/**
 * 任务状态图标（规范 10.2）：同一个圆，从空到满。待派点线圈、已派实线圈、进行中半满、做完勾圈、
 * 卡住实心圆里两道竖线、取消叉圈。画法和 lucide 一样（24 的画布、2 的线宽），和旁边的图标一样粗。
 */
export function TaskStatusIcon({ status, className }: { status: BoardTaskStatus; className?: string }) {
  const label = TASK_STATUS_LABEL[status];
  return (
    <span role="img" aria-label={label} title={label} className={cn("inline-grid size-3.5 shrink-0 place-items-center", TONE_CLASS[status], className)}>
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" className="stroke-2" aria-hidden="true">
        <Glyph status={status} />
      </svg>
    </span>
  );
}
