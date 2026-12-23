import { memo } from "react";
import { Monitor, Server } from "lucide-react";
import type { ContextUsageSnapshot } from "@actspace/shared";
import type { ReactNode } from "react";
import { contextUsageDisplay, contextUsageTooltip } from "../../composer/ComposerStatusRow";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";

const RING_MASK = "radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px))";
const ITEM_CLASS = "inline-flex min-w-0 items-center gap-1.5";

/**
 * Space 输入框的状态行（规范第 9 节）：成员有「本机」（服务器成员写它所在的服务）；权限；上下文环加百分比。
 * 工作目录不在这里（成员头部和左栏悬停提示里看）；模型也不在这里：只有输入框右侧那一个模型入口。
 */
export const SpaceStatusRow = memo(function SpaceStatusRow({ local, place, permissionControl, snapshot, onOpenContext }: {
  local: boolean;
  /** 服务器成员所在的服务（名字）；不传写「本机」。 */
  place?: ReactNode;
  permissionControl: ReactNode;
  snapshot: ContextUsageSnapshot | null;
  /** 外部引擎成员没有上下文窗口，不传就不放圆环。 */
  onOpenContext?: () => void;
}) {
  const display = contextUsageDisplay(snapshot);
  return (
    <div className="flex min-h-5 items-center justify-between gap-3 px-3 text-act-xs leading-4 text-text-faint" aria-label="输入区状态">
      <div className="flex min-w-0 items-center gap-3">
        {local ? (
          <span className={cn(ITEM_CLASS, "shrink-0")}>
            {place === undefined ? <Monitor className="shrink-0 text-text-subtle" size={14} aria-hidden="true" /> : <Server className="shrink-0 text-text-subtle" size={14} aria-hidden="true" />}
            {place === undefined ? "本机" : <span className="min-w-0 truncate">{place}</span>}
          </span>
        ) : null}
        {permissionControl}
      </div>
      {onOpenContext ? <PlainButton
        type="button"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-act-sm text-text-muted hover:text-text-main focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
        title={contextUsageTooltip(snapshot)}
        aria-label={`上下文已用 ${display.percentLabel}，打开上下文面板`}
        onClick={onOpenContext}
      >
        <span
          className="h-[15px] w-[15px] shrink-0 rounded-full"
          aria-hidden="true"
          style={{
            background: `conic-gradient(${display.ringColor} ${display.ringPercent}%, var(--act-color-border) ${display.ringPercent}%)`,
            WebkitMask: RING_MASK,
            mask: RING_MASK,
          }}
        />
        <span>{display.percentLabel}</span>
      </PlainButton> : null}
    </div>
  );
});
