import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { BoardActor, BoardNotice, BoardTask, SpaceDetail } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { Switch } from "../../ui/Switch";
import { SpaceTime } from "../SpaceTime";
import { boardTreeOf } from "../model/board-tree";
import { resolveParty } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions, viewStore } from "../model/view-store";
import { PartyAvatar } from "./PartyAvatar";
import { BOARD_LIT_CLASS as LIT_CLASS, BoardGroupRow, BoardMoreRows, BoardTaskRow } from "./BoardTaskRows";
import { INITIAL_BOARD_VIEW, boardFilterOf, boardRows, revealBoardTask, showMoreBoardRows, toggleBoardGroup, type BoardView } from "./board-rows";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { useStableDetail } from "./use-stable-detail";
import { partyName } from "./feed-model";
import type { TabKey } from "../model/space-selectors";
import { cn } from "../../ui/cn";

const LIT_MS = 1800;
const NOTICES_COLLAPSED = 3;
const NO_TASKS: readonly BoardTask[] = Object.freeze([]);

const actorParty = (actor: BoardActor) => (actor.kind === "coordinator" ? ({ kind: "coordinator" } as const) : ({ kind: "agent", agentId: actor.agentId } as const));

type RowCommon = { detail: SpaceDetail; lit: boolean };

const NoticeRow = /* @__PURE__ */ memo(function NoticeRow({ notice, detail, lit }: RowCommon & { notice: BoardNotice }) {
  const author = resolveParty(detail, actorParty(notice.author));
  const withdrawn = notice.withdrawnAt !== undefined;
  return (
    <div
      data-board-id={`notice:${notice.id}`}
      className={cn("grid grid-cols-[22px_minmax(0,1fr)] gap-2.5 rounded-act-md px-2 py-2 transition-colors duration-(--motion-slow)", lit && LIT_CLASS)}
    >
      <PartyAvatar party={author} spaceAvatar={detail.space.avatar} size={22} />
      <div>
        <div className={cn("text-act-sm leading-normal [overflow-wrap:anywhere]", withdrawn ? "text-text-faint line-through" : "text-text-main")}>{notice.text}</div>
        <div className="mt-px text-act-xxs text-text-faint">{partyName(author)} · <SpaceTime at={notice.createdAt} />{withdrawn ? " · 已撤回" : ""}</div>
      </div>
    </div>
  );
});

const HEAD_CLASS = "flex items-center gap-2 px-1.5 pb-1.5 pt-0.5 text-act-xs font-semibold text-text-muted";

function SectionHead({ title, count, extra }: { title: string; count: number; extra?: string | null }) {
  return (
    <div className={HEAD_CLASS}>
      <span>{title}</span>
      <span className="font-normal tabular-nums text-text-faint">{count}</span>
      {extra ? <span className="ml-auto text-act-xxs font-normal text-text-faint">{extra}</span> : null}
    </div>
  );
}

