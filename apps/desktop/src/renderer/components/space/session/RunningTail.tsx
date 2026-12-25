import { memo, useEffect, useState } from "react";
import { formatDurationZh } from "@actspace/shared";
import { ToolLogShimmer } from "../../messages/ToolLogShimmer";
import { getToolLogRunningTextAttrs, TOOL_LOG_LINE_TEXT_RUNNING_CLASS } from "../../messages/toolLogStyles";

const TEXT = "正在运行";

/** 当前标签的 Agent 自己在运行时的最后一行：「正在运行」和这次运行的用时（front-space-消息流收敛.md 6.3）。 */
export const RunningTail = memo(function RunningTail({ startedAt }: { startedAt: string | undefined }) {
  const [mounted] = useState(() => Date.now());
  const [now, setNow] = useState(mounted);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const parsed = startedAt ? Date.parse(startedAt) : Number.NaN;
  const seconds = Math.max(0, Math.floor((now - (Number.isFinite(parsed) ? parsed : mounted)) / 1000));
  return (
    <div className="flex items-center gap-2 px-[var(--conversation-text-inset)] text-act-sm leading-5 text-text-faint" role="status" data-running-tail>
      <span className={TOOL_LOG_LINE_TEXT_RUNNING_CLASS} {...getToolLogRunningTextAttrs(TEXT)}>
        {TEXT}
        <ToolLogShimmer text={TEXT} />
      </span>
      <span className="tabular-nums" aria-hidden="true">{formatDurationZh(seconds)}</span>
    </div>
  );
});
