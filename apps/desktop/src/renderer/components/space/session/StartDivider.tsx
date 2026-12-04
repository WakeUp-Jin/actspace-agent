import { memo } from "react";
import type { SpaceEvent } from "../model/space-selectors";
import { dividerText } from "./space-timeline";

/** 成员对话里每次被派活的开头：「开始 · T1 标题 · 时间」。 */
export const StartDivider = memo(function StartDivider({ event }: { event: SpaceEvent }) {
  if (event.type !== "dispatch") return null;
  return (
    <p
      data-event-key={event.key}
      className="m-0 flex items-center gap-2.5 text-act-xs leading-4 text-text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line"
    >
      <span className="max-w-[70%] truncate">开始 · {event.task.id}：{event.task.title} · {dividerText(event.at)}</span>
    </p>
  );
});
