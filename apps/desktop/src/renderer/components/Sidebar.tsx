import { memo } from "react";
import { useSessionBrowse } from "../session/SessionBrowseContext";
import { formatAccelerator } from "../shortcuts";
import { Blocks, Grid2x2Plus, Settings, Sparkles, SquarePen } from "lucide-react";
import type { SessionListItem, WorkspaceEntry } from "@actspace/shared";
import { useSessionActions, type NewSessionInput } from "../session/session-actions-context";
import { ErrorBoundary, RenderFailure } from "./ui/ErrorBoundary";
import { PlainButton } from "./ui/PlainButton";
import { SidebarSessions } from "./sidebar/SidebarSessions";
import { RosterEntry } from "./sidebar/RosterEntry";
import { SpaceSidebarSection } from "./space/SpaceSidebarSection";
import { useEvolutionPendingCount } from "./harness-evolution/use-harness-evolution";

export type SidebarMode = "expanded" | "hidden";
/** "space"：某个 Space 的工作台；"roster"：Agent 名册。 */
export type SidebarView = "chat" | "settings" | "extensions" | "evolution" | "space" | "roster";
export type { NewSessionInput } from "../session/session-actions-context";
export type { SessionUiStatusKind } from "./sidebar/session-status";

const EMPTY_WORKSPACES: WorkspaceEntry[] = [];
const SIDEBAR_CLASS =
  "sidebar relative flex h-full min-h-0 min-w-0 flex-col gap-3 bg-sidebar pb-2.5 pl-2.5 pr-2 pt-[var(--window-chrome-strip-height)]";
const SIDEBAR_PRIMARY_ACTIONS_CLASS = "mt-1.5 flex min-w-0 flex-col gap-px p-0";
const SIDEBAR_PRIMARY_ACTION_CLASS =
  "flex min-h-[34px] min-w-0 items-center gap-2.5 rounded-act-md border-0 bg-transparent px-2.5 py-0 text-act-sm font-medium text-text-muted transition-[background,color] duration-(--motion-fast) ease-in-out hover:bg-[var(--act-color-hover-overlay)] hover:text-text-main";
const SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS = "bg-selected font-semibold text-text-main";
const SIDEBAR_PRIMARY_ACTION_LABEL_CLASS = "min-w-0 flex-1 text-left";
const SIDEBAR_PRIMARY_ACTION_SHORTCUT_CLASS = "text-act-xs leading-4 font-medium tracking-[0.02em] text-text-faint";
const SESSION_NAV_CLASS = "sidebar-scrollbar flex min-h-0 min-w-0 flex-1 flex-col gap-3.5 overflow-x-hidden overflow-y-auto pt-1";
const SETTINGS_ENTRY_CLASS =
  "flex min-h-[34px] min-w-0 items-center gap-[9px] rounded-act-md border-0 bg-transparent px-2.5 py-0 text-left text-act-sm font-medium text-text-muted transition-[background,color] duration-(--motion-fast) ease-in-out hover:bg-[var(--act-color-hover-overlay)] hover:text-text-main";

