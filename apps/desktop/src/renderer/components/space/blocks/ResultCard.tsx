import { memo } from "react";
import { CircleCheck, CircleX, Hourglass, OctagonX, Zap, type LucideIcon } from "lucide-react";
import { BOARD_OPEN_TASK_STATUSES, type MemberStatus, type SpaceMessageIndexEntry, type SpaceResultOutcome } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { COORD_TAB, OUTCOME_LABEL, OUTCOME_REASON, partyKey, waitedText, type TabKey } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { clockText } from "./clock-text";
import { CARD_CLASS, EventShell, LINK_CLASS } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { useMinute } from "./use-minute";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

const OUTCOME_ICON: Record<SpaceResultOutcome, { icon: LucideIcon; tile: string }> = {
  done: { icon: CircleCheck, tile: "bg-operational-soft text-operational" },
  failed: { icon: CircleX, tile: "bg-danger-soft text-on-danger" },
  "step-limit": { icon: Hourglass, tile: "bg-warning-soft text-warning" },
  "approval-wait": { icon: Hourglass, tile: "bg-warning-soft text-warning" },
  stopped: { icon: OctagonX, tile: "bg-surface-subtle text-text-muted" },
  interrupted: { icon: Zap, tile: "bg-surface-subtle text-text-muted" },
};

/** 结果通知的原因标签：卡住写原因；失败写「失败」（流水里只有正文预览，没有单独的失败原因）。 */
export function outcomeReason(outcome: SpaceResultOutcome): { text: string; danger: boolean } | null {
  if (outcome === "failed") return { text: "失败", danger: true };
  const text = OUTCOME_REASON[outcome];
  return text ? { text, danger: false } : null;
}

type Who = { readonly key: TabKey | null; readonly name: string; readonly status: MemberStatus | null; readonly openTasks: readonly string[] };

/** 发这条通知的成员：名字、当前状态（提醒卡判断处理了没有）、名下没做完的活。 */
function useWho(spaceId: string, entry: SpaceMessageIndexEntry): Who {
  const key = partyKey(entry.from);
  const fallback = entry.from.kind === "agent" ? entry.from.name ?? "已删除的 Agent" : "协调 Agent";
  return useSpaceSlice<Who>(spaceId, (model) => {
    const detail = model.detail;
    if (!key || !detail) return { key, name: fallback, status: null, openTasks: [] };
    const member = key === COORD_TAB ? null : detail.members.find((item) => item.agentId === key);
    const name = key === COORD_TAB ? "协调 Agent" : member?.name ?? fallback;
    const status = key === COORD_TAB ? detail.coordinator.status : member?.status ?? null;
    const tasks = model.board.status === "ready" ? model.board.value.tasks : [];
    const openTasks = tasks.filter((task) => task.assignee === key && BOARD_OPEN_TASK_STATUSES.includes(task.status)).map((task) => task.id);
    return { key, name, status, openTasks };
  }, jsonEqual);
}

/** 结果通知卡：图标块、「{成员} {结局}」、原因标签、时间；正文；脚注。 */
export const ResultCard = memo(function ResultCard({ entry, eventKey, spaceId }: { entry: SpaceMessageIndexEntry; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const who = useWho(spaceId, entry);
  const outcome = entry.outcome ?? "done";
  const { icon: Icon, tile } = OUTCOME_ICON[outcome];
  const reason = outcomeReason(outcome);
  return (
    <EventShell eventKey={eventKey} lit={lit} label="结果通知" className={`${CARD_CLASS} flex flex-col gap-1.5 px-3 py-2.5`}>
      <header className="flex items-center gap-2">
        <span className={`inline-grid size-[22px] shrink-0 place-items-center rounded-act-sm ${tile}`} aria-hidden="true"><Icon size={13} /></span>
        <span className="min-w-0 truncate text-act-sm font-semibold text-text-main">{who.name} {OUTCOME_LABEL[outcome]}</span>
        {reason ? (
          <span className={`shrink-0 rounded-act-pill px-1.5 text-act-xxs ${reason.danger ? "bg-danger-soft text-on-danger" : "bg-warning-soft text-warning"}`} data-outcome-reason>{reason.text}</span>
        ) : null}
        <span className="ml-auto shrink-0 text-act-xxs tabular-nums text-text-faint">{clockText(entry.at)}</span>
      </header>
      {entry.preview ? <p className="text-act-sm leading-relaxed text-text-main [overflow-wrap:anywhere]">{entry.preview}</p> : null}
      <footer className="flex flex-wrap items-center gap-x-1 text-act-xxs text-text-faint">
        <span>结果通知，系统自动发来</span>
        {who.openTasks.length > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span>名下还有没做完的：</span>
            {who.openTasks.map((id) => <TaskLink key={id} spaceId={spaceId} id={id} />)}
          </>
        ) : null}
      </footer>
    </EventShell>
  );
});

const TaskLink = memo(function TaskLink({ spaceId, id }: { spaceId: string; id: string }) {
  return <PlainButton className={`${LINK_CLASS} text-act-xxs tabular-nums`} onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id })}>{id}</PlainButton>;
});

/** 提醒卡：等你决定的结果通知。成员不再等你（批准或拒绝过了）就变灰写「已处理」。 */
export const RemindCard = memo(function RemindCard({ entry, eventKey, spaceId }: { entry: SpaceMessageIndexEntry; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const who = useWho(spaceId, entry);
  const now = useMinute();
  const handled = who.status !== "awaiting-decision";
  const goTab = () => { if (who.key) viewActions.openTab(spaceId, who.key); };
  return (
    <EventShell eventKey={eventKey} lit={lit} label="提醒" className={`${CARD_CLASS} flex flex-col gap-1.5 px-3 py-2.5 ${handled ? "opacity-60" : ""}`}>
      <header className="flex items-center gap-2">
        <span className="inline-grid size-[22px] shrink-0 place-items-center rounded-act-sm bg-warning-soft text-warning" aria-hidden="true"><Hourglass size={13} /></span>
        <span className="min-w-0 truncate text-act-sm font-semibold text-text-main">{who.name}</span>
        {handled ? (
          <span className="shrink-0 text-act-xxs text-text-faint" data-remind-handled>已处理</span>
        ) : (
          <PlainButton className="shrink-0 rounded-act-pill bg-warning-soft px-1.5 text-act-xxs text-warning" onClick={goTab} title="去它的标签">等你决定</PlainButton>
        )}
        <span className="ml-auto shrink-0 text-act-xxs tabular-nums text-text-faint">{clockText(entry.at)}</span>
      </header>
      <p className="text-act-sm leading-relaxed text-text-main">{who.name} 在等你批准一个操作，已经等了 {waitedText(Date.parse(entry.at), now)}。</p>
      <footer className="flex flex-wrap items-center gap-x-1 text-act-xxs text-text-faint">
        <span>系统提醒，自动发来</span>
        {handled ? null : (
          <>
            <span aria-hidden="true">·</span>
            <PlainButton className={`${LINK_CLASS} text-act-xxs`} onClick={goTab}>去{who.name}的标签页批准</PlainButton>
          </>
        )}
      </footer>
    </EventShell>
  );
});
