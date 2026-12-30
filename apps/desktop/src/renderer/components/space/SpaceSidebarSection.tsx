import { memo, Suspense, useState, useCallback, useMemo, useRef } from "react";
import type { SpaceSummary } from "@actspace/shared";
import { Archive, Hash, Plus } from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../ui/ContextMenu";
import { ArchiveSpaceDialog } from "../lazy-pages";
import { notifySpace } from "./toast/space-toast";
import { IconButton } from "../ui/IconButton";
import { Tooltip, TooltipTrigger } from "../ui/Tooltip";
import { openContextMenuFromKeyboard } from "../sidebar/SessionContextMenu";
import { RowTooltipContent } from "../sidebar/RowTooltipContent";
import { NAV_SECTION_ACTIONS_CLASS, NAV_SECTION_CLASS, NAV_SECTION_TITLE_CLASS, SIDEBAR_BUTTON_RESET_CLASS } from "../sidebar/styles";
import { SpaceAvatar } from "./avatar/AgentAvatar";
import { sortSpaces } from "./model/space-list-store";
import { useSpaceList } from "./model/use-space-list";
import { cn } from "../ui/cn";

/**
 * 左栏的 Space 分区（界面规范第 2 节）：小标题「Space」加「+」，下面每个没归档的 Space 一行。
 * 已归档的 Space 不在左栏，去「设置 › 归档」里看和取回（和归档会话一样）。
 * 行右侧的徽标二选一，按顺序取：等你决定的数量、「空」（没有成员）。
 */

const TITLE_CLASS = "inline-flex min-w-0 flex-1 items-center text-act-xs leading-4 font-medium text-text-faint";
const ROW_CLASS =
  `${SIDEBAR_BUTTON_RESET_CLASS} grid min-h-9 w-full min-w-0 grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 rounded-act-md px-2 text-left text-act-sm font-medium transition-[background,color] duration-(--motion-fast) ease-in-out hover:bg-[var(--act-color-hover-overlay)] hover:text-text-main focus-visible:outline-2 focus-visible:outline-focus-ring aria-[current=page]:bg-sidebar-selected aria-[current=page]:text-text-main`;
const NAME_CLASS = "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap";
const WAIT_BADGE_CLASS = "min-w-4 rounded-act-pill bg-warning-soft px-1 text-center text-act-xxs leading-4 font-semibold text-on-warning";
const TAG_CLASS = "text-act-xxs leading-4 font-medium text-text-faint";
const NOTE_CLASS = "px-2 py-1.5 text-act-xs leading-4 text-text-faint";

async function copySpaceId(id: string) {
  try {
    await navigator.clipboard.writeText(id);
    notifySpace("已复制 Space ID");
  } catch {
    notifySpace("复制失败，请重试。");
  }
}

const SpaceRow = memo(function SpaceRow({ space, active, onEnter, onArchive }: {
  space: SpaceSummary; active: boolean; onEnter: (spaceId: string) => void; onArchive: (space: SpaceSummary) => void;
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <ContextMenu onOpenChange={setMenuOpen}>
      <Tooltip delayDuration={350} open={tooltipOpen && !menuOpen} onOpenChange={(open) => setTooltipOpen(open && !menuOpen)}>
        <TooltipTrigger asChild>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              className={cn(ROW_CLASS, "text-text-muted")}
              aria-current={active ? "page" : undefined}
              data-space-id={space.id}
              onKeyDown={(event) => openContextMenuFromKeyboard(event, event.currentTarget)}
              onClick={() => onEnter(space.id)}
            >
              <SpaceAvatar avatar={space.avatar} size={18} />
              <span className={NAME_CLASS}>{space.name}</span>
              <SpaceBadge space={space} />
            </button>
          </ContextMenuTrigger>
        </TooltipTrigger>
        <RowTooltipContent title={space.name} detail={space.workDir ?? "默认工作区"} />
      </Tooltip>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => void copySpaceId(space.id)}>
          <Hash size={14} aria-hidden="true" />复制 Space ID
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onArchive(space)}>
          <Archive size={14} aria-hidden="true" />归档…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

function SpaceBadge({ space }: { space: SpaceSummary }) {
  if (space.awaitingDecision > 0) {
    return <span className={WAIT_BADGE_CLASS} title={`${space.awaitingDecision} 件等你决定`}>{space.awaitingDecision}</span>;
  }
  if (space.memberCount === 0) return <span className={TAG_CLASS}>空</span>;
  return <span />;
}

export const SpaceSidebarSection = memo(function SpaceSidebarSection({
  activeSpaceId,
  onEnterSpace,
  onNewSpace,
}: {
  activeSpaceId: string | null;
  onEnterSpace: (spaceId: string) => void;
  onNewSpace: () => void;
}) {
  const [archive, setArchive] = useState<SpaceSummary | null>(null);
  const list = useSpaceList();
  const { spaces: all } = list;
  const sorted = useMemo(() => sortSpaces(all), [all]);
  const live = useMemo(() => sorted.filter((space) => space.state !== "archived"), [sorted]);
  const enterRef = useRef(onEnterSpace);
  enterRef.current = onEnterSpace;
  const enter = useCallback((spaceId: string) => enterRef.current(spaceId), []);

  return (
    <section className={NAV_SECTION_CLASS} aria-label="Space">
      <div className={NAV_SECTION_TITLE_CLASS}>
        <span className={TITLE_CLASS}>Space</span>
        <div className={NAV_SECTION_ACTIONS_CLASS}>
          <IconButton size="xs" label="新建 Space" onClick={onNewSpace}>
            <Plus size={13} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {list.status === "loading" && all.length === 0 ? <div className={NOTE_CLASS}>加载中…</div> : null}
      {list.status === "error" ? (
        <div className={cn(NOTE_CLASS, "flex items-center justify-between gap-2")} role="alert">
          <span className="min-w-0 break-words">读取失败：{list.message}</span>
          <button type="button" className={cn(SIDEBAR_BUTTON_RESET_CLASS, "shrink-0 rounded-act-sm px-1 text-act-xs text-text-muted hover:text-text-main focus-visible:outline-2 focus-visible:outline-focus-ring")} onClick={list.retry}>重试</button>
        </div>
      ) : null}
      {live.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-px">
          {live.map((space) => <SpaceRow key={space.id} space={space} active={space.id === activeSpaceId} onEnter={enter} onArchive={setArchive} />)}
        </div>
      ) : null}
      {archive && (
        <Suspense fallback={null}>
          <ArchiveSpaceDialog open spaceId={archive.id} spaceName={archive.name} leaveOnArchive={activeSpaceId === archive.id}
            onOpenChange={(open) => { if (!open) setArchive(null); }} />
        </Suspense>
      )}
    </section>
  );
});
