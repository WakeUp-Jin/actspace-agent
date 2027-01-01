import { Circle, CircleCheck, CircleDashed, CircleX, Hourglass } from "lucide-react";
import type { BoardTaskStatus } from "@actspace/shared";
import { cn } from "../../ui/cn";
import { TASK_STATUS_LABEL } from "../model/space-selectors";

const TONE_CLASS: Record<BoardTaskStatus, string> = {
  planned: "text-text-faint",
  assigned: "text-text-faint",
  "in-progress": "text-operational",
  done: "text-operational",
  blocked: "text-warning",
  cancelled: "text-text-faint",
};

/** 进行中：圆环加半圆填充（lucide 里没有现成的）。 */
function HalfCircle() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6a6 6 0 0 1 0 12z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 任务状态图标（规范 10.2）：待派点线圈、已派虚线圈、进行中半圆填充、做完勾圈、卡住沙漏、取消叉圈。 */
export function TaskStatusIcon({ status }: { status: BoardTaskStatus }) {
  const label = TASK_STATUS_LABEL[status];
  return (
    <span role="img" aria-label={label} title={label} className={cn("inline-grid place-items-center", TONE_CLASS[status])}>
      {status === "planned" ? <Circle size={16} strokeDasharray="0.5 4.2" /> : null}
      {status === "assigned" ? <CircleDashed size={16} /> : null}
      {status === "in-progress" ? <HalfCircle /> : null}
      {status === "done" ? <CircleCheck size={16} /> : null}
      {status === "blocked" ? <Hourglass size={16} /> : null}
      {status === "cancelled" ? <CircleX size={16} /> : null}
    </span>
  );
}
