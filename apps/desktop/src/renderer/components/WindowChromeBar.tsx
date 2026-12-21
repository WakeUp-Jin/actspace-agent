import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ArrowLeft, ArrowRight, PanelLeft, PanelRight } from "lucide-react";
import type { SessionListItem } from "@actspace/shared";
import type { SidebarMode } from "./Sidebar";
import { SessionHoverPreviewCard } from "./SessionHoverPreview";
import type { SessionHoverPreview, SessionPreviewResolver } from "./SessionHoverPreview";
import { SessionViewToggle, type SessionMainView } from "./SessionViewToggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/Tooltip";

const CHROME_TITLE_HOVER_CONTENT_CLASS = "!max-w-[420px] !p-0 !font-normal !leading-normal";

/**
 * 聊天 Workbench 的单行窗口 chrome，参考 Cursor Agent Window 的 `.part.titlebar` 实现。
 *
 * 设计要点（一次性解决过去四轮 sidebar 折叠 bug 的共同根因）：
 *
 *  - 整层 `position: fixed top:0 left:0 right:0`，覆盖在所有 split panes 上方。
 *  - 浮层容器自身 `pointer-events: none` → 不会偷下方三栏 / 内容区的任何点击；
 *    内部三段（chrome-left / chrome-center / chrome-right）再恢复 `pointer-events: auto`。
 *  - Window drag region 唯一保留在 `.chrome-center`，所有按钮显式 `no-drag`，
 *    避免 Electron 在 macOS 上「父级 drag + 浮层 no-drag」的 hit-test bug 抢点击。
 *  - 桌面布局使用与 SplitView 相同的左 / 中 / 右列宽；面板隐藏或进入紧凑布局时退回窗口边缘控制宽度。
 *  - 左列承载 sidebar 收缩与会话历史导航；中间列承载 session title 与主工作区操作；右列只承载对象面板操作。
 *  - chrome bar 自身透明，只绘制统一底部分隔线；下方三栏的背景自然贯顶。
 *
 * 三栏（Sidebar / ConversationView / RightPanel）需要各自顶部留出
 * `var(--window-chrome-strip-height)` 的 `padding-top`，让浮层覆盖到自己顶部时
 * 不挡住实际内容。
 */
export type WindowChromeBarProps = {
  leftMode: SidebarMode;
  rightOpen: boolean;
  title: string;
  leftPaneWidth?: number;
  rightPaneWidth?: number;
  compactLayout?: boolean;
  /** 右侧面板展开到中间栏（「文档」的「展开面板」）。中间栏被面板盖住，标题和中间栏操作退场。 */
  rightExpanded?: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  showRightToggle?: boolean;
  currentSession?: SessionListItem | null;
  getSessionPreview?: SessionPreviewResolver;
  /** 当前主工作区的尾部控件（如 Environment），归属于中间栏。 */
  centerTrailing?: ReactNode;
  /** Chat / Trajectory 主视图切换，仅在会话页显示。 */
  sessionView?: SessionMainView;
  onToggleSessionView?: () => void;
  /** 渲染在右侧折叠按钮左侧的额外控件（如「+ 新建对象」菜单）。 */
  rightLeading?: ReactNode;
  /** 替换中间栏的标题区（如 Space 的标签栏）。里面的可点元素要自己声明 no-drag。 */
  center?: ReactNode;
};

