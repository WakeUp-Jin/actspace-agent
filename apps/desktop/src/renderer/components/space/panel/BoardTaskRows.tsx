import { memo, useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import type { BoardRollup, BoardTask, BoardTaskStatus, SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { SpaceTime } from "../SpaceTime";
import { TASK_STATUS_LABEL, resolveParty } from "../model/space-selectors";
import { BoardStatusBar } from "./BoardStatusBar";
import { PartyAvatar } from "./PartyAvatar";
import { TaskStatusIcon } from "./TaskStatusIcon";
import { partyName } from "./feed-model";

export const BOARD_LIT_CLASS = "bg-info-soft";

const ROW_CLASS = "flex w-full gap-2 rounded-act-sm px-2 py-1.5 transition-colors duration-(--motion-slow) hover:bg-hover-overlay [cursor:pointer]";
const ID_CLASS = "shrink-0 whitespace-nowrap text-act-xxs leading-5 tabular-nums text-text-faint";
const COUNT_CLASS = "shrink-0 whitespace-nowrap text-act-xs tabular-nums text-text-faint";
const BLOCKED_CLASS = "shrink-0 whitespace-nowrap text-act-xs tabular-nums text-warning";
/** 展开内容的左缘对齐标题：行的内边距 8 + 图标 14 + 间距 8。 */
const DETAIL_INDENT = "pl-7.5";

const titleTone = (status: BoardTaskStatus): string => (status === "cancelled" ? "text-text-faint line-through" : status === "done" ? "text-text-muted" : "text-text-main");

/** 层级线：每深一层左边多一道竖线，代替一层层往里缩进。小节下面第一层不画。 */
export function BoardRails({ count }: { count: number }) {
  if (count <= 0) return null;
  return <>{Array.from({ length: count }, (_, index) => <span key={index} className="ml-3.5 w-2 shrink-0 border-l border-line" aria-hidden="true" />)}</>;
}

export function BoardChevron({ open }: { open: boolean }) {
  return <ChevronRight size={14} aria-hidden="true" className={cn("shrink-0 text-text-subtle transition-transform duration-(--motion-base)", open && "rotate-90")} />;
}

function Assignee({ task, detail }: { task: BoardTask; detail: SpaceDetail }) {
  if (task.assignee === undefined) return null;
  const party = resolveParty(detail, { kind: "agent", agentId: task.assignee });
  return <span className="flex h-5 shrink-0 items-center" title={`派给 ${partyName(party)}`}><PartyAvatar party={party} spaceAvatar={detail.space.avatar} size={18} /></span>;
}

/** 分组右边：卡住几条、做完几条。取消了的分组没有进度。 */
export function BoardProgress({ rollup }: { rollup: BoardRollup | undefined }) {
  if (!rollup) return null;
  return (
    <>
      {rollup.blocked > 0 ? <span className={BLOCKED_CLASS}>卡住 {rollup.blocked}</span> : null}
      <span className={COUNT_CLASS} data-board-progress="">{rollup.done}/{rollup.total}</span>
    </>
  );
}

type GroupProps = {
  task: BoardTask; status: BoardTaskStatus; rollup: BoardRollup | undefined; open: boolean; detail: SpaceDetail; lit: boolean;
  onToggle: (id: string, open: boolean) => void;
};

/**
 * 第一层的分组：小节标题，滚动时吸在顶上。点它展开、收起这一节。
 * 不带状态图标：进度条已经说了做到哪儿。外层的 `section` 由看板面板画，吸顶只在那一节里生效。
 */
export const BoardSectionHead = /* @__PURE__ */ memo(function BoardSectionHead({ task, status, rollup, open, detail, lit, onToggle }: GroupProps) {
  const requirement = task.detail.trim();
  return (
    <>
      <div className="sticky top-0 z-1 bg-surface">
        <PlainButton
          aria-expanded={open}
          className={cn("grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-act-sm px-2 pb-1.5 pt-2 transition-colors duration-(--motion-slow) hover:bg-hover-overlay [cursor:pointer]", lit && BOARD_LIT_CLASS)}
          onClick={() => onToggle(task.id, !open)}
        >
          <BoardChevron open={open} />
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={cn("truncate text-act-sm font-semibold leading-5", titleTone(status))} title={task.title}>{task.title}</span>
            <span className={ID_CLASS}>{task.id}</span>
          </span>
          <span className="flex items-center gap-2">
            <BoardProgress rollup={rollup} />
            <Assignee task={task} detail={detail} />
          </span>
          {rollup ? <BoardStatusBar rollup={rollup} size="md" className="col-span-full" /> : null}
        </PlainButton>
      </div>
      {open && requirement ? <div className={cn("line-clamp-3 pb-1 pr-2 text-act-xs leading-relaxed text-text-faint [overflow-wrap:anywhere]", DETAIL_INDENT)} title={requirement}>{requirement}</div> : null}
    </>
  );
});

/** 小节里面的分组：一行。点它展开、收起下面的任务。 */
export const BoardGroupRow = /* @__PURE__ */ memo(function BoardGroupRow({ task, status, rollup, open, detail, lit, rails, onToggle }: GroupProps & { rails: number }) {
  const requirement = task.detail.trim();
  return (
    <div data-board-id={`task:${task.id}`} data-board-group="" data-open={open} className="flex scroll-mt-12">
      <BoardRails count={rails} />
      <div className="min-w-0 flex-1">
        <PlainButton aria-expanded={open} className={cn(ROW_CLASS, "items-center", lit && BOARD_LIT_CLASS)} onClick={() => onToggle(task.id, !open)}>
          <BoardChevron open={open} />
          <span className={cn("min-w-0 truncate text-act-sm font-medium leading-5", titleTone(status))} title={task.title}>{task.title}</span>
          <span className={ID_CLASS}>{task.id}</span>
          <span className="min-w-0 flex-1" />
          <BoardProgress rollup={rollup} />
          {rollup ? <BoardStatusBar rollup={rollup} size="mini" /> : null}
          <Assignee task={task} detail={detail} />
        </PlainButton>
        {open && requirement ? <div className={cn("line-clamp-3 pb-1 pr-2 text-act-xs leading-relaxed text-text-faint [overflow-wrap:anywhere]", DETAIL_INDENT)} title={requirement}>{requirement}</div> : null}
      </div>
    </div>
  );
});

/**
 * 没有子任务的任务：状态图标、编号、标题、负责人。点它展开具体要求和最近进展。
 * 卡住的把原因直接写在第二行；`path` 是按成员看时它在哪个分组下面，那时候不再画负责人头像。
 */
export const BoardTaskRow = /* @__PURE__ */ memo(function BoardTaskRow({ task, status, rails, detail, lit, open, path, onToggle }: {
  task: BoardTask; status: BoardTaskStatus; rails: number; detail: SpaceDetail; lit: boolean; open: boolean; path?: string; onToggle: (id: string) => void;
}) {
  const assignee = task.assignee === undefined ? null : partyName(resolveParty(detail, { kind: "agent", agentId: task.assignee }));
  const reason = status === "blocked" && !open ? task.note?.trim() : undefined;
  return (
    <div data-board-id={`task:${task.id}`} data-open={open} className="flex scroll-mt-12">
      <BoardRails count={rails} />
      <div className="min-w-0 flex-1">
        <PlainButton aria-expanded={open} className={cn(ROW_CLASS, "items-start", lit ? BOARD_LIT_CLASS : open && "bg-surface-subtle")} onClick={() => onToggle(task.id)}>
          <span className="flex h-5 shrink-0 items-center"><TaskStatusIcon status={status} /></span>
          <span className={cn(ID_CLASS, "min-w-6")}>{task.id}</span>
          <span className="grid min-w-0 flex-1">
            <span className={cn("truncate text-act-sm leading-5", titleTone(status))}>{task.title}</span>
            {path ? <span className="truncate text-act-xxs leading-4 text-text-faint" title={path}>{path}</span> : null}
            {reason ? <span className="truncate text-act-xxs leading-4 text-warning">{reason}</span> : null}
          </span>
          {path === undefined ? <Assignee task={task} detail={detail} /> : null}
        </PlainButton>
        {open ? (
          <div className={cn("space-row-fresh flex flex-col gap-1 pb-2 pr-2 pt-1 text-act-xs leading-relaxed text-text-main [overflow-wrap:anywhere]", DETAIL_INDENT)}>
            <div><span className="mr-1.5 text-text-faint">具体要求</span>{task.detail || "没有写具体要求"}</div>
            <div><span className="mr-1.5 text-text-faint">最近进展</span>{task.note ? task.note : "还没有进展"}</div>
            <div className="text-text-muted">{assignee === null ? "" : `派给 ${assignee} · `}{TASK_STATUS_LABEL[status]} · <SpaceTime at={task.updatedAt} /></div>
          </div>
        ) : null}
      </div>
    </div>
  );
});

/**
 * 一层里还有没挂上的行：这一行滚进视野就接着挂一页，不放「更多」按钮。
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
