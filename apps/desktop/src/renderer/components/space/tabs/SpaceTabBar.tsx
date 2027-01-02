import { memo, useCallback } from "react";
import type { MemberStatus } from "@actspace/shared";
import { X } from "lucide-react";
import { IconButton } from "../../ui/IconButton";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { useSpaceModel } from "../model/space-store-registry";
import { COORD_TAB, STATUS_LABEL, tabDot, type TabDot, type TabKey } from "../model/space-selectors";
import { selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { SpaceTabMenu } from "./SpaceTabMenu";
import { useTabOverflow } from "./use-tab-overflow";
import { cn } from "../../ui/cn";

// 选中样式向右栏标签靠（RightPanelTabStrip）：30px 高、rounded-act-md、选中 bg-surface-subtle。
const NO_DRAG = "[-webkit-app-region:no-drag]";
const TAB_CLASS = `group relative inline-flex h-[30px] max-w-[220px] shrink-0 items-center rounded-act-md pl-1.5 pr-1.5 text-act-sm leading-none transition-colors duration-(--motion-fast) ease-in-out ${NO_DRAG}`;
const TAB_IDLE_CLASS = "text-text-muted hover:bg-hover-overlay hover:text-text-main";
const TAB_ACTIVE_CLASS = "bg-surface-subtle font-medium text-text-main";
const TAB_BODY_CLASS =
  "flex h-full min-w-0 items-center gap-[7px] rounded-act-md bg-transparent text-[inherit] outline-none [cursor:pointer] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";
const FADE_CLASS = {
  none: "",
  left: "[mask-image:linear-gradient(to_right,transparent,var(--act-color-text)_24px)]",
  right: "[mask-image:linear-gradient(to_left,transparent,var(--act-color-text)_24px)]",
  both: "[mask-image:linear-gradient(to_right,transparent,var(--act-color-text)_24px,var(--act-color-text)_calc(100%_-_24px),transparent)]",
} as const;

/** 标签上的点：只认后端的状态（规范第 6 节）。「有结果」用 info 蓝点，新出现时弹出一下。 */
export function TabDotMark({ dot, status }: { dot: TabDot; status: MemberStatus }) {
  const label = STATUS_LABEL[status];
  switch (dot) {
    case "awaiting": return <span role="img" aria-label={label} title={label} className="size-1.5 shrink-0 rounded-act-pill bg-warning indicator-blink" />;
    case "error": return <span role="img" aria-label={label} title={label} className="size-1.5 shrink-0 rounded-act-pill bg-danger" />;
    case "result": return <span role="img" aria-label={label} title={label} className="space-pop size-1.5 shrink-0 rounded-act-pill bg-info" />;
  }
}

type TabProps = {
  readonly spaceId: string;
  readonly tabKey: TabKey;
  readonly name: string;
  readonly avatar: number | null;
  readonly local: boolean;
  readonly status: MemberStatus;
  readonly active: boolean;
};

const MemberTab = memo(function MemberTab({ spaceId, tabKey, name, avatar, local, status, active }: TabProps) {
  const dot = tabDot(status);
  return (
    <div data-tab-id={tabKey} data-active={active} className={cn(TAB_CLASS, active ? TAB_ACTIVE_CLASS : TAB_IDLE_CLASS)}>
      <button type="button" role="tab" aria-selected={active} className={TAB_BODY_CLASS} onClick={() => viewActions.activateTab(spaceId, tabKey)}>
        <AgentAvatar id={tabKey} avatar={avatar} size={18} local={local} working={status === "working"} />
        <span className="min-w-0 truncate">{name}</span>
        {dot ? <TabDotMark dot={dot} status={status} /> : null}
      </button>
      <IconButton
        label={`关闭 ${name}`} tooltip={false} size="xs"
        className="ml-1 size-[18px] opacity-0 group-hover:opacity-100 group-data-[active=true]:opacity-100 focus-visible:opacity-100"
        onClick={() => viewActions.closeTab(spaceId, tabKey)}
      >
        <X size={12} aria-hidden="true" />
      </IconButton>
    </div>
  );
});

const CoordTab = memo(function CoordTab({ spaceId, spaceAvatar, status, active }: { spaceId: string; spaceAvatar: number; status: MemberStatus; active: boolean }) {
  const dot = tabDot(status);
  return (
    <div data-tab-id={COORD_TAB} data-active={active} className={cn(TAB_CLASS, active ? TAB_ACTIVE_CLASS : TAB_IDLE_CLASS)}>
      <button type="button" role="tab" aria-selected={active} className={TAB_BODY_CLASS} onClick={() => viewActions.activateTab(spaceId, COORD_TAB)}>
        <SpaceAvatar avatar={spaceAvatar} size={18} />
        <span className="min-w-0 truncate font-semibold">协调 Agent</span>
        {dot ? <TabDotMark dot={dot} status={status} /> : null}
      </button>
    </div>
  );
});

/**
 * 窗口顶部 chrome 栏中间的 Space 标签栏：协调 Agent 固定最左，成员标签横向滚动。
 * 点标签只切标签；「有结果」的清除由工作台在当前标签变成它时通知后端（见 SpaceWorkbench）。
 */
export function SpaceTabBar({ spaceId }: { spaceId: string }) {
  const model = useSpaceModel(spaceId);
  const ui = useSpaceView((state) => selectSpaceUi(state, spaceId));
  const detail = model.detail;
  const members = detail ? ui.openTabs.flatMap((key) => detail.members.filter((member) => member.agentId === key)) : [];
  const active = ui.activeTab === COORD_TAB || members.some((member) => member.agentId === ui.activeTab) ? ui.activeTab : COORD_TAB;
  const signature = `${spaceId}|${members.map((member) => member.agentId).join(",")}`;
  const { stripRef, over, fadeLeft, fadeRight, visibleIds } = useTabOverflow(active, signature);
  const closeOthers = useCallback((keep: TabKey) => viewActions.closeOtherTabs(spaceId, keep), [spaceId]);

  if (!detail) return null;
  const fade = fadeLeft && fadeRight ? "both" : fadeLeft ? "left" : fadeRight ? "right" : "none";
  return (
    <div role="tablist" aria-label="Space 标签" className="flex h-full min-w-0 items-center gap-0.5">
      <CoordTab spaceId={spaceId} spaceAvatar={detail.space.avatar} status={detail.coordinator.status} active={active === COORD_TAB} />
      <div ref={stripRef} className={cn("scrollbar-none flex min-w-0 items-center gap-0.5 overflow-x-auto", over && "chrome-tab-overflow", FADE_CLASS[fade])}>
        {members.map((member) => (
          <MemberTab key={member.agentId} spaceId={spaceId} tabKey={member.agentId} name={member.name} avatar={member.avatar} local={member.local} status={member.status} active={active === member.agentId} />
        ))}
      </div>
      {over ? (
        <SpaceTabMenu
          spaceId={spaceId} spaceAvatar={detail.space.avatar} coordinatorStatus={detail.coordinator.status}
          members={members} activeTab={active} visibleIds={visibleIds} onCloseOthers={closeOthers}
        />
      ) : null}
    </div>
  );
}
