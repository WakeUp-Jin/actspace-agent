import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardLiveStatus, BoardTask } from "@actspace/shared";
import { SegmentedControl } from "../../settings/SettingsPrimitives";
import { Switch } from "../../ui/Switch";
import { boardTreeOf } from "../model/board-tree";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions, viewStore } from "../model/view-store";
import { BoardIdleRow, BoardMemberHead } from "./BoardMemberRows";
import { BOARD_NOTICES, BoardNotices } from "./BoardNotices";
import { BoardOverview } from "./BoardStatusBar";
import { BoardGroupRow, BoardMoreRows, BoardSectionHead, BoardTaskRow } from "./BoardTaskRows";
import { boardMemberRows } from "./board-member-rows";
import { BOARD_CHILD_PAGE, INITIAL_BOARD_VIEW, boardFilterOf, boardRows, boardSections, revealBoardTask, showMoreBoardRows, toggleBoardGroup, type BoardRow, type BoardView } from "./board-rows";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { useStableDetail } from "./use-stable-detail";
import type { TabKey } from "../model/space-selectors";

const LIT_MS = 1800;
const NO_TASKS: readonly BoardTask[] = Object.freeze([]);
const NO_ROWS: readonly never[] = Object.freeze([]);

type BoardMode = "tasks" | "members";
const MODES: readonly { value: BoardMode; label: string }[] = [{ value: "tasks", label: "任务" }, { value: "members", label: "成员" }];

export type BoardPanelProps = { spaceId: string; tabKey: TabKey };

/**
 * 右栏「看板」（规范 10.2）：顶上是整块看板的进度，中间是任务（按任务树看，或者按成员看），最底下一行是通知。
 * 顶上和通知不跟着滚，只有中间滚。用户只看不写。
 */
