import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { ClientSessionStore } from "@actspace/client/sessions";
import { RightPanelLauncherList, type RightPanelLauncherItem } from "../right-panel/RightPanelLauncherList";
import { RightPanelTabStrip, type RightPanelTabStripItem } from "../right-panel/RightPanelTabStrip";
import { DocsLeaveDialog } from "../right-panel/docs/DocsLeaveDialog";
import { PreviewTabBody } from "../right-panel/PreviewTabBody";
import { useFileFreshness } from "../right-panel/useFileFreshness";
import { WorkspaceOperationBar } from "../right-panel/WorkspaceOperationBar";
import { useSideChatRuntime } from "../right-panel/side-chat/side-chat-runtime";
import { useChatSessionRecord } from "../../session/session-store";
import { localExecutionRoot } from "../../target/run-target";
import { useRunTargetContext } from "../../target/run-target-context";
import { ErrorBoundary, RenderFailure } from "../ui/ErrorBoundary";
import { previewLabels } from "./model/preview-labels";
import { previewTabsOf, spaceRightPanel, type PreviewTab } from "./model/space-right-panel";
import { tabInfo, type TabKey } from "./model/space-selectors";
import { useSpaceModel } from "./model/space-store-registry";
import { activePanelOf, isPreviewPanelId, isSpacePanel, panelOf, previewPanelId, selectSpaceUi, useSpaceView, viewActions, type PanelTabId, type SessionPanelKind } from "./model/view-store";
import { ActivityPanel } from "./panel/ActivityPanel";
import { BoardPanel } from "./panel/BoardPanel";
import { InstructionsPanel } from "./panel/InstructionsPanel";
import { LibraryPanel } from "./panel/LibraryPanel";
import { MembersPanel } from "./panel/MembersPanel";
import { StatsPanel } from "./panel/StatsPanel";
import { PanelEmptyText } from "./panel/panel-gate";
import { PanelKindIcon } from "./panel/panel-kind-icons";
import { PANEL_LABEL, addablePanels, openAddablePanel } from "./panel/panel-meta";
import { SessionPanelBody } from "./panel/SessionPanelBody";
import { SpaceFileScope } from "./session/SpaceFileScope";

const RIGHT_PANEL_CLASS = "flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-line bg-surface";
const SCROLL_CLASS = "min-h-0 flex-1 overflow-y-auto px-2.5 pb-[18px] pt-2.5";

/**
 * Space 的右栏（规范第 10 节）：外壳复用现有右栏的标签栏和启动页，有哪些面板由 Space 自己定。
 * 成员、看板、库、动态、统计、指令默认打开，各个 Space 单独保存常用布局；会话面板（上下文、子 Agent、文件）和预览
 * 跟着当前标签的会话走，每个 Space 的每个标签各记一套。标签都能关，全部关光时显示启动页。
 */
