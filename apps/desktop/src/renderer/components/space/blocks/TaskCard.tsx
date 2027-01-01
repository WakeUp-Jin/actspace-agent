import { memo } from "react";
import type { BoardTask } from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { SUBAGENT_CARD_SHELL as SHELL } from "../../messages/SubagentMessageCard";
import { boardTreeOf, taskPathText } from "../model/board-tree";
import { TASK_STATUS_LABEL } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { EventShell } from "./event-shell";
import { PartyAvatar } from "./party";
import { useCurrentTask } from "./use-current-task";
import { useEventHighlight } from "./use-event-highlight";
import { useParties } from "./use-parties";
import { useSpaceSlice } from "./use-space-slice";
import { cn } from "../../ui/cn";

/**
 * 成员标签里的「任务」卡（front-space-消息流收敛.md 7.1）：成员被派活的开头，沿用子智能体「来信」卡片的外壳。
 * 头部「协调 Agent 派来 {标题}」加任务现在的状态，点头部在看板里定位；正文是任务的具体要求全文。
 * 任务在别的任务下面时，正文上面多一行各级上级（「T1 登录改造 › T4 后端」）。
 * 派活自动发的那封信（`mailKey`）合在这张卡里，动态面板点那封信落到这里。
 */
export const TaskCard = memo(function TaskCard({ task, eventKey, mailKey, spaceId }: { task: BoardTask; eventKey: string; mailKey?: string | undefined; spaceId: string }) {
  const lit = useEventHighlight(spaceId, mailKey ? [eventKey, mailKey] : eventKey);
  const current = useCurrentTask(spaceId, task);
  const { parties, spaceAvatar } = useParties(spaceId, [{ kind: "coordinator" }]);
  const [coordinator] = parties;
  const detail = current.detail.trim();
  const path = useSpaceSlice(spaceId, (model) => (model.board.status === "ready" ? taskPathText(boardTreeOf(model.board.value.tasks), task.id) : ""));
  return (
    <EventShell eventKey={eventKey} lit={lit} label="任务">
      <div className={SHELL.card}>
        <PlainButton className={cn(SHELL.header, "w-full text-left")} title="在看板里看这条任务" onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: current.id })}>
          {coordinator ? <PartyAvatar party={coordinator} size={18} spaceAvatar={spaceAvatar} /> : null}
          <span className={cn(SHELL.name, "min-w-0 flex-1 truncate")}>
            协调 Agent 派来 <b className="font-semibold text-text-main">{current.title}</b>
          </span>
          <span className={SHELL.tag} data-task-status={current.status}>{TASK_STATUS_LABEL[current.status]}</span>
        </PlainButton>
        <div className={SHELL.body}>
          {path ? <p className="mb-1 truncate text-act-xxs text-text-faint" title={path} data-task-path>{path}</p> : null}
          <p className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", !detail && "text-text-faint")} data-task-detail>{detail || "没有写具体要求"}</p>
        </div>
      </div>
    </EventShell>
  );
});
