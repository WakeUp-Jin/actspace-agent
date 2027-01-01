import { memo } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { TASK_STATUS_LABEL, resolveParty } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { useOpen } from "../session/open-state";
import type { DispatchItem } from "../session/space-timeline";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { useCurrentTask } from "./use-current-task";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

/** 列表里的一件：任务号、标题、「→」、头像、名字、现在的状态。点它在看板里定位。 */
const DispatchTask = memo(function DispatchTask({ item, spaceId }: { item: DispatchItem; spaceId: string }) {
  const lit = useEventHighlight(spaceId, item.mailKey ? [item.key, item.mailKey] : item.key);
  const task = useCurrentTask(spaceId, item.event.task);
  const assignee = useSpaceSlice(spaceId, (model) => (model.detail ? resolveParty(model.detail, { kind: "agent", agentId: task.assignee ?? item.event.task.assignee }) : null), jsonEqual);
  const name = assignee && "name" in assignee ? assignee.name : "已删除的 Agent";
  return (
    <EventShell eventKey={item.key} lit={lit} label="派活" className="col-span-full grid grid-cols-subgrid">
      <PlainButton
        className="col-span-full grid min-w-0 grid-cols-subgrid items-center rounded-act-sm px-[var(--conversation-text-inset)] py-0.5 text-left text-act-sm leading-5 hover:bg-hover-overlay"
        title="在看板里看这条任务"
        onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: task.id })}
      >
        <span className="text-act-xs tabular-nums text-text-muted">{task.id}</span>
        <span className="min-w-0 truncate text-text-main">{task.title}</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="text-text-faint" aria-hidden="true">→</span>
          {assignee ? <PartyAvatar party={assignee} size={16} /> : null}
          <span className="font-semibold text-text-main">{name}</span>
        </span>
        <span className="whitespace-nowrap text-act-xs text-text-faint" data-task-status={task.status}>{TASK_STATUS_LABEL[task.status]}</span>
      </PlainButton>
    </EventShell>
  );
});

/** 连续派的几件合成一组（front-space-消息流收敛.md 6.2）：「均衡」先只写「派活给 …」，「详细」直接列出。 */
export const DispatchGroup = memo(function DispatchGroup({ groupKey, items, spaceId, detailed }: {
  groupKey: string;
  items: readonly DispatchItem[];
  spaceId: string;
  detailed: boolean;
}) {
  const [open, toggle] = useOpen(groupKey);
  const names = useSpaceSlice<string[]>(spaceId, (model) => {
    const detail = model.detail;
    if (!detail) return [];
    const ids = [...new Set(items.map((item) => item.event.task.assignee))];
    return ids.map((agentId) => { const party = resolveParty(detail, { kind: "agent", agentId }); return "name" in party ? party.name : agentId; });
  }, jsonEqual);
  // 同一组各行的任务号、标题、接手人、状态按列对齐。
  const list = <div className="grid grid-cols-[auto_minmax(0,auto)_auto_auto_1fr] gap-x-3" data-dispatch-list>{items.map((item) => <DispatchTask key={item.key} item={item} spaceId={spaceId} />)}</div>;
  if (detailed) return list;
  return (
    <div>
      <PlainButton className="group/dispatch flex w-full min-w-0 items-center gap-1.5 rounded-act-sm px-[var(--conversation-text-inset)] text-left text-act-sm leading-5" aria-expanded={open} onClick={toggle}>
        <span className="shrink-0 text-text-muted">派活给</span>
        <span className="min-w-0 truncate font-semibold text-text-main">{names.join("、")}</span>
        <ChevronRight size={13} className={cn("shrink-0 text-text-faint opacity-0 transition-transform group-hover/dispatch:opacity-100 group-focus-visible/dispatch:opacity-100 motion-reduce:transition-none", open && "rotate-90 opacity-100")} aria-hidden="true" data-quiet-chevron />
      </PlainButton>
      {open ? list : null}
    </div>
  );
});