export type BoardPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「看板」（规范 10.2）：上半任务（一棵树），下半通知。用户只看不写。 */
export function BoardPanel({ spaceId }: BoardPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const detail = useStableDetail(model.detail);
  const highlight = useSpaceView((state) => selectSpaceUi(state, spaceId).highlight);
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(() => new Set());
  const [view, setView] = useState<BoardView>(INITIAL_BOARD_VIEW);
  const [allNotices, setAllNotices] = useState(false);
  const [lit, setLit] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const handled = useRef(0);
  const board = model.board;

  const notices = useMemo(() => (board.status === "ready" ? [...board.value.notices].reverse() : []), [board]);
  const tasks = board.status === "ready" ? board.value.tasks : NO_TASKS;
  const tree = boardTreeOf(tasks);
  const rows = useMemo(() => boardRows(tree, view), [tree, view]);

  // 跳过来的高亮：展开那条，点亮。
  useEffect(() => {
    if (!highlight || (highlight.kind !== "task" && highlight.kind !== "notice") || board.status !== "ready") return;
    if (handled.current === highlight.nonce) return;
    handled.current = highlight.nonce;
    if (highlight.kind === "task") {
      // 先让它画出来：展开各级上级，挂到它所在的那一页，被筛选挡住就关掉筛选。
      setView((current) => revealBoardTask(tree, current, highlight.id));
      setOpenTasks((current) => (current.has(highlight.id) ? current : new Set(current).add(highlight.id)));
    } else if (notices.findIndex((notice) => notice.id === highlight.id) >= NOTICES_COLLAPSED) {
      setAllNotices(true);
    }
    setLit(`${highlight.kind}:${highlight.id}`);
  }, [highlight, board, notices, tree]);

  // 点亮后：滚进视野，淡蓝底 1.8 秒，闪完清掉高亮。
  useEffect(() => {
    if (!lit) return;
    const el = rootRef.current?.querySelector(`[data-board-id="${lit}"]`);
    if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = setTimeout(() => {
      setLit(null);
      if (selectSpaceUi(viewStore.getState(), spaceId).highlight?.nonce === handled.current) viewActions.clearHighlight(spaceId);
    }, LIT_MS);
    return () => clearTimeout(timer);
  }, [lit, spaceId]);

  // 离开看板时高亮没闪完：清掉，免得下次打开又闪一遍。
  useEffect(() => () => {
    const current = selectSpaceUi(viewStore.getState(), spaceId).highlight;
    if (current && (current.kind === "task" || current.kind === "notice") && current.nonce === handled.current) viewActions.clearHighlight(spaceId);
  }, [spaceId]);

  const toggleTask = useCallback((id: string) => {
    setOpenTasks((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const toggleGroup = useCallback((id: string, open: boolean) => setView((current) => toggleBoardGroup(current, id, open)), []);
  const showMore = useCallback((parent: string) => setView((current) => showMoreBoardRows(current, parent)), []);

  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [board], retry);
  if (gate) return <div>{gate}</div>;
  if (!detail || board.status !== "ready") return null;

  const { done, total, blocked } = tree.summary;
  const filter = boardFilterOf(view, tree);
  const nested = tasks.some((task) => task.parent !== undefined);
  const shownNotices = allNotices ? notices : notices.slice(0, NOTICES_COLLAPSED);

  return (
    <div ref={rootRef} data-panel="board">
      <div className={cn(HEAD_CLASS, "min-h-6")}>
        <span>任务</span>
        <span className="font-normal tabular-nums text-text-faint">{tasks.length === 0 ? 0 : `${done}/${total}`}</span>
        {blocked > 0 ? (
          <PlainButton
            aria-pressed={filter === "blocked"}
            title={filter === "blocked" ? "看全部任务" : "只看卡住的"}
            className={cn("rounded-act-sm px-1 text-act-xxs font-normal text-warning hover:bg-hover-overlay [cursor:pointer]", filter === "blocked" && "bg-warning-soft")}
            onClick={() => setView((current) => ({ ...current, blockedOnly: !(current.blockedOnly && filter === "blocked") }))}
          >
            {blocked} 件卡住
          </PlainButton>
        ) : null}
        {tasks.length > 0 ? (
          <label className="ml-auto inline-flex items-center gap-1.5 whitespace-nowrap text-act-xxs font-normal text-text-muted [cursor:pointer]">
            只看没做完的
            <Switch ariaLabel="只看没做完的" checked={view.unfinishedOnly} onChange={(next) => setView((current) => ({ ...current, unfinishedOnly: next, blockedOnly: false }))} />
          </label>
        ) : null}
      </div>
      {tasks.length === 0 ? <PanelEmptyText>还没有任务。</PanelEmptyText> : rows.length === 0 ? <PanelEmptyText>没有没做完的任务。</PanelEmptyText> : rows.map((row) => (
        row.kind === "more" ? <BoardMoreRows key={`more:${row.parent}`} parent={row.parent} limit={row.limit} onMore={showMore} />
          : row.kind === "group" ? <BoardGroupRow key={row.task.id} task={row.task} depth={row.depth} status={row.status} rollup={row.rollup} open={row.open} detail={detail} lit={lit === `task:${row.task.id}`} onToggle={toggleGroup} />
            : <BoardTaskRow key={row.task.id} task={row.task} depth={row.depth} status={row.status} detail={detail} lit={lit === `task:${row.task.id}`} open={openTasks.has(row.task.id)} nested={nested} onToggle={toggleTask} />
      ))}
      <div className="mx-1 my-3.5 h-px bg-line" />
      <SectionHead title="通知" count={notices.length} extra={notices.length > NOTICES_COLLAPSED ? (allNotices ? "全部" : "最近 3 条") : null} />
      {notices.length === 0 ? <PanelEmptyText>还没有通知。</PanelEmptyText> : shownNotices.map((notice) => (
        <NoticeRow key={notice.id} notice={notice} detail={detail} lit={lit === `notice:${notice.id}`} />
      ))}
      {notices.length > NOTICES_COLLAPSED ? (
        <PlainButton
          aria-expanded={allNotices}
          className="mx-1 mt-0.5 flex h-7 items-center gap-1.5 rounded-act-sm px-2 text-act-xs text-text-muted hover:bg-hover-overlay hover:text-text-main [cursor:pointer]"
          onClick={() => setAllNotices((current) => !current)}
        >
          <ChevronDown size={12} aria-hidden="true" className={allNotices ? "rotate-180" : ""} />
          {allNotices ? "收起" : `更多 ${notices.length - NOTICES_COLLAPSED} 条`}
        </PlainButton>
      ) : null}
    </div>
  );
}