export function BoardPanel({ spaceId }: BoardPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const detail = useStableDetail(model.detail);
  const highlight = useSpaceView((state) => selectSpaceUi(state, spaceId).highlight);
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(() => new Set());
  const [view, setView] = useState<BoardView>(INITIAL_BOARD_VIEW);
  const [mode, setMode] = useState<BoardMode>("tasks");
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [lit, setLit] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const handled = useRef(0);
  const board = model.board;

  const notices = useMemo(() => (board.status === "ready" ? [...board.value.notices].reverse() : []), [board]);
  const tasks = board.status === "ready" ? board.value.tasks : NO_TASKS;
  const tree = boardTreeOf(tasks);
  const memberIds = useMemo(() => detail?.members.map((member) => member.agentId) ?? NO_ROWS, [detail]);
  // 只算正在看的那一种分组。
  const sections = useMemo(() => (mode === "tasks" ? boardSections(boardRows(tree, view)) : NO_ROWS), [mode, tree, view]);
  const memberRows = useMemo(() => (mode === "members" ? boardMemberRows(tree, view, memberIds) : NO_ROWS), [mode, tree, view, memberIds]);

  // 跳过来的高亮：让那条画出来，点亮。
  useEffect(() => {
    if (!highlight || (highlight.kind !== "task" && highlight.kind !== "notice") || board.status !== "ready") return;
    if (handled.current === highlight.nonce) return;
    handled.current = highlight.nonce;
    if (highlight.kind === "task") {
      // 回到按任务看，展开各级上级，挂到它所在的那一页，被筛选挡住就关掉筛选。
      setMode("tasks");
      setView((current) => revealBoardTask(tree, current, highlight.id));
      setOpenTasks((current) => (current.has(highlight.id) ? current : new Set(current).add(highlight.id)));
    } else {
      const index = notices.findIndex((notice) => notice.id === highlight.id);
      const needed = Math.ceil((index + 1) / BOARD_CHILD_PAGE) * BOARD_CHILD_PAGE;
      setNoticesOpen(true);
      setView((current) => (needed > (current.limits.get(BOARD_NOTICES) ?? BOARD_CHILD_PAGE) ? { ...current, limits: new Map(current.limits).set(BOARD_NOTICES, needed) } : current));
    }
    setLit(`${highlight.kind}:${highlight.id}`);
  }, [highlight, board, notices, tree]);

  // 点亮后：滚进视野，淡蓝底 1.8 秒，闪完清掉高亮。小节整节对到顶上，别的行滚到看得见就行。
  useEffect(() => {
    if (!lit) return;
    const el = rootRef.current?.querySelector(`[data-board-id="${lit}"]`);
    if (el instanceof HTMLElement && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: el.hasAttribute("data-board-section") ? "start" : "nearest", behavior: "smooth" });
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
  const toggleStatus = useCallback((status: BoardLiveStatus) => setView((current) => ({ ...current, status: boardFilterOf(current, tree) === status ? null : status })), [tree]);

  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [board], retry);
  if (gate) return <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4 pt-2.5">{gate}</div>;
  if (!detail || board.status !== "ready") return null;

  const filter = boardFilterOf(view, tree);
  const isLit = (id: string): boolean => lit === `task:${id}`;
  const taskRow = (row: BoardRow) => (
    row.kind === "more" ? <BoardMoreRows key={`more:${row.parent}`} parent={row.parent} limit={row.limit} onMore={showMore} />
      : row.kind === "group" ? <BoardGroupRow key={row.task.id} task={row.task} rails={row.depth - 2} status={row.status} rollup={row.rollup} open={row.open} detail={detail} lit={isLit(row.task.id)} onToggle={toggleGroup} />
        : <BoardTaskRow key={row.task.id} task={row.task} rails={row.depth - 2} status={row.status} detail={detail} lit={isLit(row.task.id)} open={openTasks.has(row.task.id)} onToggle={toggleTask} />
  );
  const empty = mode === "tasks" ? sections.length === 0 : memberRows.length === 0;

  return (
    <div ref={rootRef} data-panel="board" className="flex min-h-0 flex-1 flex-col">
      {tasks.length > 0 ? (
        <div className="shrink-0 px-4 pt-2.5">
          <div className="flex min-h-7 items-center gap-2">
            <SegmentedControl value={mode} options={MODES} onChange={setMode} ariaLabel="按任务看还是按成员看" size="sm" />
            <label className="ml-auto inline-flex items-center gap-1.5 whitespace-nowrap text-act-xxs text-text-muted [cursor:pointer]">
              只看没做完的
              <Switch ariaLabel="只看没做完的" checked={filter === "unfinished"} onChange={(next) => setView((current) => ({ ...current, unfinishedOnly: next, status: null }))} />
            </label>
          </div>
          <BoardOverview summary={tree.summary} filter={filter} onStatus={toggleStatus} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" data-board-body={mode}>
        {tasks.length === 0 ? <PanelEmptyText>还没有任务。</PanelEmptyText> : empty ? <PanelEmptyText>没有没做完的任务。</PanelEmptyText> : mode === "tasks" ? sections.map((section) => (
          section.head ? (
            <section key={section.key} data-board-id={`task:${section.head.task.id}`} data-board-section="" data-open={section.head.open} className="mt-2 first:mt-0">
              <BoardSectionHead task={section.head.task} status={section.head.status} rollup={section.head.rollup} open={section.head.open} detail={detail} lit={isLit(section.head.task.id)} onToggle={toggleGroup} />
              {section.rows.map(taskRow)}
            </section>
          ) : <div key={section.key} className="mt-2 first:mt-0">{section.rows.map(taskRow)}</div>
        )) : memberRows.map((row) => (
          row.kind === "member" ? <BoardMemberHead key={row.key} groupKey={row.key} agentId={row.agentId} rollup={row.rollup} count={row.count} open={row.open} detail={detail} onToggle={toggleGroup} />
            : row.kind === "task" ? <BoardTaskRow key={row.task.id} task={row.task} rails={1} status={row.status} detail={detail} lit={false} open={openTasks.has(row.task.id)} path={row.path} onToggle={toggleTask} />
              : row.kind === "more" ? <BoardMoreRows key={`more:${row.parent}`} parent={row.parent} limit={row.limit} onMore={showMore} />
                : <BoardIdleRow key="idle" agentIds={row.agentIds} detail={detail} />
        ))}
      </div>
      <BoardNotices notices={notices} detail={detail} lit={lit} open={noticesOpen} limit={view.limits.get(BOARD_NOTICES) ?? BOARD_CHILD_PAGE} onToggle={setNoticesOpen} onMore={showMore} />
    </div>
  );
}
