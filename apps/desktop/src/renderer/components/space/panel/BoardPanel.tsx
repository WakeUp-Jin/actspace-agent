import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, MessageSquare } from "lucide-react";
import type { BoardActor, BoardNotice, BoardTask, SpaceDetail } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { agoText } from "../roster/roster-format";
import { TASK_STATUS_LABEL, resolveParty } from "../model/space-selectors";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { selectSpaceUi, useSpaceView, viewActions, viewStore } from "../model/view-store";
import { PartyAvatar } from "./PartyAvatar";
import { PanelEmptyText, gatePanel } from "./panel-gate";
import { TaskStatusIcon } from "./TaskStatusIcon";
import { useStableDetail } from "./use-stable-detail";
import { partyName } from "./feed-model";
import type { TabKey } from "../model/space-selectors";

const LIT_MS = 1800;
const NOTICES_COLLAPSED = 3;
const LIT_CLASS = "bg-info-soft";

const actorParty = (actor: BoardActor) => (actor.kind === "coordinator" ? ({ kind: "coordinator" } as const) : ({ kind: "agent", agentId: actor.agentId } as const));

type RowCommon = { detail: SpaceDetail; lit: boolean };

const TaskRow = /* @__PURE__ */ memo(function TaskRow({ task, detail, lit, open, onToggle }: RowCommon & { task: BoardTask; open: boolean; onToggle: (id: string) => void }) {
  const assignee = resolveParty(detail, { kind: "agent", agentId: task.assignee });
  const name = partyName(assignee);
  const cancelled = task.status === "cancelled";
  return (
    <div data-board-id={`task:${task.id}`} data-open={open}>
      <PlainButton
        aria-expanded={open}
        className={`grid min-h-9 w-full grid-cols-[18px_26px_minmax(0,1fr)_20px_12px] items-center gap-2 rounded-act-md px-2 transition-colors duration-(--motion-slow) hover:bg-hover-overlay [cursor:pointer] ${lit ? LIT_CLASS : ""}`}
        onClick={() => onToggle(task.id)}
      >
        <TaskStatusIcon status={task.status} />
        <span className="font-mono text-act-xxs text-text-faint">{task.id}</span>
        <span className={`min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-act-sm font-medium ${cancelled ? "text-text-faint line-through" : "text-text-main"}`}>{task.title}</span>
        <span title={`派给 ${name}`}><PartyAvatar party={assignee} spaceAvatar={detail.space.avatar} size={18} /></span>
        <ChevronDown size={12} aria-hidden="true" className={`text-text-faint transition-transform duration-(--motion-base) ${open ? "rotate-180" : ""}`} />
      </PlainButton>
      {/* 展开内容平铺在标题下，左缘对齐标题文字：px-2(8) + 状态图标 18 + gap 8 + 编号 26 + gap 8 = 68px = ml-17 */}
      {open ? (
        <div className="space-row-fresh mb-2 ml-17 mr-2 mt-0.5 flex flex-col gap-1 text-act-xs leading-relaxed text-text-main">
          <div><span className="mr-1.5 text-text-faint">具体要求</span>{task.detail || "没有写具体要求"}</div>
          <div><span className="mr-1.5 text-text-faint">最近进展</span>{task.note ? task.note : "还没有进展"}</div>
          <div className="text-text-muted">派给 {name} · {TASK_STATUS_LABEL[task.status]} · {agoText(task.updatedAt)}</div>
        </div>
      ) : null}
    </div>
  );
});

