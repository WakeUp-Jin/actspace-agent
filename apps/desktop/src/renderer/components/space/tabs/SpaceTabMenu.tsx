import { useState, type ReactNode } from "react";
import type { MemberStatus, SpaceMemberView } from "@actspace/shared";
import { Check, ChevronDown, X } from "lucide-react";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../ui/Menu";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { COORD_TAB, tabDot } from "../model/space-selectors";
import { viewActions } from "../model/view-store";
import { TabDotMark } from "./SpaceTabBar";

const NO_DRAG = "[-webkit-app-region:no-drag]";

/**
 * 「全部标签」菜单：只在放不下时出现。顶部「关闭其他标签」（有其他标签才出现），每行勾选标记 + 头像 + 名字 + 状态点，
 * 栏里已经看得到的灰一点，悬停出现 ×。
 */
export function SpaceTabMenu({
  spaceId, spaceAvatar, coordinatorStatus, members, activeTab, visibleIds, onCloseOthers,
}: {
  spaceId: string;
  spaceAvatar: number;
  coordinatorStatus: MemberStatus;
  members: readonly SpaceMemberView[];
  activeTab: string;
  visibleIds: () => Set<string>;
  onCloseOthers: (keep: string) => void;
}) {
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const hasOthers = members.some((member) => member.agentId !== activeTab);

  const row = (id: string, avatar: ReactNode, name: string, status: MemberStatus, extra?: ReactNode) => {
    const dot = tabDot(status);
    return (
      <MenuItem key={id} className={cn("group", (seen.has(id) || id === COORD_TAB) && "text-text-muted")} onSelect={() => viewActions.activateTab(spaceId, id)} data-tab-menu-id={id}>
        <span className="grid h-3.5 w-3.5 shrink-0 place-items-center text-text-main">{activeTab === id ? <Check size={12} aria-hidden="true" /> : null}</span>
        {avatar}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {dot ? <TabDotMark dot={dot} status={status} /> : null}
        {extra}
      </MenuItem>
    );
  };

  return (
    <Menu onOpenChange={(open) => { if (open) setSeen(visibleIds()); }}>
      <MenuTrigger asChild>
        <IconButton label="全部标签" tooltip={false} size="xs" className={cn("ml-0.5", NO_DRAG)} title="全部标签">
          <ChevronDown size={14} aria-hidden="true" />
        </IconButton>
      </MenuTrigger>
      <MenuContent align="end" className="w-[260px]">
        {hasOthers ? (
          <>
            <MenuItem className="text-text-muted" onSelect={() => onCloseOthers(activeTab)}>关闭其他标签</MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        {row(COORD_TAB, <SpaceAvatar avatar={spaceAvatar} size={18} />, "协调 Agent", coordinatorStatus)}
        {members.map((member) =>
          row(
            member.agentId,
            <AgentAvatar id={member.agentId} avatar={member.avatar} size={18} local={member.local} working={member.status === "working"} />,
            member.name,
            member.status,
            <IconButton
              label={`关闭 ${member.name}`} tooltip={false} size="xs"
              className="-mr-1 opacity-0 group-data-[highlighted]:opacity-100 focus-visible:opacity-100"
              onClick={(event) => { event.stopPropagation(); viewActions.closeTab(spaceId, member.agentId); }}
              onPointerUp={(event) => event.stopPropagation()}
            >
              <X size={12} aria-hidden="true" />
            </IconButton>,
          ),
        )}
      </MenuContent>
    </Menu>
  );
}