export const Sidebar = memo(function Sidebar({
  sessions,
  workspaces = EMPTY_WORKSPACES,
  activeSessionId,
  mode,
  view,
  busySessionIds,
  sessionStatuses,
  onSelectView,
  onNewSpace,
  activeSpaceId = null,
  onEnterSpace,
}: {
  sessions: SessionListItem[];
  workspaces?: WorkspaceEntry[];
  activeSessionId: string | null;
  mode: SidebarMode;
  view: SidebarView;
  busySessionIds?: Set<string>;
  sessionStatuses?: Record<string, unknown>;
  /** 折叠按钮回调；现由 WorkbenchLayout 通过 WindowChromeBar 调用，Sidebar 内部不直接渲染 chrome row。 */
  onToggleMode?: () => void;
  onSelectView?: (next: SidebarView) => void;
  /** 打开「新建 Space」弹窗。 */
  onNewSpace?: () => void;
  /** 正在看的 Space（没在 Space 里时为空），左栏 Space 列表据此高亮。 */
  activeSpaceId?: string | null;
  /** 点 Space 列表里的一个 Space。 */
  onEnterSpace?: (spaceId: string) => void;
}) {
  // 新建、选择（先切回聊天视图）来自 SessionActionsContext；会话列表自己读其余操作。
  const { onNewSession, onSelectSession } = useSessionActions();
  const browse = useSessionBrowse();
  const evolutionPending = useEvolutionPendingCount();

  if (mode === "hidden") {
    return null;
  }

  const handleNewAgent = (input?: NewSessionInput) => {
    onSelectView?.("chat");
    onNewSession?.(input);
  };

  const handleSelectChatSession = (sessionId: string) => {
    onSelectView?.("chat");
    onSelectSession?.(sessionId);
  };

  // 在 Space 或名册里时，普通会话不显示选中态，免得和 Space 行同时亮着。
  const highlightedSessionId = view === "space" || view === "roster" ? null : activeSessionId;

  return (
    <aside className={SIDEBAR_CLASS}>
      <div className={SIDEBAR_PRIMARY_ACTIONS_CLASS}>
        <div className="relative flex items-center">
          <button
            className={`${SIDEBAR_PRIMARY_ACTION_CLASS} min-w-0 flex-1 ${view === "chat" ? SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS : ""}`}
            type="button"
            onClick={() => handleNewAgent()}
          >
            <SquarePen size={14} />
            <span className={SIDEBAR_PRIMARY_ACTION_LABEL_CLASS}>新建会话</span>
            <span className={SIDEBAR_PRIMARY_ACTION_SHORTCUT_CLASS} aria-hidden="true">{formatAccelerator("CommandOrControl+N")}</span>
          </button>
        </div>
        <PlainButton className={SIDEBAR_PRIMARY_ACTION_CLASS} onClick={() => onNewSpace?.()}>
          <Grid2x2Plus size={14} />
          <span className={SIDEBAR_PRIMARY_ACTION_LABEL_CLASS}>新建 Space</span>
        </PlainButton>
        <RosterEntry
          className={`${SIDEBAR_PRIMARY_ACTION_CLASS} ${view === "roster" ? SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS : ""}`}
          labelClassName={SIDEBAR_PRIMARY_ACTION_LABEL_CLASS}
          countClassName={SIDEBAR_PRIMARY_ACTION_SHORTCUT_CLASS}
          active={view === "roster"}
          onOpen={() => onSelectView?.("roster")}
        />
        <button
          className={`${SIDEBAR_PRIMARY_ACTION_CLASS} ${view === "extensions" ? SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS : ""}`}
          type="button"
          aria-current={view === "extensions" ? "page" : undefined}
          onClick={() => onSelectView?.("extensions")}
        >
          <Blocks size={14} />
          <span className={SIDEBAR_PRIMARY_ACTION_LABEL_CLASS}>扩展</span>
        </button>
        <PlainButton
          className={`${SIDEBAR_PRIMARY_ACTION_CLASS} ${view === "evolution" ? SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS : ""}`}
          aria-current={view === "evolution" ? "page" : undefined}
          onClick={() => onSelectView?.("evolution")}
        >
          <Sparkles size={14} />
          <span className={SIDEBAR_PRIMARY_ACTION_LABEL_CLASS}>Harness 自进化</span>
          {evolutionPending > 0 ? (
            <span className={SIDEBAR_PRIMARY_ACTION_SHORTCUT_CLASS} aria-label={`${evolutionPending} 个待审核`}>{evolutionPending}</span>
          ) : null}
        </PlainButton>
      </div>

      <nav className={SESSION_NAV_CLASS} aria-label="会话">
        {browse?.listLoading && <p role="status" className="px-2 text-act-xs leading-4 text-text-muted">正在加载会话…</p>}
        {browse?.listError && <p role="alert" className="px-2 text-act-xs leading-4 text-text-muted">{browse.listError} <button type="button" onClick={browse.retryList}>重试</button></p>}
        {/* 两个列表各包一层：一个渲染抛错时另一个、上面的入口和「设置」照常可用。 */}
        <ErrorBoundary area="sidebar-spaces" fallback={({ error, retry }) => <RenderFailure className="px-2" message="Space 列表出错了" error={error} onRetry={retry} />}>
          <SpaceSidebarSection activeSpaceId={view === "space" ? activeSpaceId : null} onEnterSpace={(spaceId) => onEnterSpace?.(spaceId)} onNewSpace={() => onNewSpace?.()} />
        </ErrorBoundary>
        <ErrorBoundary area="sidebar-sessions" resetKey={sessions} fallback={({ error, retry }) => <RenderFailure className="px-2" message="会话列表出错了" error={error} onRetry={retry} />}>
          <SidebarSessions
            sessions={sessions}
            workspaces={workspaces}
            activeSessionId={highlightedSessionId}
            busySessionIds={busySessionIds}
            sessionStatuses={sessionStatuses}
            onSelectSession={handleSelectChatSession}
            onNewSession={handleNewAgent}
          />
        </ErrorBoundary>
      </nav>

      <button
        className={`${SETTINGS_ENTRY_CLASS} ${view === "settings" ? SIDEBAR_PRIMARY_ACTION_ACTIVE_CLASS : ""}`}
        type="button"
        onClick={() => onSelectView?.("settings")}
      >
        <Settings size={14} />
        设置
      </button>
    </aside>
  );
});
