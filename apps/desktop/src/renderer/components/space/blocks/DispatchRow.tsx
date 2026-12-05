import { memo, useCallback, useState } from "react";
import { ListChecks } from "lucide-react";
import type { BoardTask } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { COORD_TAB, TASK_STATUS_LABEL } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { ConversationBubble } from "./ConversationBubble";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { ROW_HEAD_CLASS, ROW_LINK_CLASS, ROW_SHELL_CLASS, RowBody, RowChevron, RowFoot, RowText } from "./stream-row";
import { useCurrentTask } from "./use-current-task";
import { useEventHighlight } from "./use-event-highlight";
import { useParties } from "./use-parties";

/**
 * 派活行（设计规范 4.1）：看板图标、任务号、标题、「→ 头像 成员 · 现在的状态」。点行在下面平铺任务的具体要求，
 * 底下「去看板」「看往来」。同一次派活自动发的那封信（`mailKey`）合在这一行里，动态面板点那封信也落到这里并展开。
 */
export const DispatchRow = memo(function DispatchRow({ task, eventKey, mailKey, spaceId }: { task: BoardTask; eventKey: string; mailKey?: string | undefined; spaceId: string }) {
  const [open, setOpen] = useState(false);
  const [bubble, setBubble] = useState(false);
  const expand = useCallback(() => setOpen(true), []);
  const lit = useEventHighlight(spaceId, mailKey ? [eventKey, mailKey] : eventKey, expand);
  // 显示任务现在的状态，不是派出去那一刻的。
  const current = useCurrentTask(spaceId, task);
  const { parties, spaceAvatar } = useParties(spaceId, [{ kind: "agent", agentId: current.assignee }]);
  const assignee = parties[0];
  const name = assignee && "name" in assignee ? assignee.name : "已删除的 Agent";
  const detail = current.detail.trim();
  return (
    <EventShell eventKey={eventKey} lit={lit} label="派活" className={ROW_SHELL_CLASS}>
      <PlainButton className={ROW_HEAD_CLASS} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="grid size-[18px] shrink-0 place-items-center text-text-faint"><ListChecks size={14} aria-hidden="true" /></span>
        <span className="shrink-0 text-act-xs font-semibold tabular-nums text-text-muted">{current.id}</span>
        <span className="min-w-0 flex-1 truncate text-act-sm text-text-main">{current.title}</span>
        <span className="inline-flex shrink-0 items-center gap-1 text-act-xxs text-text-faint">
          <span aria-hidden="true">→</span>
          {assignee ? <PartyAvatar party={assignee} size={16} spaceAvatar={spaceAvatar} /> : null}
          <span>{name}</span>
          <span aria-hidden="true">·</span>
          <span data-task-status={current.status}>{TASK_STATUS_LABEL[current.status]}</span>
        </span>
        <RowChevron open={open} />
      </PlainButton>
      {open ? (
        <RowBody>
          <span className="text-act-xxs text-text-faint">具体要求</span>
          <RowText muted={!detail}>{detail || "没有写具体要求"}</RowText>
          <RowFoot>
            <PlainButton className={ROW_LINK_CLASS} onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: current.id })}>去看板</PlainButton>
            <ConversationBubble spaceId={spaceId} a={COORD_TAB} b={current.assignee} open={bubble} onOpenChange={setBubble}>
              <PlainButton className={ROW_LINK_CLASS} onClick={() => setBubble(true)}>看往来</PlainButton>
            </ConversationBubble>
          </RowFoot>
        </RowBody>
      ) : null}
    </EventShell>
  );
});
