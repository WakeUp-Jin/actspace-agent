import { useMemo } from "react";
import { RightPanelLauncherList, type RightPanelLauncherItem } from "../right-panel/RightPanelLauncherList";
import { RightPanelTabStrip, type RightPanelTabStripItem } from "../right-panel/RightPanelTabStrip";
import { tabInfo } from "./model/space-selectors";
import { hasNarrowInput } from "./roster/engine-agent";
import { useSpaceModel } from "./model/space-store-registry";
import { FIXED_PANEL_TABS, SESSION_PANEL_KINDS, panelOf, selectSpaceUi, useSpaceView, viewActions, type PanelTabId, type SessionPanelKind } from "./model/view-store";
import { ActivityPanel } from "./panel/ActivityPanel";
import { BoardPanel } from "./panel/BoardPanel";
import { LibraryPanel } from "./panel/LibraryPanel";
import { MembersPanel } from "./panel/MembersPanel";
import { StatsPanel } from "./panel/StatsPanel";
import { PanelEmptyText } from "./panel/panel-gate";
import { PanelKindIcon } from "./panel/panel-kind-icons";
import { PANEL_LABEL } from "./panel/panel-meta";
import { SessionPanelBody } from "./panel/SessionPanelBody";

const RIGHT_PANEL_CLASS = "flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-line bg-surface";
const SCROLL_CLASS = "min-h-0 flex-1 overflow-y-auto px-2.5 pb-[18px] pt-2.5";

const isSessionKind = (id: PanelTabId): id is SessionPanelKind => (SESSION_PANEL_KINDS as readonly string[]).includes(id);

/**
 * Space 的右栏（规范第 10 节）：外壳复用现有右栏的标签栏和启动页。五个固定标签（成员、看板、库、动态、统计）不能关；
 * 会话面板（Review、上下文、子 Agent、文件）可关闭、跟着当前标签的会话走；全部关光时显示四宫格启动页。
 * 每个 Space 的每个标签各记一套（view-store 里按 Space 加标签存）。
 */
export function SpaceRightPanel({ spaceId }: { spaceId: string }) {
  const tabKey = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab);
  const panel = useSpaceView((state) => panelOf(selectSpaceUi(state, spaceId), selectSpaceUi(state, spaceId).activeTab));
  const boardDot = useSpaceView((state) => selectSpaceUi(state, spaceId).boardDot);
  const detail = useSpaceModel(spaceId).detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const sessionId = info?.sessionId ?? null;

  const items = useMemo<RightPanelTabStripItem[]>(() => [
    ...FIXED_PANEL_TABS.map((id): RightPanelTabStripItem => ({
      id, title: PANEL_LABEL[id], label: PANEL_LABEL[id], fixed: true,
      ...(id === "board" && boardDot ? { badge: <span role="img" aria-label="看板有新变化" title="看板有新变化" className="size-1.5 rounded-act-pill bg-info" /> } : {}),
    })),
    ...panel.sessionTabs.map((id): RightPanelTabStripItem => ({ id, title: PANEL_LABEL[id], label: PANEL_LABEL[id] })),
  ], [boardDot, panel.sessionTabs]);

  const launcher: RightPanelLauncherItem[] = SESSION_PANEL_KINDS.filter((kind) => !(kind === "context" && hasNarrowInput(tabKey))).map((kind) => ({
    id: kind,
    label: PANEL_LABEL[kind],
    icon: <PanelKindIcon kind={kind} />,
    onClick: () => viewActions.openSessionPanel(spaceId, tabKey, kind),
  }));

  const active = panel.active;
  let body;
  if (active === "activity") body = <div className={SCROLL_CLASS}><ActivityPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "board") body = <div className={SCROLL_CLASS}><BoardPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "members") body = <div className={SCROLL_CLASS}><MembersPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "library") body = <div className={SCROLL_CLASS}><LibraryPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "stats") body = <div className={SCROLL_CLASS}><StatsPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (isSessionKind(active) && sessionId) body = <SessionPanelBody kind={active} sessionId={sessionId} />;
  // 远程成员第一次调用之前没有会话，没有过程可看；不为打开面板建会话。
  else if (isSessionKind(active) && info && sessionId === null) body = <PanelEmptyText>暂无对话过程</PanelEmptyText>;
  else body = <RightPanelLauncherList label="右侧面板对象" items={launcher} />;

  return (
    <aside className={RIGHT_PANEL_CLASS} aria-label="Space 右栏">
      <RightPanelTabStrip
        label="右侧面板标签"
        emptyTitle="对象"
        items={items}
        activeId={active}
        onSelect={(id) => viewActions.selectPanelTab(spaceId, tabKey, id as PanelTabId)}
        onClose={(id) => isSessionKind(id as PanelTabId) && viewActions.closeSessionPanel(spaceId, tabKey, id as SessionPanelKind)}
      />
      {body}
    </aside>
  );
}

