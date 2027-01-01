import { memo, useEffect, useRef } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { BoardRollup, BoardTask, BoardTaskStatus, SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { SpaceTime } from "../SpaceTime";
import { TASK_STATUS_LABEL, resolveParty } from "../model/space-selectors";
import { PartyAvatar } from "./PartyAvatar";
import { TaskStatusIcon } from "./TaskStatusIcon";
import { partyName } from "./feed-model";

export const BOARD_LIT_CLASS = "bg-info-soft";

/** 每深一层往里 12px；树最多 6 层。 */
const ROW_INDENT = ["pl-2", "pl-5", "pl-8", "pl-11", "pl-14", "pl-17"] as const;
/** 展开内容的左缘对齐编号：行的缩进 + 状态图标 16 + 间距 8；有分组的看板再加展开箭头那一列 12 + 8。 */
const DETAIL_INDENT = ["ml-8", "ml-11", "ml-14", "ml-17", "ml-20", "ml-23"] as const;
const DETAIL_INDENT_NESTED = ["ml-13", "ml-16", "ml-19", "ml-22", "ml-25", "ml-28"] as const;
const at = <T,>(list: readonly T[], depth: number): T => list[Math.min(Math.max(depth, 1), list.length) - 1]!;

const ROW_CLASS = "flex min-h-9 w-full items-center gap-2 rounded-act-md pr-2 transition-colors duration-(--motion-slow) hover:bg-hover-overlay [cursor:pointer]";
const ID_CLASS = "min-w-7 shrink-0 font-mono text-act-xxs text-text-faint";

type RowCommon = { task: BoardTask; depth: number; status: BoardTaskStatus; detail: SpaceDetail; lit: boolean };

function Assignee({ task, detail }: { task: BoardTask; detail: SpaceDetail }) {
  if (task.assignee === undefined) return null;
  const party = resolveParty(detail, { kind: "agent", agentId: task.assignee });
  return <span className="shrink-0" title={`派给 ${partyName(party)}`}><PartyAvatar party={party} spaceAvatar={detail.space.avatar} size={18} /></span>;
}

/** 有子任务的任务：点它展开、收起下面的任务。状态和进度是从下面的任务算的。 */
export const BoardGroupRow = /* @__PURE__ */ memo(function BoardGroupRow({ task, depth, status, rollup, open, detail, lit, onToggle }: RowCommon & {
  rollup: BoardRollup | undefined; open: boolean; onToggle: (id: string, open: boolean) => void;
}) {
  const requirement = task.detail.trim();
  return (
    <div data-board-id={`task:${task.id}`} data-board-group="" data-open={open}>
      <PlainButton aria-expanded={open} className={cn(ROW_CLASS, at(ROW_INDENT, depth), lit && BOARD_LIT_CLASS)} onClick={() => onToggle(task.id, !open)}>
        <ChevronRight size={12} aria-hidden="true" className={cn("shrink-0 text-text-faint transition-transform duration-(--motion-base)", open && "rotate-90")} />
        <TaskStatusIcon status={status} />
        <span className={ID_CLASS}>{task.id}</span>
        <span className={cn("min-w-0 flex-1 truncate text-act-sm font-medium", status === "cancelled" ? "text-text-faint line-through" : "text-text-main")} title={task.title}>{task.title}</span>
        {rollup ? (
          <>
            <span className="shrink-0 whitespace-nowrap text-act-xxs tabular-nums text-text-muted" data-board-progress="">{rollup.done}/{rollup.total}</span>
            <span className="h-1 w-10 shrink-0 overflow-hidden rounded-act-pill bg-line" aria-hidden="true">
              <span className="block h-full rounded-act-pill bg-operational" style={{ width: `${rollup.total > 0 ? (rollup.done / rollup.total) * 100 : 0}%` }} />
            </span>
            {rollup.blocked > 0 ? <span className="shrink-0 whitespace-nowrap text-act-xxs text-warning">卡住 {rollup.blocked}</span> : null}
          </>
        ) : null}
        <Assignee task={task} detail={detail} />
      </PlainButton>
      {open && requirement ? (
        <div className={cn("mb-1 mr-2 line-clamp-3 text-act-xs leading-relaxed text-text-muted [overflow-wrap:anywhere]", at(DETAIL_INDENT_NESTED, depth))} title={requirement}>{requirement}</div>
      ) : null}
    </div>
  );
});

/** 没有子任务的任务：点它展开具体要求和最近进展。`nested` 是看板上有分组，左边给展开箭头那一列留位置。 */
export const BoardTaskRow = /* @__PURE__ */ memo(function BoardTaskRow({ task, depth, status, detail, lit, open, nested, onToggle }: RowCommon & {
  open: boolean; nested: boolean; onToggle: (id: string) => void;
}) {
  const assignee = task.assignee === undefined ? null : partyName(resolveParty(detail, { kind: "agent", agentId: task.assignee }));
  return (
    <div data-board-id={`task:${task.id}`} data-open={open}>
      <PlainButton aria-expanded={open} className={cn(ROW_CLASS, at(ROW_INDENT, depth), lit && BOARD_LIT_CLASS)} onClick={() => onToggle(task.id)}>
        {nested ? <span className="w-3 shrink-0" aria-hidden="true" /> : null}
        <TaskStatusIcon status={status} />
        <span className={ID_CLASS}>{task.id}</span>
        <span className={cn("min-w-0 flex-1 truncate text-act-sm font-medium", status === "cancelled" ? "text-text-faint line-through" : "text-text-main")}>{task.title}</span>
        <Assignee task={task} detail={detail} />
        <ChevronDown size={12} aria-hidden="true" className={cn("shrink-0 text-text-faint transition-transform duration-(--motion-base)", open && "rotate-180")} />
      </PlainButton>
      {open ? (
        <div className={cn("space-row-fresh mb-2 mr-2 mt-0.5 flex flex-col gap-1 text-act-xs leading-relaxed text-text-main", at(nested ? DETAIL_INDENT_NESTED : DETAIL_INDENT, depth))}>
          <div><span className="mr-1.5 text-text-faint">具体要求</span>{task.detail || "没有写具体要求"}</div>
          <div><span className="mr-1.5 text-text-faint">最近进展</span>{task.note ? task.note : "还没有进展"}</div>
          <div className="text-text-muted">{assignee === null ? "" : `派给 ${assignee} · `}{TASK_STATUS_LABEL[status]} · <SpaceTime at={task.updatedAt} /></div>
        </div>
      ) : null}
    </div>
  );
});

/**
 * 一层里还有没挂上的子任务：这一行滚进视野就接着挂一页，不放「更多」按钮。
 * `limit` 变了重新观察：挂完一页后它还在视野里（行少、窗口高）的话，接着挂下一页。
 */
export function BoardMoreRows({ parent, limit, onMore }: { parent: string; limit: number; onMore: (parent: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onMore(parent);
    }, { rootMargin: "0px 0px 240px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [parent, limit, onMore]);
  return <div ref={ref} data-board-more={parent} className="h-px" aria-hidden="true" />;
}
