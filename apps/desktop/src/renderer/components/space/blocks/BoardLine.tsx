import { memo } from "react";
import { Bell, ChevronRight, ListChecks } from "lucide-react";
import type { BoardTask } from "@actspace/shared";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { viewActions } from "../model/view-store";
import { EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

const NOTICE_PREFIX = "发了通知：";
const LINE_CLASS = "flex w-full items-center gap-1.5 rounded-act-md px-2 py-1 text-act-xs text-text-muted hover:bg-hover-overlay";

/** 看板通知的 id：事件 key 是 `notice:N1`。 */
export const noticeIdOf = (eventKey: string): string => eventKey.replace(/^notice:/, "");

type NoticeView = { readonly author: string; readonly text: string; readonly withdrawn: boolean };

function NoticeLine({ eventKey, text, spaceId }: { eventKey: string; text: string; spaceId: string }) {
  const id = noticeIdOf(eventKey);
  const notice = useSpaceSlice<NoticeView>(spaceId, (model) => {
    const found = model.board.status === "ready" ? model.board.value.notices.find((item) => item.id === id) : undefined;
    const fallback = text.startsWith(NOTICE_PREFIX) ? text.slice(NOTICE_PREFIX.length) : text;
    if (!found) return { author: "协调 Agent", text: fallback, withdrawn: false };
    const author = found.author.kind === "coordinator" ? "协调 Agent"
      : model.detail?.members.find((member) => member.agentId === (found.author as { agentId: string }).agentId)?.name ?? "已删除的 Agent";
    return { author, text: found.text, withdrawn: found.withdrawnAt !== undefined };
  }, jsonEqual);
  return (
    <PlainButton className={LINE_CLASS} title="在看板里看这条通知" onClick={() => viewActions.showOnBoard(spaceId, { kind: "notice", id })}>
      <Bell size={12} className="shrink-0" aria-hidden="true" />
      <span className={cn("min-w-0 flex-1 truncate", notice.withdrawn && "line-through")}>看板通知 · {notice.author}：{notice.text}</span>
      <ChevronRight size={12} className="shrink-0 text-text-faint" aria-hidden="true" />
    </PlainButton>
  );
}

/**
 * `board` 事件。有任务：一行任务进展，点它到看板定位这条任务；没有任务：看板通知条（铃铛、「看板通知 · 作者：文字」），点它到看板定位这条通知。
 */
export const BoardLine = memo(function BoardLine({ eventKey, text, task, spaceId }: { eventKey: string; text: string; task: BoardTask | null; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  return (
    <EventShell eventKey={eventKey} lit={lit} label={task ? "任务进展" : "看板通知"}>
      {task ? (
        <PlainButton className={LINE_CLASS} title="在看板里看这条任务" onClick={() => viewActions.showOnBoard(spaceId, { kind: "task", id: task.id })}>
          <ListChecks size={12} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{text}</span>
          <ChevronRight size={12} className="shrink-0 text-text-faint" aria-hidden="true" />
        </PlainButton>
      ) : (
        <NoticeLine eventKey={eventKey} text={text} spaceId={spaceId} />
      )}
    </EventShell>
  );
});
