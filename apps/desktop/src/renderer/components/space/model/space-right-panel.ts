import { createRightPanelStore, type RightPanelContextValue, type RightPanelStore, type RightPanelTab } from "../../right-panel/RightPanelContext";
import { panelOf, previewPanelId, selectSpaceUi, viewActions, viewResetHooks, viewStore } from "./view-store";
import type { TabKey } from "./space-selectors";

/**
 * Space 每个标签的右栏内容。组件照旧调 `useRightPanel().openTab`，在 Space 里拿到的是当前标签这一套：
 * 打开的东西落到 Space 右栏（选中哪个、开没开记在 view-store），和普通会话的右栏互不相见。
 * Markdown 进「文件」面板（就是文档面板）；图片、文本、某一轮改动各开一个可关的预览标签。
 */

const PREVIEW_KINDS: ReadonlySet<RightPanelTab["kind"]> = new Set(["image", "text", "turnReview"]);

export type PreviewTab = Extract<RightPanelTab, { kind: "image" | "text" | "turnReview" }>;
export const previewTabsOf = (tabs: readonly RightPanelTab[]): PreviewTab[] => tabs.filter((tab): tab is PreviewTab => PREVIEW_KINDS.has(tab.kind));

function createSpaceRightPanel(spaceId: string, tabKey: TabKey): RightPanelStore {
  const base = createRightPanelStore({ draftScope: `space|${spaceId}|${tabKey}|` });
  const panel = () => panelOf(selectSpaceUi(viewStore.getState(), spaceId), tabKey);

  function openTab(tab: RightPanelTab): void {
    const inner = base.getValue();
    switch (tab.kind) {
      case "image":
      case "text":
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
      case "review":
        viewActions.openSessionPanel(spaceId, tabKey, tab.kind);
        break;
      // 后台任务、侧边对话在 Space 右栏没有对应的面板。
      default:
        return;
    }
    viewActions.setPanelOpen(true);
  }

  function closePreview(id: string): void {
    const index = previewTabsOf(base.getValue().tabs).findIndex((tab) => tab.id === id);
    if (index === -1) return;
    base.getValue().closeTab(id);
    const { active, sessionTabs } = panel();
    if (active !== previewPanelId(id)) return;
    const rest = previewTabsOf(base.getValue().tabs);
    const neighbor = rest[index] ?? rest[index - 1];
    viewActions.selectPanelTab(spaceId, tabKey, neighbor ? previewPanelId(neighbor.id) : sessionTabs.at(-1) ?? "members");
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
    closeTab: close,
    requestCloseTab: close,
    setActiveTab,
    openPanel: () => viewActions.setPanelOpen(true),
    closePanel: () => viewActions.setPanelOpen(false),
    togglePanel: () => viewActions.setPanelOpen(!viewStore.getState().panelOpen),
  } satisfies Partial<RightPanelContextValue>;

  let from: RightPanelContextValue | null = null;
  let value: RightPanelContextValue;
  return {
    subscribe: base.subscribe,
    getValue() {
      const next = base.getValue();
      if (next !== from) {
        from = next;
        value = { ...next, ...overrides };
      }
      return value;
    },
  };
}

const panels = new Map<string, RightPanelStore>();
viewResetHooks.add(() => panels.clear());

/** 一个 Space 的一个标签对应的那一套，第一次用到才建，之后一直是同一个。 */
export function spaceRightPanel(spaceId: string, tabKey: TabKey): RightPanelStore {
  const key = `${spaceId}\u0000${tabKey}`;
  let store = panels.get(key);
  if (!store) {
    store = createSpaceRightPanel(spaceId, tabKey);
    panels.set(key, store);
  }
  return store;
}

