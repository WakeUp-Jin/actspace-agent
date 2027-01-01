import { createRightPanelStore, type RightPanelContextValue, type RightPanelStore, type RightPanelTab } from "../../right-panel/RightPanelContext";
import { previewPanelId, viewActions, viewResetHooks, viewStore } from "./view-store";
import type { TabKey } from "./space-selectors";

/**
 * Space 每个标签的右栏内容。组件照旧调 `useRightPanel().openTab`，在 Space 里拿到的是当前标签这一套：
 * 打开的东西落到 Space 右栏（选中哪个、开没开记在 view-store），和普通会话的右栏互不相见。
 * Markdown 进「文件」面板（就是文档面板）；图片和文本共用一个临时预览，保留的预览和某一轮改动各自独立。
 */

const PREVIEW_KINDS: ReadonlySet<RightPanelTab["kind"]> = new Set(["image", "text", "turnReview"]);

export type PreviewTab = Extract<RightPanelTab, { kind: "image" | "text" | "turnReview" }>;
export const previewTabsOf = (tabs: readonly RightPanelTab[]): PreviewTab[] => tabs.filter((tab): tab is PreviewTab => PREVIEW_KINDS.has(tab.kind));

type SpacePanelValue = RightPanelContextValue & {
  beginFileOpen: NonNullable<RightPanelContextValue["beginFileOpen"]>;
  temporaryPreviewId: string | null;
  keepPreview: (id: string) => void;
};
type SpacePanelStore = Pick<RightPanelStore, "subscribe"> & { getValue: () => SpacePanelValue };
type FileRequest = { source: string; keep: boolean; id?: string };

function createSpaceRightPanel(spaceId: string, tabKey: TabKey): SpacePanelStore {
  const base = createRightPanelStore({ draftScope: `space|${spaceId}|${tabKey}|` });

  let temporaryPreviewId: string | null = null;
  let latest: FileRequest | null = null;
  const listeners = new Set<() => void>();

  function keepPreview(id: string): void {
    if (temporaryPreviewId !== id) return;
    temporaryPreviewId = null;
    from = null;
    for (const listener of [...listeners]) listener();
  }

  /** 每个成员的预览按点击先后排序。双击时即使第一次还在读文件，也只发一次请求。 */
  function beginFileOpen(source: string, keep: boolean) {
    if (keep && latest?.source === source) {
      latest.keep = true;
      if (latest.id) keepPreview(latest.id);
      return null;
    }
    const request: FileRequest = { source, keep };
    const navigation = viewStore.getPanelNavigation();
    latest = request;
    return (tab: RightPanelTab, backgroundOnly = false) => {
      request.id = tab.id;
      if (!backgroundOnly && latest === request && navigation === viewStore.getPanelNavigation()) showTab(tab, request.keep);
      else if (request.keep && (tab.kind === "image" || tab.kind === "text")) {
        // 较慢的已保留项只补到后台，不能盖住刚点的文件或覆盖更新的内容。
        if (base.getValue().tabs.some((item) => item.id === tab.id)) keepPreview(tab.id);
        else base.putPreview(tab, { background: true });
      }
    };
  }

  function openTab(tab: RightPanelTab): void {
    latest = null;
    showTab(tab, false);
  }

  function showTab(tab: RightPanelTab, keep: boolean): void {
    const inner = base.getValue();
    switch (tab.kind) {
      case "image":
      case "text": {
        const exists = inner.tabs.some((item) => item.id === tab.id);
        const replaceId = exists ? null : temporaryPreviewId;
        if (!exists || temporaryPreviewId === tab.id) temporaryPreviewId = keep ? null : tab.id;
        base.putPreview(tab, replaceId ? { replaceId } : undefined);
        viewActions.selectPanelTab(spaceId, tabKey, previewPanelId(tab.id));
        // 先切过去再移除旧记录，避免临时选中历史面板、误清未读提示。
        if (replaceId) viewActions.closeSessionPanel(spaceId, tabKey, previewPanelId(replaceId));
        break;
      }
      case "turnReview":
        inner.openTab(tab);
        viewActions.selectPanelTab(spaceId, tabKey, previewPanelId(tab.id));
        break;
      case "docs":
        inner.openTab(tab);
        viewActions.openSessionPanel(spaceId, tabKey, "files");
        break;
      case "subagents":
        inner.openTab(tab);
        viewActions.openSessionPanel(spaceId, tabKey, "subagents");
        break;
      case "context":
        viewActions.openSessionPanel(spaceId, tabKey, "context");
        break;
      // 改动、后台任务、侧边对话在 Space 右栏没有对应的面板。
      default:
        return;
    }
    viewActions.setPanelOpen(true);
  }

  function closePreview(id: string): void {
    const index = previewTabsOf(base.getValue().tabs).findIndex((tab) => tab.id === id);
    if (index === -1) return;
    if (temporaryPreviewId === id) temporaryPreviewId = null;
    if (latest?.id === id) latest = null;
    base.getValue().closeTab(id);
    const rest = previewTabsOf(base.getValue().tabs);
    const neighbor = rest[index] ?? rest[index - 1];
    viewActions.closeSessionPanel(spaceId, tabKey, previewPanelId(id), neighbor ? previewPanelId(neighbor.id) : undefined);
  }

  /** 关「文件」面板：有未保存草稿先问。 */
  function closeDocs(): void {
    base.getValue().requestDocsLeave(() => {
      base.getValue().setDocsDoc(null);
      base.getValue().requestCloseTab("docs");
      viewActions.closeSessionPanel(spaceId, tabKey, "files");
    });
  }

  function setActiveTab(id: string): void {
    base.getValue().setActiveTab(id);
    viewActions.selectPanelTab(spaceId, tabKey, previewPanelId(id));
    viewActions.setPanelOpen(true);
  }

  const close = (id: string) => (id === "docs" ? closeDocs() : closePreview(id));
  const overrides = {
    openTab,
    beginFileOpen,
    closeTab: close,
    requestCloseTab: close,
    setActiveTab,
    openPanel: () => viewActions.setPanelOpen(true),
    closePanel: () => viewActions.setPanelOpen(false),
    togglePanel: () => viewActions.setPanelOpen(!viewStore.getState().panelOpen),
  } satisfies Partial<RightPanelContextValue>;

  let from: RightPanelContextValue | null = null;
  let value: SpacePanelValue;
  return {
    subscribe(listener) {
      listeners.add(listener);
      const unsubscribe = base.subscribe(listener);
      return () => { listeners.delete(listener); unsubscribe(); };
    },
    getValue() {
      const next = base.getValue();
      if (next !== from) {
        from = next;
        value = { ...next, ...overrides, temporaryPreviewId, keepPreview };
      }
      return value;
    },
  };
}

const panels = new Map<string, SpacePanelStore>();
viewResetHooks.add(() => panels.clear());

/** 一个 Space 的一个标签对应的那一套，第一次用到才建，之后一直是同一个。 */
export function spaceRightPanel(spaceId: string, tabKey: TabKey): SpacePanelStore {
  const key = `${spaceId}\u0000${tabKey}`;
  let store = panels.get(key);
  if (!store) {
    store = createSpaceRightPanel(spaceId, tabKey);
    panels.set(key, store);
  }
  return store;
}