export function WindowChromeBar({
  leftMode,
  rightOpen,
  title,
  leftPaneWidth,
  rightPaneWidth,
  compactLayout = false,
  rightExpanded = false,
  onToggleLeft,
  onToggleRight,
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  showRightToggle = true,
  currentSession,
  getSessionPreview,
  centerTrailing,
  sessionView,
  onToggleSessionView,
  rightLeading,
  center,
}: WindowChromeBarProps) {
  const isLeftHidden = leftMode === "hidden";
  const useDesktopPaneWidths = !compactLayout;
  const style = {
    "--window-chrome-left-column-width":
      useDesktopPaneWidths && !isLeftHidden && leftPaneWidth
        ? `${leftPaneWidth}px`
        : "var(--window-chrome-collapsed-left-width)",
    "--window-chrome-right-column-width":
      useDesktopPaneWidths && rightOpen && rightPaneWidth
        ? `${rightPaneWidth}px`
        : "var(--window-chrome-collapsed-right-width)",
  } as CSSProperties;

  return (
    <div
      className="window-chrome-bar"
      role="presentation"
      style={style}
      data-compact-panel-open={compactLayout && rightOpen ? "true" : undefined}
      data-right-expanded={!compactLayout && rightOpen && rightExpanded ? "true" : undefined}
    >
      <div className="chrome-left">
        <button
          className="chrome-button chrome-toggle-left"
          type="button"
          aria-label={isLeftHidden ? "展开会话侧栏" : "收起会话侧栏"}
          title={isLeftHidden ? "展开侧栏" : "收起侧栏"}
          aria-pressed={!isLeftHidden}
          onClick={onToggleLeft}
        >
          <PanelLeft size={15} />
        </button>
        <div className="chrome-navigation" aria-label="会话导航">
          <button
            className="chrome-button"
            type="button"
            aria-label="后退"
            title="返回"
            disabled={!canGoBack}
            onClick={onGoBack}
          >
            <ArrowLeft size={15} />
          </button>
          <button
            className="chrome-button"
            type="button"
            aria-label="前进"
            title="前进"
            disabled={!canGoForward}
            onClick={onGoForward}
          >
            <ArrowRight size={15} />
          </button>
        </div>
      </div>
      <div className="chrome-center">
        <div className="chrome-center-title">
          {center ?? (
            <>
              {sessionView && onToggleSessionView ? (
                <SessionViewToggle view={sessionView} onToggle={onToggleSessionView} />
              ) : null}
              <ChromeTitle
                title={title}
                currentSession={currentSession ?? null}
                getSessionPreview={getSessionPreview}
              />
            </>
          )}
        </div>
        {centerTrailing ? <div className="chrome-center-actions">{centerTrailing}</div> : null}
      </div>
      <div className="chrome-right">
        <div className="chrome-right-actions">
          {rightLeading}
          {showRightToggle ? (
            <button
              className="chrome-button chrome-toggle-right"
              type="button"
              aria-label={rightOpen ? "关闭面板" : "打开面板"}
              aria-pressed={rightOpen}
              title={rightOpen ? "关闭右侧面板" : "打开右侧面板"}
              onClick={onToggleRight}
            >
              <PanelRight size={15} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ChromeTitle({
  title,
  currentSession,
  getSessionPreview,
}: {
  title: string;
  currentSession: SessionListItem | null;
  getSessionPreview?: SessionPreviewResolver;
}) {
  const [preview, setPreview] = useState<SessionHoverPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const loadingSessionIdRef = useRef<string | null>(null);
  const canShowPreview = Boolean(currentSession && getSessionPreview);

  useEffect(() => {
    setOpen(false);
    setPreview(null);
    setLoading(false);
    loadingSessionIdRef.current = null;
  }, [currentSession?.id]);

  const loadPreview = async () => {
    if (!currentSession || !getSessionPreview) return;
    if (loadingSessionIdRef.current === currentSession.id) return;

    loadingSessionIdRef.current = currentSession.id;
    setLoading(true);
    try {
      setPreview(await getSessionPreview(currentSession));
    } catch (error) {
      console.error("Failed to load current session preview", error);
      setPreview(null);
    } finally {
      loadingSessionIdRef.current = null;
      setLoading(false);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    const resolvedOpen = nextOpen && canShowPreview;
    setOpen(resolvedOpen);
    if (resolvedOpen) {
      void loadPreview();
    }
  };

  if (!canShowPreview || !currentSession) {
    return <h1 className="chrome-title" title={title}>{title}</h1>;
  }

  return (
    // 会话标题是这一页的一级标题（下面每轮的提问、回复是二级、三级）；名字只念标题，不带按钮的「查看会话详情」。
    <h1 className="chrome-title-heading" aria-label={title}>
      <Tooltip delayDuration={250} open={open} onOpenChange={handleOpenChange}>
        <TooltipTrigger asChild>
          <button className="chrome-title chrome-title-trigger" type="button" aria-label={`查看会话详情： ${title}`}>
            {title}
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          sideOffset={10}
          className={CHROME_TITLE_HOVER_CONTENT_CLASS}
          onPointerDown={(event) => event.preventDefault()}
        >
          <SessionHoverPreviewCard
            session={currentSession}
            title={title}
            preview={preview}
            loading={loading}
          />
        </TooltipContent>
      </Tooltip>
    </h1>
  );
}
