import { memo } from "react";
import { ChevronRight, ListChecks } from "lucide-react";
import type { BoardTask } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { TASK_STATUS_LABEL } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { CARD_CLASS, EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

type Latest = { readonly task: BoardTask; readonly assignee: string };

/** 派活卡：一行，点它右栏切到看板并高亮这条任务。显示的是任务现在的状态，不是派出去那一刻的。 */
export const DispatchCard = memo(function DispatchCard({ task, eventKey, spaceId }: { task: BoardTask; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const latest = useSpaceSlice<Latest>(spaceId, (model) => {
    const current = model.board.status === "ready" ? model.board.value.tasks.find((item) => item.id === task.id) ?? task : task;
    const member = model.detail?.members.find((item) => item.agentId === current.assignee);
    return { task: current, assignee: member?.name ?? "已删除的 Agent" };
  }, jsonEqual);
  const current = latest.task;
  return (
    <EventShell eventKey={eventKey} lit={lit} label="派活" className={CARD_CLASS}>
      <PlainButton
        className="flex w-full items-center gap-2 rounded-act-lg px-3 py-2 hover:bg-hover-overlay"
        title="在看板里看这条任务"
        onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: current.id })}
      >
        <ListChecks size={14} className="shrink-0 text-text-muted" aria-hidden="true" />
        <span className="shrink-0 text-act-xs font-semibold tabular-nums text-text-muted">{current.id}</span>
        <span className="min-w-0 flex-1 truncate text-act-sm text-text-main">{current.title}</span>
        <span className="shrink-0 text-act-xxs text-text-faint">派给 {latest.assignee}</span>
        <span className="shrink-0 text-act-xxs text-text-muted" data-task-status={current.status}>{TASK_STATUS_LABEL[current.status]}</span>
        <ChevronRight size={13} className="shrink-0 text-text-faint" aria-hidden="true" />
      </PlainButton>
    </EventShell>
  );
});
