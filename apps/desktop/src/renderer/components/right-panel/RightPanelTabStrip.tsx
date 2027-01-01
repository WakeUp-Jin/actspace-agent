import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LoaderCircle, X } from "lucide-react";
import { cn } from "../ui/cn";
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
  closing?: boolean;
  /** 关闭按钮 Tooltip 的替代文字，例如关闭失败的原因。 */
  closeHint?: string;
  /** 标签前的小图标或状态点（侧边对话的运行中、未读）。 */
  icon?: ReactNode;
  /** 关闭按钮的动词，默认「关闭」（侧边对话是「收起」）。 */
  closeVerb?: string;
  /** 关闭按钮浮在标签右端，标签右侧预留它和文字/状态点之间的空隙：给默认就开着好几个、名字很短的标签用（Space 的面板）。 */
  floatingClose?: boolean;
  /** 标签文字右边的小标记（看板的蓝点）。 */
  badge?: ReactNode;
};

// 右侧预留两个 chrome 控件（+ 新建对象 / 折叠面板）的宽度，tab 永远不会滑到按钮下方造成重叠。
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
  "absolute right-0 top-[calc(100%+4px)] z-(--act-z-dropdown) max-h-[60vh] w-[220px] overflow-auto rounded-act-md border border-line bg-surface-raised/98 p-1 shadow-act-popover [pointer-events:auto] [-webkit-app-region:no-drag]";
const RIGHT_TAB_MENU_ITEM_CLASS =
  "flex w-full items-center gap-2 rounded-act-sm px-2 py-1.5 text-left text-act-xs text-text-main [cursor:pointer] hover:bg-hover-overlay";
const RIGHT_TAB_MENU_ITEM_ACTIVE_CLASS = "bg-selected font-semibold text-text-main";
const RIGHT_TAB_MENU_LABEL_CLASS = "min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap";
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

export function RightPanelTabStrip({
  label,
  emptyTitle,
  items,
  activeId,
  onSelect,
  onClose,
}: {
  label: string;
  /** 没有 tab 时标签栏左侧显示的标题。 */
  emptyTitle: string;
  items: readonly RightPanelTabStripItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLSpanElement>(null);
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

  // 新侧聊标题和角标会异步改变宽度，溢出按钮出现时还会再挤窄一次。
  // 同时观察可视区和标签宽度，把关闭按钮也滚入可见区。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const available = el.clientWidth + (anchorRef.current?.offsetWidth ?? 0);
      const next = el.scrollWidth - available > 1;
      setOverflow(next);
      if (!next) setMenuOpen(false);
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

  // 溢出下拉的外点 / Esc 关闭。
  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!anchorRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className={RIGHT_TABS_CLASS} role="tablist" aria-label={label}>
      <div ref={scrollRef} className={RIGHT_TAB_SCROLL_CLASS} onScroll={syncClipped}>
        {items.length === 0 ? (
          <span className={RIGHT_PANEL_EMPTY_TITLE_CLASS}>{emptyTitle}</span>
        ) : null}
        {items.map((tab) => {
          const isActive = tab.id === activeId;
          const isClosing = tab.closing === true;
          const floatingClipped = tab.floatingClose === true && clippedIds.has(tab.id);
          const tabLabel = tab.label;
          return (
            <span
              key={tab.id}
              ref={isActive ? activeRef : undefined}
              data-tab-id={tab.id}
              data-floating-close={tab.floatingClose ? "true" : undefined}
              className={cn(RIGHT_TAB_GROUP_BASE, isActive ? RIGHT_TAB_ACTIVE_CLASS : RIGHT_TAB_INACTIVE_CLASS, tab.floatingClose && RIGHT_TAB_FLOATING_GROUP_CLASS)}
            >
              {tab.icon ? <span className="-mr-1 inline-flex shrink-0 items-center text-text-faint">{tab.icon}</span> : null}
              <button
                className={RIGHT_TAB_LABEL_CLASS}
                type="button"
                role="tab"
                aria-selected={isActive}
                title={tabLabel}
                onClick={() => onSelect(tab.id)}
                onFocus={(event) => revealFloatingTabOnKeyboardFocus(event.currentTarget, tab.floatingClose)}
              >
                {tabLabel}
              </button>
              {tab.badge ? <span className="-ml-1.5 inline-flex shrink-0 items-center">{tab.badge}</span> : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className={cn(
                      RIGHT_TAB_CLOSE_CLASS,
                      !floatingClipped && RIGHT_TAB_CLOSE_REVEAL_CLASS,
                      tab.floatingClose && RIGHT_TAB_FLOATING_CLOSE_CLASS,
                      isClosing && !floatingClipped && "opacity-100",
                      floatingClipped && "pointer-events-none",
                    )}
                    type="button"
                    aria-label={isClosing ? `正在关闭 ${tab.title}` : `${tab.closeVerb ?? "关闭"} ${tab.title}`}
                    disabled={isClosing}
                    onClick={(event) => {
                      if (tab.floatingClose) {
                        const group = event.currentTarget.closest<HTMLElement>("[data-tab-id]");
                        if (group && scrollRef.current && isFloatingLabelClipped(group, scrollRef.current)) {
                          syncClipped();
                          return;
                        }
                      }
                      onClose(tab.id);
                    }}
                    onFocus={(event) => revealFloatingTabOnKeyboardFocus(event.currentTarget, tab.floatingClose)}
                  >
                    {isClosing ? <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{tab.closeHint ?? (isClosing ? "正在关闭…" : `${tab.closeVerb ?? "关闭"} ${tab.title}`)}</TooltipContent>
              </Tooltip>
            </span>
          );
        })}
      </div>
      {overflow ? (
        <div ref={anchorRef} className="relative flex items-center [pointer-events:auto]">
          <button
            className={RIGHT_TAB_OVERFLOW_CLASS}
            type="button"
            aria-label="所有标签页"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="所有标签页"
            onClick={() => setMenuOpen((value) => !value)}
          >
            <ChevronDown size={15} />
          </button>
          {menuOpen ? (
            <div className={RIGHT_TAB_MENU_CLASS} role="menu">
              {items.map((tab) => {
                const isActive = tab.id === activeId;
                const isClosing = tab.closing === true;
                const tabLabel = tab.label;
                return (
                  <div
                    key={tab.id}
                    role="menuitemradio"
                    aria-checked={isActive}
                    tabIndex={0}
                    className={cn(RIGHT_TAB_MENU_ITEM_CLASS, isActive && RIGHT_TAB_MENU_ITEM_ACTIVE_CLASS)}
                    onClick={() => {
                      onSelect(tab.id);
                      setMenuOpen(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(tab.id);
                        setMenuOpen(false);
                      }
                    }}
                  >
                    <span className={RIGHT_TAB_MENU_LABEL_CLASS} title={tabLabel}>
                      {tabLabel}
                    </span>
                    {tab.badge ? <span className="inline-flex shrink-0 items-center">{tab.badge}</span> : null}
                    <button
                      type="button"
                      className={RIGHT_TAB_MENU_CLOSE_CLASS}
                      aria-label={isClosing ? `正在关闭 ${tab.title}` : `${tab.closeVerb ?? "关闭"} ${tab.title}`}
                      disabled={isClosing}
                      onClick={(event) => {
                        event.stopPropagation();
                        onClose(tab.id);
                      }}
                    >
                      {isClosing ? <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" /> : <X size={12} />}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
