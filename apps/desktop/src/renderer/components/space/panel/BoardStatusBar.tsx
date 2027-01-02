import { memo } from "react";
import type { BoardLiveStatus, BoardRollup } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { TASK_STATUS_LABEL } from "../model/space-selectors";
import { BOARD_STATUS_ORDER, type BoardFilter } from "./board-rows";

/** 分布条和图例的颜色：做完的回到灰色，在做的绿色，卡住的警示色，还没动的最浅。 */
export const BOARD_STATUS_FILL: Record<BoardLiveStatus, string> = {
  done: "bg-text-faint",
  "in-progress": "bg-operational",
  blocked: "bg-warning",
  assigned: "bg-text-subtle/80",
  planned: "bg-toggle-off",
};

const BAR_SIZE = {
  /** 顶上整块看板的那一条。 */
  lg: "h-1.5 gap-0.5",
  /** 小节标题下面，通栏。 */
  md: "h-1 gap-px",
  /** 分组行、成员行右边。 */
  mini: "h-1 w-12 shrink-0 gap-px",
} as const;

const rollupText = (rollup: BoardRollup): string => BOARD_STATUS_ORDER.filter((status) => rollup[status] > 0).map((status) => `${TASK_STATUS_LABEL[status]} ${rollup[status]}`).join("，");

/** 一组任务按状态的分布：每种状态一段，宽度按件数。 */
export const BoardStatusBar = /* @__PURE__ */ memo(function BoardStatusBar({ rollup, size, className }: { rollup: BoardRollup; size: keyof typeof BAR_SIZE; className?: string }) {
  return (
    <span role="img" aria-label={rollupText(rollup)} title={rollupText(rollup)} className={cn("flex overflow-hidden rounded-act-pill", BAR_SIZE[size], rollup.total === 0 && BOARD_STATUS_FILL.planned, className)}>
      {BOARD_STATUS_ORDER.map((status) => (rollup[status] > 0 ? <span key={status} className={cn("min-w-0.5", BOARD_STATUS_FILL[status])} style={{ flexGrow: rollup[status] }} /> : null))}
    </span>
  );
});

/** 看板顶上：整块看板做完多少、各种状态各几条。图例能点，点了只看那一种，再点一次取消。 */
export function BoardOverview({ summary, filter, onStatus }: { summary: BoardRollup; filter: BoardFilter; onStatus: (status: BoardLiveStatus) => void }) {
  return (
    <div className="pb-2 pt-2.5" data-board-overview="">
      <div className="mb-1.5 flex items-baseline gap-2 text-act-sm">
        <span className="font-semibold text-text-main">全部任务</span>
        <span className="text-act-xs tabular-nums text-text-faint">{summary.done}/{summary.total}</span>
      </div>
      <BoardStatusBar rollup={summary} size="lg" />
      <div className="-mx-1.5 mt-1.5 flex flex-wrap gap-0.5">
        {BOARD_STATUS_ORDER.map((status) => {
          const pressed = filter === status;
          return (
            <PlainButton
              key={status}
              aria-pressed={pressed}
              disabled={summary[status] === 0}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-act-sm px-1.5 text-act-xs leading-5 transition-colors duration-(--motion-fast) enabled:[cursor:pointer] disabled:opacity-50",
                pressed ? "bg-selected text-text-main" : "text-text-faint enabled:hover:bg-hover-overlay",
              )}
              onClick={() => onStatus(status)}
            >
              <span className={cn("size-2 rounded-act-xs", BOARD_STATUS_FILL[status])} aria-hidden="true" />
              {TASK_STATUS_LABEL[status]}
              <span className={cn("font-medium tabular-nums", pressed ? "text-text-main" : "text-text-muted")}>{summary[status]}</span>
            </PlainButton>
          );
        })}
      </div>
    </div>
  );
}
