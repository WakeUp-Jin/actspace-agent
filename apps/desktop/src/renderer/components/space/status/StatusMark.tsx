import type { MemberStatus } from "@actspace/shared";
import { cn } from "../../ui/cn";
import { STATUS_LABEL } from "../model/space-selectors";

/** 成员状态的点（规范第 17 节）：形状和颜色由状态决定，后端算好状态，这里只负责画。 */
const MARK_CLASS: Record<MemberStatus, string> = {
  "awaiting-decision": "rounded-act-pill bg-warning motion-safe:animate-pulse",
  error: "rounded-act-pill bg-danger",
  working: "rounded-act-pill bg-operational motion-safe:animate-pulse",
  "has-result": "rounded-act-pill border-[1.5px] border-operational",
  idle: "rounded-act-pill bg-text-faint opacity-55",
  stopped: "rounded-act-xs border-[1.5px] border-text-faint",
  halted: "rounded-act-xs bg-text-faint opacity-40",
};

export function StatusMark({ status, className = "" }: { status: MemberStatus; className?: string }) {
  return <span role="img" aria-label={STATUS_LABEL[status]} className={cn("inline-block size-1.5 shrink-0", MARK_CLASS[status], className)} />;
}

/** 状态名文字的颜色（头部胶囊、成员面板组头用）。 */
export const STATUS_TEXT_CLASS: Record<MemberStatus, string> = {
  "awaiting-decision": "text-warning",
  error: "text-danger",
  working: "text-operational",
  "has-result": "text-operational",
  idle: "text-text-faint",
  stopped: "text-text-faint",
  halted: "text-text-faint",
};
