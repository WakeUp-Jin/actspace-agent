import { createContext, useContext } from "react";
import { ToolLogShimmer, ToolShimmerMode } from "../../messages/ToolLogShimmer";
import { TOOL_LOG_LINE_TEXT_RUNNING_CLASS } from "../../messages/toolLogStyles";
import { cn } from "../../ui/cn";
import type { FlatItem } from "./space-timeline";

// 只有运行中的行和收起的摘要需要知道当前动作，切换动作不重画历史消息。
export const CurrentActivity = createContext<string | null>(null);

const Inactive = createContext<string | null>(null);

// 已完成的行不订阅活动变化。保留同一个 Provider，命令从运行切到完成时不会丢掉展开状态。
export function useStepShimmer(runningKey: string | null) {
  const current = useContext(runningKey ? CurrentActivity : Inactive);
  return current && current === runningKey ? "continuous" : "off";
}

function ActivityText({ text }: { text: string }) {
  return (
    <ToolShimmerMode.Provider value="continuous">
      <span className={cn(TOOL_LOG_LINE_TEXT_RUNNING_CLASS, "truncate align-bottom")}>
        {text}
        <ToolLogShimmer text={text} />
      </span>
    </ToolShimmerMode.Provider>
  );
}

export function ActivitySummary({ items, text }: { items: readonly FlatItem[]; text: string }) {
  const current = useContext(CurrentActivity);
  return current && items.some((item) => item.key === current) ? <ActivityText text={text} /> : text;
}

export function RunningTail() {
  return (
    <div className="flex items-center px-[var(--conversation-text-inset)] text-act-sm leading-5 text-text-faint" role="status" data-running-tail>
      <ActivityText text="思考中…" />
    </div>
  );
}