export function SpaceRightPanel({ spaceId, compact = false }: { spaceId: string; compact?: boolean }) {
  const runtime = useSideChatRuntime();
  const tabKey = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab);
  const panel = useSpaceView((state) => panelOf(selectSpaceUi(state, spaceId), tabKey));
  const active = useSpaceView((state) => activePanelOf(selectSpaceUi(state, spaceId), tabKey));
  const spacePanels = useSpaceView((state) => selectSpaceUi(state, spaceId).layout.visible);
  const boardDot = useSpaceView((state) => selectSpaceUi(state, spaceId).boardDot);
  const detail = useSpaceModel(spaceId).detail;
  const info = detail ? tabInfo(detail, tabKey) : null;
  const sessionId = info?.sessionId ?? null;
  const store = spaceRightPanel(spaceId, tabKey);
  const opened = useSyncExternalStore(store.subscribe, store.getValue, store.getValue);
  const previews = useMemo(() => previewTabsOf(opened.tabs), [opened.tabs]);
  const labels = useMemo(() => previewLabels(previews), [previews]);
  const { temporaryPreviewId, keepPreview } = opened;

  const items = useMemo<RightPanelTabStripItem[]>(() => [
    ...[...spacePanels, ...panel.temporary].map((id): RightPanelTabStripItem => ({
      id, title: PANEL_LABEL[id], label: PANEL_LABEL[id], floatingClose: true,
      ...(panel.temporary.includes(id) ? { onKeep: () => viewActions.keepSpacePanel(spaceId, id) } : { reorderable: true, closeVerb: "隐藏" }),
      ...(id === "board" && boardDot ? { badge: <span role="img" aria-label="看板有新变化" title="看板有新变化" className="size-1.5 rounded-act-pill bg-info" /> } : {}),
    })),
    ...panel.sessionTabs.map((id): RightPanelTabStripItem => ({ id, title: PANEL_LABEL[id], label: PANEL_LABEL[id] })),
    ...previews.map((tab, index): RightPanelTabStripItem => ({
      id: previewPanelId(tab.id), title: tab.title + labels[index].labelSuffix, ...labels[index],
      ...(temporaryPreviewId === tab.id ? { onKeep: () => keepPreview(tab.id) } : {}),
    })),
  ], [boardDot, spaceId, spacePanels, panel.temporary, panel.sessionTabs, previews, labels, temporaryPreviewId, keepPreview]);

  const launcher: RightPanelLauncherItem[] = addablePanels(tabKey).map((kind) => ({
    id: kind,
    label: PANEL_LABEL[kind],
    icon: <PanelKindIcon kind={kind} />,
    onClick: () => openAddablePanel(spaceId, tabKey, kind),
  }));

  const preview = active && isPreviewPanelId(active) ? previews.find((tab) => previewPanelId(tab.id) === active) : undefined;
  const sessionKind = active === "context" || active === "subagents" || active === "files" ? active : null;
  let body;
  if (preview && sessionId) body = <SpacePreview tab={preview} />;
  else if (active === "activity") body = <div className={SCROLL_CLASS}><ActivityPanel spaceId={spaceId} tabKey={tabKey} compact={compact} /></div>;
  else if (active === "board") body = <div className={SCROLL_CLASS}><BoardPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "members") body = <div className={SCROLL_CLASS}><MembersPanel spaceId={spaceId} tabKey={tabKey} compact={compact} /></div>;
  else if (active === "library") body = <div className={SCROLL_CLASS}><LibraryPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  else if (active === "stats") body = <div className={SCROLL_CLASS}><StatsPanel spaceId={spaceId} tabKey={tabKey} /></div>;
  // 指令是一个撑满面板的编辑器，自己滚动。
  else if (active === "instructions") body = <InstructionsPanel spaceId={spaceId} tabKey={tabKey} />;
  else if (sessionKind && sessionId) body = <SessionPanelBody kind={sessionKind} sessionId={sessionId} />;
  // 远程成员第一次调用之前没有会话，没有过程可看；不为打开面板建会话。
  else if (sessionKind && info && sessionId === null) body = <PanelEmptyText>暂无对话过程</PanelEmptyText>;
  else body = <RightPanelLauncherList label="可添加的面板" items={launcher} />;

  const select = (id: string) => {
    if (isPreviewPanelId(id)) opened.setActiveTab(id.slice(previewPanelId("").length));
    else viewActions.selectPanelTab(spaceId, tabKey, id as PanelTabId);
  };
  const close = (id: string) => {
    if (isPreviewPanelId(id)) opened.requestCloseTab(id.slice(previewPanelId("").length));
    else if (id === "files") opened.requestCloseTab("docs");
    else if (isSpacePanel(id)) viewActions.closeSpacePanel(spaceId, id);
    else viewActions.closeSessionPanel(spaceId, tabKey, id as SessionPanelKind);
  };
  // 一个标签的内容渲染出错时，标签条和对话区照常可用。
  const content = (
    <ErrorBoundary
      area="right-panel"
      resetKey={`${tabKey}\u0000${active}`}
      fallback={({ error, retry }) => <RenderFailure className="p-4" message="面板出错了" error={error} onRetry={retry} />}
    >
      {body}
    </ErrorBoundary>
  );

  return (
    <aside className={RIGHT_PANEL_CLASS} aria-label="Space 右栏">
      <RightPanelTabStrip
        key={`${spaceId}\u0000${tabKey}`}
        label="右侧面板标签"
        onReorder={(from, to) => {
          if (isSpacePanel(from) && isSpacePanel(to)) viewActions.reorderSpacePanel(spaceId, from, to);
        }}
        emptyTitle="面板"
        items={items}
        activeId={active}
        onSelect={select}
        onClose={close}
      />
      {sessionId && runtime ? (
        <SpaceRightScope spaceId={spaceId} tabKey={tabKey} sessionId={sessionId} sessionStore={runtime.sessionStore}>
          {content}
        </SpaceRightScope>
      ) : content}
    </aside>
  );
}

/** 右栏内容和对话区用同一套：这个标签的会话、执行根，外加未保存草稿的离开确认。 */
function SpaceRightScope({ sessionStore, children, ...scope }: {
  spaceId: string;
  tabKey: TabKey;
  sessionId: string;
  sessionStore: ClientSessionStore;
  children: ReactNode;
}) {
  const { sessionRecord } = useChatSessionRecord(sessionStore, scope.sessionId, undefined);
  return (
    <SpaceFileScope {...scope} record={sessionRecord} messages={sessionRecord?.messageBlocks}>
      {children}
      <SpaceLeaveDialog />
    </SpaceFileScope>
  );
}

function SpaceLeaveDialog() {
  return <DocsLeaveDialog workspaceRoot={localExecutionRoot(useRunTargetContext().target)} />;
}

function SpacePreview({ tab }: { tab: PreviewTab }) {
  const workspaceRoot = localExecutionRoot(useRunTargetContext().target);
  useFileFreshness({ workspaceRoot });
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {tab.kind !== "turnReview" && tab.relativePath ? <WorkspaceOperationBar activeTab={tab} workspaceRoot={workspaceRoot} /> : null}
      <PreviewTabBody key={tab.id} tab={tab} />
    </div>
  );
}
