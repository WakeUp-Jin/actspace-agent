import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useSessionActions } from "../../session/session-actions-context";
import type { SidebarView } from "../Sidebar";
import { NewSpaceDialog, RosterPage, SpaceNameMenu, SpaceObjectMenu, SpaceRightPanel, SpaceSettingsCrumb, SpaceTabBar, SpaceWorkbench } from "../lazy-pages";
import { firstActiveSpace } from "./model/space-list-store";
import { useSpaceList } from "./model/use-space-list";
import { useSpaceView, viewActions, viewStore } from "./model/view-store";
import { SpaceToastHost } from "./toast/space-toast";
import type { ChannelEntry, SpaceNav } from "./nav/space-nav-context";

const PAGE_CLASS = "h-full min-h-0 pt-[var(--window-chrome-strip-height)]";

export type SpaceShell = {
  /** 当前是不是 Space 工作台，以及它在看的 Space（没有就是 null，外壳会自己回落）。 */
  readonly isSpace: boolean;
  readonly spaceId: string | null;
  readonly nav: SpaceNav;
  /** Space 工作台、名册页的中栏；别的页面是 null。 */
  readonly mainContent: ReactNode;
  readonly chromeTitle: string | null;
  readonly hasRightPanel: boolean;
  readonly rightPanel: ReactNode;
  readonly chromeCenter: ReactNode;
  readonly chromeCenterTrailing: ReactNode;
  readonly chromeRightLeading: ReactNode;
  /** 自进化页要不要一开始就筛到某个 Agent（从名册详情进来时）。 */
  readonly evolutionAgentId: string | undefined;
  readonly sidebarProps: { readonly activeSpaceId: string | null; readonly onEnterSpace: (spaceId: string) => void; readonly onNewSpace: () => void };
  readonly selectView: (next: SidebarView) => void;
  /** 全局的 toast 和「新建 Space」弹窗。 */
  readonly overlays: ReactNode;
};

/**
 * Space 和名册在外壳里的接线：导航、标题栏的几块、右栏、全局弹窗。
 * WorkbenchLayout 只拿这些结果拼页面，不关心 Space 内部。
 */
