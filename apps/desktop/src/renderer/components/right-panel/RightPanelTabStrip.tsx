import { useCallback, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, LoaderCircle, X } from "lucide-react";
import { openContextMenuFromKeyboard } from "../sidebar/SessionContextMenu";
import { cn } from "../ui/cn";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../ui/ContextMenu";
import { useAnnounce } from "../ui/LiveAnnouncer";
import { useTabReorder } from "./use-tab-reorder";
import { isImeKey, keepOpenDuringComposition } from "../ui/ime";
import { PlainButton } from "../ui/PlainButton";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/Popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/Tooltip";

/**
 * 右侧面板 Tab 条的展示部分（参考 Cursor 编辑器标签的溢出处理）：
 *
 * - tab 保持内容宽度（标题截断到 160px），不挤压成不可读的窄条；
 * - tab 过多时横向滚动但**隐藏滚动条**（macOS 触控板自然滚动），激活的 tab 自动滚入可见区；
 * - 同时在右侧给出一个「溢出下拉」⌄ 按钮，列出全部 tab 供点选/关闭——这是无滚动条时的可达性兜底；
 * - 整条右侧预留两个浮层 chrome 控件宽度，tab 不会被「+ / 折叠」按钮盖住造成重叠。
 *
 * 不读 `useRightPanel`：普通会话的右栏和 Space 的右栏（状态在 Space store 里）共用这一条。
 * 异步关闭之类的动作由调用方处理，这里只显示 `closing` / `closeHint`。
 */

export type RightPanelTabStripItem = {
  id: string;
  /** 用于关闭按钮可读名称的原始标题。 */
  title: string;
  /** 标签上显示的文字（可能是「正在启动…」「正在关闭…」）。 */
  label: string;
  /** 单独给区分同名文件的后缀留空间，长文件名截断时仍能看到目录。 */
  labelSuffix?: string;
  /** 悬停时显示的完整路径。 */
  labelHint?: string;
  closing?: boolean;
  /** 关闭按钮 Tooltip 的替代文字，例如关闭失败的原因。 */
  closeHint?: string;
  /** 标签前的小图标或状态点（侧边对话的运行中、未读）。 */
  icon?: ReactNode;
  /** 默认「关闭」，侧边对话用「收起」，Space 常用面板用「隐藏」。 */
  closeVerb?: string;
  /** 关闭按钮浮在标签右端，标签右侧预留它和文字/状态点之间的空隙：给默认就开着好几个、名字很短的标签用（Space 的面板）。 */
  floatingClose?: boolean;
  /** 标签文字右边的小标记（看板的蓝点）。 */
  badge?: ReactNode;
  /** 常用项可以在同组内排序。 */
  reorderable?: boolean;
  /** 只有临时项提供保留操作。 */
  onKeep?: () => void;
};

// 右侧预留两个 chrome 控件（+ 添加面板 / 折叠面板）的宽度，tab 永远不会滑到按钮下方造成重叠。
// 覆盖层右对齐，左边只让出与窗口导航重叠的宽度。
const RIGHT_TABS_CLASS =
  "@container relative z-[calc(var(--act-z-chrome)+1)] flex min-h-[var(--window-chrome-strip-height)] shrink-0 items-center border-b border-line py-0 pl-2.5 pr-[calc(2*var(--window-chrome-control-size)+28px)] [pointer-events:none] max-[880px]:pl-[max(10px,calc(var(--window-chrome-collapsed-left-width)+var(--compact-right-panel-width)-100vw))]";
// 横向滚动条隐藏（scrollbar-none 见 electron.css）；溢出靠下拉而非可见滚动条。
const RIGHT_TAB_SCROLL_CLASS =
  "scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [pointer-events:auto]";
const RIGHT_PANEL_EMPTY_TITLE_CLASS =
  "px-2 text-act-sm font-medium leading-none text-text-muted";
const RIGHT_TAB_GROUP_BASE =
  "group inline-flex h-[30px] shrink-0 items-center gap-2.5 rounded-act-md pl-2.5 pr-1.5 text-act-sm leading-none transition-colors duration-(--motion-fast) ease-in-out [pointer-events:auto] [-webkit-app-region:no-drag]";