const NoticeRow = /* @__PURE__ */ memo(function NoticeRow({ notice, detail, lit }: RowCommon & { notice: BoardNotice }) {
  const author = resolveParty(detail, actorParty(notice.author));
  const withdrawn = notice.withdrawnAt !== undefined;
  return (
    <div
      data-board-id={`notice:${notice.id}`}
      className={`grid grid-cols-[22px_minmax(0,1fr)] gap-2.5 rounded-act-md px-2 py-2 transition-colors duration-(--motion-slow) ${lit ? LIT_CLASS : ""}`}
    >
      <PartyAvatar party={author} spaceAvatar={detail.space.avatar} size={22} />
      <div>
        <div className={`text-act-sm leading-normal [overflow-wrap:anywhere] ${withdrawn ? "text-text-faint line-through" : "text-text-main"}`}>{notice.text}</div>
        <div className="mt-px text-act-xxs text-text-faint">{partyName(author)} · {agoText(notice.createdAt)}{withdrawn ? " · 已撤回" : ""}</div>
      </div>
    </div>
  );
});

function SectionHead({ title, count, extra }: { title: string; count: number; extra?: { text: string; warn: boolean } | null }) {
  return (
    <div className="flex items-center gap-2 px-1.5 pb-1.5 pt-0.5 text-act-xs font-semibold text-text-muted">
      <span>{title}</span>
      <span className="font-normal tabular-nums text-text-faint">{count}</span>
      {extra ? <span className={`ml-auto text-act-xxs font-normal ${extra.warn ? "text-warning" : "text-text-faint"}`}>{extra.text}</span> : null}
    </div>
  );
}

export type BoardPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「看板」（规范 10.2）：上半任务，下半通知。用户只看不写。 */
export function BoardPanel({ spaceId }: BoardPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const detail = useStableDetail(model.detail);
  const highlight = useSpaceView((state) => selectSpaceUi(state, spaceId).highlight);
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(() => new Set());
  const [allNotices, setAllNotices] = useState(false);
  const [lit, setLit] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const handled = useRef(0);
  const board = model.board;

  const notices = useMemo(() => (board.status === "ready" ? [...board.value.notices].reverse() : []), [board]);

  // 跳过来的高亮：展开那条，点亮。
  useEffect(() => {
    if (!highlight || (highlight.kind !== "task" && highlight.kind !== "notice") || board.status !== "ready") return;
    if (handled.current === highlight.nonce) return;
    handled.current = highlight.nonce;
    if (highlight.kind === "task") {
      setOpenTasks((current) => (current.has(highlight.id) ? current : new Set(current).add(highlight.id)));
    } else if (notices.findIndex((notice) => notice.id === highlight.id) >= NOTICES_COLLAPSED) {
      setAllNotices(true);
    }
    setLit(`${highlight.kind}:${highlight.id}`);
  }, [highlight, board, notices]);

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

  const retry = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [board], retry);
  if (gate) return <div>{gate}</div>;
  if (!detail || board.status !== "ready") return null;

  const { tasks } = board.value;
  const stuck = tasks.filter((task) => task.status === "blocked").length;
  const shownNotices = allNotices ? notices : notices.slice(0, NOTICES_COLLAPSED);
  const archived = detail.space.state === "archived";

  return (
    <div ref={rootRef} data-panel="board">
      <SectionHead title="任务" count={tasks.length} extra={stuck > 0 ? { text: `${stuck} 件卡住`, warn: true } : null} />
      {tasks.length === 0 ? <PanelEmptyText>还没有任务。</PanelEmptyText> : tasks.map((task) => (
        <TaskRow key={task.id} task={task} detail={detail} lit={lit === `task:${task.id}`} open={openTasks.has(task.id)} onToggle={toggleTask} />
      ))}
      <div className="mx-1 my-3.5 h-px bg-line" />
      <SectionHead title="通知" count={notices.length} extra={notices.length > NOTICES_COLLAPSED ? { text: allNotices ? "全部" : "最近 3 条", warn: false } : null} />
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
      {archived ? null : (
        <div className="mx-1 mt-3.5 flex items-center gap-2.5 rounded-act-md border border-dashed border-line px-3 py-2 text-act-xs text-text-muted">
          <MessageSquare size={12} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1">想加活，对协调 Agent 说</span>
          <Button variant="secondary" size="xs" onClick={() => viewActions.focusCoordinator(spaceId)}>去说</Button>
        </div>
      )}
    </div>
  );
}
