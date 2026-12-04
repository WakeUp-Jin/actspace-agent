import { memo } from "react";
import { Folder, Monitor } from "lucide-react";
import type { ContextUsageSnapshot } from "@actspace/shared";
import type { ReactNode } from "react";
import { contextUsageDisplay, contextUsageTooltip } from "../../composer/ComposerStatusRow";
import { PlainButton } from "../../ui/PlainButton";

const RING_MASK = "radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px))";
const ITEM_CLASS = "inline-flex min-w-0 items-center gap-1.5";

/**
 * Space 输入框的状态行（规范第 9 节）：文件夹加工作目录（空时「默认工作区」）；成员多一个「本机」；权限；上下文环加百分比。
 * 模型不在这里：只有输入框右侧那一个模型入口。
 */
export const SpaceStatusRow = memo(function SpaceStatusRow({ workDir, local, permissionControl, snapshot, onOpenContext }: {
  workDir: string | undefined;
  local: boolean;
  permissionControl: ReactNode;
  snapshot: ContextUsageSnapshot | null;
  onOpenContext: () => void;
}) {
  const display = contextUsageDisplay(snapshot);
  const dir = workDir || "默认工作区";
  return (
    <div className="flex min-h-5 items-center justify-between gap-3 px-3 text-act-xs leading-4 text-text-faint" aria-label="输入区状态">
      <div className="flex min-w-0 items-center gap-3">
        <span className={ITEM_CLASS} title={dir}>
          <Folder className="shrink-0 text-text-subtle" size={14} aria-hidden="true" />
          <span className="truncate">{dir}</span>
        </span>
        {local ? (
          <span className={`${ITEM_CLASS} shrink-0`}>
            <Monitor className="shrink-0 text-text-subtle" size={14} aria-hidden="true" />
            本机
          </span>
        ) : null}
        {permissionControl}
      </div>
      <PlainButton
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
      </PlainButton>
    </div>
  );
});