const RIGHT_TAB_INACTIVE_CLASS = "bg-transparent text-text-muted hover:bg-hover-overlay hover:text-text-main";
const RIGHT_TAB_ACTIVE_CLASS = "bg-surface-subtle font-medium text-text-main";
const RIGHT_TAB_LABEL_CLASS =
  "h-full max-w-[160px] overflow-hidden text-ellipsis whitespace-nowrap border-0 bg-transparent text-[inherit] text-[color:inherit] [cursor:pointer] [-webkit-app-region:no-drag]";
const RIGHT_TAB_CLOSE_CLASS =
  "inline-flex h-4 w-4 items-center justify-center rounded-act-sm border-0 bg-transparent text-text-faint opacity-0 transition-opacity hover:text-text-main hover:bg-line [cursor:pointer] [-webkit-app-region:no-drag]";
const RIGHT_TAB_CLOSE_REVEAL_CLASS = "group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 focus-visible:opacity-100";
const RIGHT_TAB_FLOATING_GROUP_CLASS = "relative pl-2.5 pr-6 @max-[390px]:pl-0.5 @max-[390px]:pr-5";
const RIGHT_TAB_FLOATING_CLOSE_CLASS = "absolute right-0.5 top-1/2 -translate-y-1/2 @max-[390px]:right-0";
const RIGHT_TAB_OVERFLOW_CLASS =
  "ml-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-act-sm border-0 bg-transparent text-text-faint hover:bg-line hover:text-text-main [pointer-events:auto] [-webkit-app-region:no-drag] [cursor:pointer]";
const RIGHT_TAB_MENU_CLASS =
  "max-h-[60vh] w-[220px] overflow-auto p-1";
const RIGHT_TAB_MENU_ITEM_CLASS =
  "flex w-full items-center rounded-act-sm pr-2 text-act-xs text-text-main hover:bg-hover-overlay";
const RIGHT_TAB_MENU_ITEM_ACTIVE_CLASS = "bg-selected font-semibold text-text-main";
const RIGHT_TAB_MENU_LABEL_CLASS = "flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5";
const RIGHT_TAB_MENU_CLOSE_CLASS =
  "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-act-sm border-0 bg-transparent text-text-faint hover:bg-line hover:text-text-main [cursor:pointer]";

/** 浮层关闭按钮只对能完整读到标题的标签生效：标题被横向滚动裁掉时不能留下孤立或透明的关闭入口。 */
function isFloatingLabelClipped(group: HTMLElement, scroller: HTMLElement): boolean {
  const label = group.querySelector<HTMLElement>('[role="tab"]');
  if (!label) return false;
  const clip = scroller.getBoundingClientRect();
  const rect = label.getBoundingClientRect();
  return rect.left < clip.left - 0.5 || rect.right > clip.right + 0.5;
}

function tabText(tab: RightPanelTabStripItem) {
  if (!tab.labelSuffix) return tab.label;
  return (
    <span className="flex min-w-0">
      <span className="truncate">{tab.label}</span>
      <span className="max-w-24 shrink-0 truncate">{tab.labelSuffix}</span>
    </span>
  );
}

