import { memo } from "react";
import type { BoardTask } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { SUBAGENT_CARD_SHELL as SHELL } from "../../messages/SubagentMessageCard";
import { viewActions } from "../model/view-store";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { ROW_LINK_CLASS } from "./stream-row";
import { useCurrentTask } from "./use-current-task";
import { useEventHighlight } from "./use-event-highlight";
import { useParties } from "./use-parties";
import { cn } from "../../ui/cn";

/**
 * 成员标签里的「任务」卡（设计规范 5.1）：成员被派活的开头，沿用子智能体「来信」卡片的外壳。
 * 头部「协调 Agent 派来 T1 · 标题」加「任务」标签，正文是任务的具体要求全文，底下「去看板看 T1 ›」。
 * 派活自动发的那封信（`mailKey`）合在这张卡里，动态面板点那封信落到这里。
 */
export const TaskCard = memo(function TaskCard({ task, eventKey, mailKey, spaceId }: { task: BoardTask; eventKey: string; mailKey?: string | undefined; spaceId: string }) {
  const lit = useEventHighlight(spaceId, mailKey ? [eventKey, mailKey] : eventKey);
  const current = useCurrentTask(spaceId, task);
  const { parties, spaceAvatar } = useParties(spaceId, [{ kind: "coordinator" }]);
  const [coordinator] = parties;
  const detail = current.detail.trim();
  return (
    <EventShell eventKey={eventKey} lit={lit} label="任务">
      <div className={SHELL.card}>
        <div className={cn(SHELL.header, "cursor-default hover:bg-surface-subtle")}>
          {coordinator ? <PartyAvatar party={coordinator} size={18} spaceAvatar={spaceAvatar} /> : null}
          <span className={SHELL.name} title={current.title}>
            协调 Agent 派来 <b className="font-semibold tabular-nums text-text-main">{current.id}</b> · {current.title}
          </span>
          <span className={SHELL.tag}>任务</span>
        </div>
        <div className={SHELL.body}>
          <p className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", !detail && "text-text-faint")} data-task-detail>{detail || "没有写具体要求"}</p>
          <PlainButton className={cn(ROW_LINK_CLASS, "mt-1.5")} onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: current.id })}>去看板看 {current.id} ›</PlainButton>
        </div>
      </div>
    </EventShell>
  );
});