export function useSpaceShell({ view, setView, isCompactLayout, onNavigated, setPanelOpen, openChannelSettings: onOpenChannelSettings, openHostSettings: onOpenHostSettings }: {
  view: SidebarView;
  setView: Dispatch<SetStateAction<SidebarView>>;
  isCompactLayout: boolean;
  /** 导航后收起窄窗口的左栏抽屉。 */
  onNavigated: () => void;
  setPanelOpen: (open: boolean) => void;
  /** 打开全局设置的「渠道」页：设置是外壳的整页，由外壳切。 */
  openChannelSettings: (entry?: ChannelEntry) => void;
  /** 打开全局设置的「Agent 服务器」页，带 hostId 时展开这台服务器。 */
  openHostSettings: (hostId?: string) => void;
}): SpaceShell {
  const { onNewSession, onSelectSession } = useSessionActions();
  const isSpace = view === "space";
  useLayoutEffect(() => isSpace ? viewStore.leaveWorkbench : undefined, [isSpace]);
  const storeSpaceId = useSpaceView((state) => state.spaceId);
  const screen = useSpaceView((state) => state.screen);
  const panelOpen = useSpaceView((state) => state.panelOpen);
  const spaces = useSpaceList();
  const [newSpaceOpen, setNewSpaceOpen] = useState(false);
  const [rosterAgentId, setRosterAgentId] = useState<string | null>(null);
  const [evolutionAgentId, setEvolutionAgentId] = useState<string | undefined>(undefined);

  // 外壳回调常常换引用：经 ref 取最新的，导航函数自己保持稳定。
  const latest = useRef({ isCompactLayout, onNavigated, onNewSession, onSelectSession, setPanelOpen, onOpenChannelSettings, onOpenHostSettings });
  latest.current = { isCompactLayout, onNavigated, onNewSession, onSelectSession, setPanelOpen, onOpenChannelSettings, onOpenHostSettings };

  const openSpace = useCallback((spaceId: string, agentId?: string) => {
    // 浮层先收起，避免进入 Space 时挡住会话或把未展示的看板标成已读。
    if (latest.current.isCompactLayout) latest.current.setPanelOpen(false);
    viewActions.openSpace(spaceId, agentId);
    setView("space");
    latest.current.onNavigated();
  }, [setView]);
  const openRoster = useCallback((agentId?: string) => {
    setRosterAgentId(agentId ?? null);
    setView("roster");
    latest.current.onNavigated();
  }, [setView]);
  const openNewSpace = useCallback(() => setNewSpaceOpen(true), []);
  const openChannelSettings = useCallback((entry?: ChannelEntry) => latest.current.onOpenChannelSettings(entry), []);
  const openHostSettings = useCallback((hostId?: string) => latest.current.onOpenHostSettings(hostId), []);
  const nav = useMemo<SpaceNav>(() => ({ openSpace, openRoster, openNewSpace, openChannelSettings, openHostSettings }), [openSpace, openRoster, openNewSpace, openChannelSettings, openHostSettings]);

  const selectView = useCallback((next: SidebarView) => {
    if (next === "roster") { openRoster(); return; }
    if (next === "evolution") setEvolutionAgentId(undefined);
    setView(next);
    latest.current.onNavigated();
    if (next === "space" && latest.current.isCompactLayout) latest.current.setPanelOpen(false);
  }, [openRoster, setView]);

  // 进了 Space 页却没有在看的 Space（刚删完、第一次进）：去第一个没归档的 Space，没有就去名册。
  const spaceId = isSpace ? storeSpaceId : null;
  useEffect(() => {
    if (!isSpace || storeSpaceId) return;
    if (spaces.status === "loading") return;
    const next = spaces.status === "ready" ? firstActiveSpace(spaces.spaces) : undefined;
    if (next) viewActions.openSpace(next.id);
    else openRoster();
  }, [isSpace, storeSpaceId, spaces, openRoster]);

  const openEvolution = useCallback((agentId: string) => {
    setEvolutionAgentId(agentId);
    setView("evolution");
  }, [setView]);
  const openSession = useCallback((sessionId: string) => {
    setView("chat");
    latest.current.onSelectSession?.(sessionId);
  }, [setView]);
  const newSessionFor = useCallback((agentId: string | null) => {
    setView("chat");
    latest.current.onNewSession?.(agentId ? { agentId } : undefined);
  }, [setView]);

  let mainContent: ReactNode = null;
  if (isSpace && spaceId) {
    mainContent = <Suspense fallback={null}><SpaceWorkbench spaceId={spaceId} /></Suspense>;
  } else if (view === "roster") {
    mainContent = (
      <div className={PAGE_CLASS}>
        <Suspense fallback={null}>
          <RosterPage
            agentId={rosterAgentId}
            onSelectAgent={setRosterAgentId}
            onNewSession={newSessionFor}
            onOpenSession={openSession}
            onOpenSpace={openSpace}
            onOpenEvolution={openEvolution}
          />
        </Suspense>
      </div>
    );
  }

  const inChat = isSpace && spaceId !== null && screen === "chat";
  const inSettings = isSpace && spaceId !== null && screen === "settings";
  const hasRightPanel = inChat;
  const rightPanel = spaceId ? <Suspense fallback={null}><SpaceRightPanel spaceId={spaceId} compact={isCompactLayout} /></Suspense> : null;
  const chromeTitle = view === "roster" ? "Agent 名册" : isSpace ? (screen === "settings" ? "Space 设置" : "Space") : null;

  const overlays = (
    <>
      <SpaceToastHost />
      {newSpaceOpen ? (
        <Suspense fallback={null}>
          <NewSpaceDialog open={newSpaceOpen} onOpenChange={setNewSpaceOpen} onCreated={(id) => openSpace(id)} />
        </Suspense>
      ) : null}
    </>
  );

  return {
    isSpace,
    spaceId,
    nav,
    mainContent,
    chromeTitle,
    hasRightPanel,
    rightPanel,
    chromeCenter: inChat && spaceId
      ? <Suspense fallback={null}><SpaceTabBar spaceId={spaceId} /></Suspense>
      : inSettings && spaceId ? <Suspense fallback={null}><SpaceSettingsCrumb spaceId={spaceId} /></Suspense> : undefined,
    chromeCenterTrailing: inChat && spaceId ? <Suspense fallback={null}><SpaceNameMenu spaceId={spaceId} /></Suspense> : undefined,
    chromeRightLeading: inChat && spaceId && panelOpen ? <Suspense fallback={null}><SpaceObjectMenu spaceId={spaceId} /></Suspense> : undefined,
    evolutionAgentId,
    sidebarProps: { activeSpaceId: spaceId, onEnterSpace: openSpace, onNewSpace: openNewSpace },
    selectView,
    overlays,
  };
}