function TabCloseButton({ tab, onDismissMenu, ...props }: {
  tab: RightPanelTabStripItem;
  onDismissMenu?: () => void;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "role" | "tabIndex" | "onClick" | "onFocus">) {
  const label = `${tab.closing ? "正在关闭" : tab.closeVerb ?? "关闭"} ${tab.title}`;
  const inMenu = props.role === "menuitem";
  return (
    <Tooltip disableHoverableContent={inMenu}>
      <TooltipTrigger asChild>
        <button {...props} type="button" aria-label={label} disabled={tab.closing}>
          {tab.closing ? <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side={inMenu ? "right" : "top"} onEscapeKeyDown={(event) => {
        // 提示层会先收到 Esc，菜单里的 × 也要一次按键就能退出菜单。
        keepOpenDuringComposition(event);
        if (!event.defaultPrevented) onDismissMenu?.();
      }}>
        {tab.closeHint ?? (tab.closing ? "正在关闭…" : label)}
      </TooltipContent>
    </Tooltip>
  );
}

function navigationIndex(event: KeyboardEvent, index: number, count: number, vertical: boolean) {
  if (event.altKey || event.ctrlKey || event.metaKey || isImeKey(event.nativeEvent)) return;
  if (event.key === "Home") return 0;
  if (event.key === "End") return count - 1;
  if (event.key === (vertical ? "ArrowUp" : "ArrowLeft")) return (index + count - 1) % count;
  if (event.key === (vertical ? "ArrowDown" : "ArrowRight")) return (index + 1) % count;
}

function focusTab(strip: HTMLElement | null) {
  strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], [data-empty-title]')?.focus();
}

function focusChoice(menu: HTMLElement | null, index: number) {
  menu?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[index]?.focus();
}

export function RightPanelTabStrip({
  label,
  emptyTitle,
  items,
  activeId,
  onSelect,
  onClose,
  onReorder,
}: {
  label: string;
  /** 没有 tab 时标签栏左侧显示的标题。 */
  emptyTitle: string;
  items: readonly RightPanelTabStripItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** 把来源项移到目标项原来的序号。 */
  onReorder?: (fromId: string, toId: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef<{ button: HTMLButtonElement; menuIndex?: number } | null>(null);
  const reorder = useTabReorder(items, onReorder);
  const announce = useAnnounce();
  const focusAfterKeep = useRef<string | null>(null);
  const tabStop = items.some((item) => item.id === activeId) ? activeId : items[0]?.id;
  const prefix = useId();
  const tabIds = items.map((_, index) => `${prefix}-tab-${index}`);
  const tabOrder = items.map((item) => item.id).join("\0");
  const [overflow, setOverflow] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [clippedIds, setClippedIds] = useState<ReadonlySet<string>>(() => new Set());
  const clippedKeyRef = useRef("");
  const syncClipped = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = new Set<string>();
    for (const group of Array.from(el.querySelectorAll<HTMLElement>('[data-floating-close="true"]'))) {
      const id = group.dataset.tabId;
      if (id && isFloatingLabelClipped(group, el)) next.add(id);
    }
    const key = [...next].join("\0");
    if (key === clippedKeyRef.current) return;
    clippedKeyRef.current = key;
    setClippedIds(next);
  }, []);
  const revealFloatingTabOnKeyboardFocus = (button: HTMLButtonElement, floatingClose?: boolean) => {
    if (!floatingClose || !button.matches(":focus-visible")) return;
    const group = button.closest<HTMLElement>("[data-tab-id]");
    group?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    syncClipped();
  };

  // 保留后临时项的菜单触发器会卸载，键盘焦点跟着同一项走。
  useLayoutEffect(() => {
    const id = focusAfterKeep.current;
    focusAfterKeep.current = null;
    if (id && document.activeElement === document.body) {
      const index = items.findIndex((item) => item.id === id);
      scrollRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
    }
  }, [items]);

  // 等关闭真正生效后再移焦点，不能抢走未保存文档的确认框或用户已经移走的焦点。
  useLayoutEffect(() => {
    const closed = closingRef.current;
    closingRef.current = null;
    if (!closed || closed.button.isConnected || document.activeElement !== document.body) return;
    if (closed.menuIndex !== undefined && menuRef.current && items.length) {
      focusChoice(menuRef.current, Math.min(closed.menuIndex, items.length - 1));
    } else focusTab(scrollRef.current);
  }, [tabOrder, items.length]);

  // 新侧聊标题和角标会异步改变宽度，溢出按钮出现时还会再挤窄一次。
  // 同时观察可视区和标签宽度，把关闭按钮也滚入可见区。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const available = el.clientWidth + (anchorRef.current?.offsetWidth ?? 0);
      const next = el.scrollWidth - available > 1;
      setOverflow(next);
      if (!next) {
        // 收起溢出入口时，菜单和触发器会一起卸载。
        if (menuRef.current?.contains(document.activeElement) || anchorRef.current?.contains(document.activeElement)) focusTab(scrollRef.current);
        setMenuOpen(false);
      }
      activeRef.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      syncClipped();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [activeId, tabOrder, syncClipped]);

  return (
    <div className={RIGHT_TABS_CLASS} role="group" aria-label="面板操作">
      {/* 标签和关闭按钮在视觉上交错排列。读屏时只有切换按钮属于 tablist。 */}
      {items.length > 0 ? <div className="sr-only" role="tablist" aria-label={label} aria-owns={tabIds.join(" ")} /> : null}
      <div ref={scrollRef} data-tab-scroller="" className={cn(RIGHT_TAB_SCROLL_CLASS, overflow && "chrome-tab-overflow")} onScroll={syncClipped}>
        {items.length === 0 ? (
          <span className={RIGHT_PANEL_EMPTY_TITLE_CLASS} data-empty-title="" tabIndex={-1}>{emptyTitle}</span>
        ) : null}
        {items.map((tab, index) => {
          const isActive = tab.id === activeId;
          const isClosing = tab.closing === true;
          const floatingClipped = tab.floatingClose === true && clippedIds.has(tab.id);
          const hint = tab.labelHint ?? tab.label;
          const canMove = tab.reorderable && reorder.enabled;
          const keep = () => {
            focusAfterKeep.current = tab.id;
            tab.onKeep?.();
            announce(`已将${tab.title}保留在标签栏`);
          };
          const button = (
            <button
              id={tabIds[index]}
              className={cn(RIGHT_TAB_LABEL_CLASS, tab.onKeep && "italic", canMove && "rounded-act-sm focus-visible:-outline-offset-2 group-data-[dragging]:cursor-grabbing group-data-[dragging]:outline-none")}
              aria-keyshortcuts={canMove ? "Alt+ArrowLeft Alt+ArrowRight" : tab.onKeep ? "Shift+F10" : undefined}
              aria-haspopup={tab.onKeep ? "menu" : undefined}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={tab.floatingClose || tab.id === tabStop ? 0 : -1}
              onFocus={(event) => revealFloatingTabOnKeyboardFocus(event.currentTarget, tab.floatingClose)}
              onKeyDown={(event) => {
                if (tab.onKeep && !isImeKey(event.nativeEvent)) openContextMenuFromKeyboard(event, event.currentTarget);
                if (canMove) reorder.moveByKey(event, tab.id);
                const next = navigationIndex(event, index, items.length, false);
                if (next === undefined) return;
                event.preventDefault();
                scrollRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus({ preventScroll: true });
                onSelect(items[next].id);
              }}
              aria-label={tab.labelSuffix ? tab.title : undefined}
              title={tab.onKeep ? `${hint}（双击保留）` : hint}
              onDoubleClick={tab.onKeep ? keep : undefined}
              onClick={() => onSelect(tab.id)}
            >
              {tabText(tab)}
            </button>
          );
          return (
            <span
              key={tab.id}
              ref={isActive ? activeRef : undefined}
              data-tab-id={tab.id}
              data-floating-close={tab.floatingClose ? "true" : undefined}
              data-reorderable={canMove ? "" : undefined}
              onPointerDown={canMove ? reorder.start : undefined}
              onClickCapture={canMove ? reorder.afterDrag : undefined}
              className={cn(
                RIGHT_TAB_GROUP_BASE, isActive ? RIGHT_TAB_ACTIVE_CLASS : RIGHT_TAB_INACTIVE_CLASS, tab.floatingClose && RIGHT_TAB_FLOATING_GROUP_CLASS,
                canMove && "touch-pan-y select-none data-[shifting]:transition-transform data-[dragging]:relative data-[dragging]:z-(--act-z-pane) data-[dragging]:cursor-grabbing data-[dragging]:bg-surface-subtle data-[dragging]:shadow-act-xs",
              )}
            >
              {tab.icon ? <span className="-mr-1 inline-flex shrink-0 items-center text-text-faint">{tab.icon}</span> : null}
              {tab.onKeep ? (
                <ContextMenu>
                  <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
                  <ContextMenuContent aria-label={tab.title} onEscapeKeyDown={keepOpenDuringComposition}>
                    <ContextMenuItem onSelect={keep}>保留在标签栏</ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ) : button}
              {tab.badge ? <span className="-ml-1.5 inline-flex shrink-0 items-center">{tab.badge}</span> : null}
              <TabCloseButton
                tab={tab}
                className={cn(
                  RIGHT_TAB_CLOSE_CLASS,
                  !floatingClipped && RIGHT_TAB_CLOSE_REVEAL_CLASS,
                  tab.floatingClose && RIGHT_TAB_FLOATING_CLOSE_CLASS,
                  isClosing && !floatingClipped && "opacity-100",
                  floatingClipped && "pointer-events-none",
                  canMove && "group-data-[dragging]:invisible",
                )}
                tabIndex={tab.floatingClose || tab.id === tabStop ? 0 : -1}
                onFocus={(event) => revealFloatingTabOnKeyboardFocus(event.currentTarget, tab.floatingClose)}
                onClick={(event) => {
                  if (tab.floatingClose) {
                    const group = event.currentTarget.closest<HTMLElement>("[data-tab-id]");
                    if (group && scrollRef.current && isFloatingLabelClipped(group, scrollRef.current)) {
                      syncClipped();
                      return;
                    }
                  }
                  closingRef.current = { button: event.currentTarget };
                  onClose(tab.id);
                }}
              />
            </span>
          );
        })}
      </div>
      {overflow ? (
        <div ref={anchorRef} className="relative flex items-center [pointer-events:auto]">
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger asChild>
              <button
                className={RIGHT_TAB_OVERFLOW_CLASS}
                type="button"
                aria-label="所有标签页"
                aria-haspopup="menu"
                title="所有标签页"
              >
                <ChevronDown size={15} />
              </button>
            </PopoverTrigger>
            <PopoverContent
              ref={menuRef}
              className={RIGHT_TAB_MENU_CLASS}
              role="menu"
              aria-label="所有标签页"
              align="end"
              sideOffset={4}
              onEscapeKeyDown={keepOpenDuringComposition}
            >
              {items.map((tab, index) => {
                const isActive = tab.id === activeId;
                return (
                  <div
                    key={tab.id}
                    role="presentation"
                    className={cn(RIGHT_TAB_MENU_ITEM_CLASS, isActive && RIGHT_TAB_MENU_ITEM_ACTIVE_CLASS)}
                    onKeyDown={(event) => {
                      const next = navigationIndex(event, index, items.length, true);
                      if (next === undefined) return;
                      event.preventDefault();
                      focusChoice(menuRef.current, next);
                    }}
                  >
                    <PlainButton
                      role="menuitemradio"
                      aria-checked={isActive}
                      className={RIGHT_TAB_MENU_LABEL_CLASS}
                      aria-label={tab.labelSuffix ? tab.title : undefined}
                      title={tab.labelHint ?? tab.label}
                      onClick={() => {
                        onSelect(tab.id);
                        setMenuOpen(false);
                      }}
                    >
                      <span className={cn("min-w-0 flex-1 truncate", tab.onKeep && "italic")}>{tabText(tab)}</span>
                      {tab.badge ? <span className="inline-flex shrink-0 items-center">{tab.badge}</span> : null}
                    </PlainButton>
                    <TabCloseButton
                      tab={tab}
                      role="menuitem"
                      onDismissMenu={() => setMenuOpen(false)}
                      className={RIGHT_TAB_MENU_CLOSE_CLASS}
                      onClick={(event) => {
                        closingRef.current = { button: event.currentTarget, menuIndex: index };
                        onClose(tab.id);
                      }}
                    />
                  </div>
                );
              })}
            </PopoverContent>
          </Popover>
        </div>
      ) : null}
    </div>
  );
}
