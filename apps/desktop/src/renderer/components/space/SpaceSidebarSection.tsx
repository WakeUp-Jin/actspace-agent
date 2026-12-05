import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SpaceSummary } from "@actspace/shared";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Tooltip, TooltipTrigger } from "../ui/Tooltip";
import { RowTooltipContent } from "../sidebar/RowTooltipContent";
import { NAV_SECTION_ACTIONS_CLASS, NAV_SECTION_CLASS, NAV_SECTION_TITLE_CLASS, SIDEBAR_BUTTON_RESET_CLASS } from "../sidebar/styles";
import { SpaceAvatar } from "./avatar/AgentAvatar";
import { sortSpaces } from "./model/space-list-store";
import { useSpaceList } from "./model/use-space-list";
import { useSpaceView } from "./model/view-store";

/**
 * 左栏的 Space 分区（界面规范第 2 节）：小标题「Space」加「+」，下面每个 Space 一行，没归档的在前，归档的收进「已归档」。
 * 行右侧的徽标三选一，按顺序取：等你决定的数量、「只读」（已归档）、「空」（没有成员）。
 */

const TITLE_CLASS = "inline-flex min-w-0 flex-1 items-center text-act-xs leading-4 font-medium text-text-faint";
const ROW_CLASS =
  `${SIDEBAR_BUTTON_RESET_CLASS} grid min-h-9 w-full min-w-0 grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 rounded-act-md px-2 text-left text-act-sm font-medium transition-[background,color] duration-(--motion-fast) ease-in-out hover:bg-[var(--act-color-hover-overlay)] hover:text-text-main focus-visible:outline-2 focus-visible:outline-focus-ring aria-[current=page]:bg-sidebar-selected aria-[current=page]:text-text-main`;
const NAME_CLASS = "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap";
const WAIT_BADGE_CLASS = "min-w-4 rounded-act-pill bg-warning-soft px-1 text-center text-act-xxs leading-4 font-semibold text-on-warning";
const TAG_CLASS = "text-act-xxs leading-4 font-medium text-text-faint";
const FOLD_ROW_CLASS =
  `${SIDEBAR_BUTTON_RESET_CLASS} flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-act-md px-2 text-left text-act-xs font-medium text-text-faint transition-colors duration-(--motion-fast) ease-in-out hover:text-text-main focus-visible:outline-2 focus-visible:outline-focus-ring`;
const NOTE_CLASS = "px-2 py-1.5 text-act-xs leading-4 text-text-faint";

const SpaceRow = memo(function SpaceRow({ space, active, onEnter }: { space: SpaceSummary; active: boolean; onEnter: (spaceId: string) => void }) {
  const archived = space.state === "archived";
  return (
    <Tooltip delayDuration={350}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={`${ROW_CLASS} ${archived ? "text-text-faint" : "text-text-muted"}`}
          aria-current={active ? "page" : undefined}
          data-space-id={space.id}
          onClick={() => onEnter(space.id)}
        >
          <SpaceAvatar avatar={space.avatar} size={18} className={archived ? "grayscale opacity-60" : ""} />
          <span className={NAME_CLASS}>{space.name}</span>
          <SpaceBadge space={space} />
        </button>
      </TooltipTrigger>
      <RowTooltipContent title={space.name} detail={space.workDir ?? "默认工作区"} />
    </Tooltip>
  );
});

function SpaceBadge({ space }: { space: SpaceSummary }) {
  if (space.awaitingDecision > 0) {
    return <span className={WAIT_BADGE_CLASS} title={`${space.awaitingDecision} 件等你决定`}>{space.awaitingDecision}</span>;
  }
  if (space.state === "archived") return <span className={TAG_CLASS}>只读</span>;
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
  const list = useSpaceList();
  const { spaces: all } = list;
  const sorted = useMemo(() => sortSpaces(all), [all]);
  const live = useMemo(() => sorted.filter((space) => space.state !== "archived"), [sorted]);
  const archived = useMemo(() => sorted.filter((space) => space.state === "archived"), [sorted]);
  const [foldOpen, setFoldOpen] = useState(false);
  const expandSignal = useSpaceView((state) => state.archivedExpand);
  // 归档一个 Space 后 `archivedExpand` 加 1：和上一次的值比，变了才展开；折叠状态本身归这里管。
  const seenSignal = useRef(expandSignal);
  useEffect(() => {
    if (seenSignal.current === expandSignal) return;
    seenSignal.current = expandSignal;
    setFoldOpen(true);
  }, [expandSignal]);
  // 初次挂载时 viewStore 里可能已有旧信号，不当成新信号（ref 用挂载时的值起步）。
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
        <div className={`${NOTE_CLASS} flex items-center justify-between gap-2`} role="alert">
          <span className="min-w-0 break-words">读取失败：{list.message}</span>
          <button type="button" className={`${SIDEBAR_BUTTON_RESET_CLASS} shrink-0 rounded-act-sm px-1 text-act-xs text-text-muted hover:text-text-main focus-visible:outline-2 focus-visible:outline-focus-ring`} onClick={list.retry}>重试</button>
        </div>
      ) : null}
      {live.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-px">
          {live.map((space) => <SpaceRow key={space.id} space={space} active={space.id === activeSpaceId} onEnter={enter} />)}
        </div>
      ) : null}
      {archived.length > 0 ? (
        <>
          <button type="button" className={FOLD_ROW_CLASS} aria-expanded={foldOpen} onClick={() => setFoldOpen((open) => !open)}>
            {foldOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span>已归档</span>
            <span className="tabular-nums">{archived.length}</span>
          </button>
          {foldOpen ? (
            <div className="flex min-w-0 flex-col gap-px">
              {archived.map((space) => <SpaceRow key={space.id} space={space} active={space.id === activeSpaceId} onEnter={enter} />)}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
});
