import { useSyncExternalStore } from "react";
import { COORD_TAB, type TabKey } from "./space-selectors";

/**
 * Space 工作台的界面状态（只在这个窗口、这次打开里有效）：在看哪个 Space、哪个标签、开了哪些成员标签、
 * 每个标签各自的右栏状态、跳转后的高亮、看板蓝点。后端的数据在 space-store 里，这里不放。
 */

/** Space 自己的面板，默认全部打开。开着哪些由用户决定，所有 Space 共用一份，记在本机。 */
export const SPACE_PANELS = ["members", "board", "library", "activity", "stats", "instructions"] as const;
export type SpacePanel = (typeof SPACE_PANELS)[number];
/** 跟着当前标签那条会话走的面板。「子 Agent」「文件」只由对话里的卡片和文件名打开。 */
export type SessionPanelKind = "context" | "subagents" | "files";
export type PanelTabId = SpacePanel | SessionPanelKind;
export const isSpacePanel = (id: string): id is SpacePanel => (SPACE_PANELS as readonly string[]).includes(id);
/** 点文件打开的预览标签（图片、文本、某一轮改动）；内容在 `space-right-panel.ts` 的那一套右栏状态里。 */
export type PreviewPanelId = `preview:${string}`;
export const previewPanelId = (tabId: string): PreviewPanelId => `preview:${tabId}`;
export const isPreviewPanelId = (id: string): id is PreviewPanelId => id.startsWith("preview:");

export type TabPanelState = {
  /** 打开着的会话面板；Space 自己的面板在 `SpaceViewState.spacePanels`。 */
  readonly sessionTabs: readonly SessionPanelKind[];
  /** 最后选中的面板，可能已经被关掉；实际显示哪个用 `activePanelOf`。 */
  readonly active: PanelTabId | PreviewPanelId;
  /** 动态的「只看」：tab key 列表，空 = 不过滤。 */
  readonly feedFilter: readonly TabKey[];
};

export type Highlight = { readonly kind: "task" | "notice" | "message"; readonly id: string; readonly nonce: number };

export type SettingsSection = "basic" | "subscriptions" | "members" | "danger";
export type SettingsTarget =
  | { readonly kind: "subscription"; readonly id: string }
  | { readonly kind: "new-subscription"; readonly proposalId?: string }
  | null;

export type SpaceUi = {
  /** 打开着的成员标签（agentId，按打开顺序）；协调 Agent 固定在最左，不在里面。 */
  readonly openTabs: readonly TabKey[];
  readonly activeTab: TabKey;
  readonly panels: Readonly<Record<TabKey, TabPanelState>>;
  readonly highlight: Highlight | null;
  readonly boardDot: boolean;
};

export type SpaceViewState = {
  readonly spaceId: string | null;
  readonly screen: "chat" | "settings";
  readonly settingsSection: SettingsSection;
  readonly settingsTarget: SettingsTarget;
  readonly panelOpen: boolean;
  /** 右栏里开着的 Space 面板，按显示顺序。 */
  readonly spacePanels: readonly SpacePanel[];
  readonly spaces: Readonly<Record<string, SpaceUi>>;
};

export const SPACE_PANELS_STORAGE_KEY = "actspace.space.panels.v2";
/** v1 存的时候还没有「指令」面板：它不在里面不表示用户关过它。 */
const SPACE_PANELS_STORAGE_KEY_V1 = "actspace.space.panels.v1";

function loadSpacePanels(): readonly SpacePanel[] {
  try {
    const read = (key: string): readonly SpacePanel[] | null => {
      const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
      return Array.isArray(stored) ? [...new Set(stored.filter(isSpacePanel))] : null;
    };
    const old = read(SPACE_PANELS_STORAGE_KEY_V1);
    return read(SPACE_PANELS_STORAGE_KEY) ?? (old ? [...old.filter((id) => id !== "instructions"), "instructions"] : SPACE_PANELS);
  } catch {
    return SPACE_PANELS;
  }
}

function saveSpacePanels(panels: readonly SpacePanel[]): void {
  try {
    window.localStorage.setItem(SPACE_PANELS_STORAGE_KEY, JSON.stringify(panels));
  } catch {
    // 存不下时只在这次打开里有效。
  }
}

const initial: SpaceViewState = { spaceId: null, screen: "chat", settingsSection: "basic", settingsTarget: null, panelOpen: true, spacePanels: SPACE_PANELS, spaces: {} };
let state: SpaceViewState = { ...initial, spacePanels: loadSpacePanels() };
const listeners = new Set<() => void>();
/** 跟着界面状态一起清掉的东西（每个标签的右栏内容）。 */
export const viewResetHooks = new Set<() => void>();
let nonce = 0;

function set(next: SpaceViewState): void {
  if (next === state) return;
  if (next.spacePanels !== state.spacePanels) saveSpacePanels(next.spacePanels);
  state = next;
  for (const listener of listeners) listener();
}

export const viewStore = {
  getState: (): SpaceViewState => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** 测试用。 */
  reset(): void { state = { ...initial, spacePanels: loadSpacePanels() }; nonce = 0; for (const hook of viewResetHooks) hook(); for (const listener of listeners) listener(); },
};

export function useSpaceView<T>(select: (state: SpaceViewState) => T): T {
  return useSyncExternalStore(viewStore.subscribe, () => select(state), () => select(initial));
}

const freshPanel = (filter: readonly TabKey[]): TabPanelState => ({ sessionTabs: [], active: "members", feedFilter: filter });
const freshSpace = (): SpaceUi => ({ openTabs: [], activeTab: COORD_TAB, panels: {}, highlight: null, boardDot: false });
const EMPTY_UI: SpaceUi = freshSpace();
const spaceOf = (s: SpaceViewState, spaceId: string): SpaceUi => s.spaces[spaceId] ?? EMPTY_UI;

function withSpace(s: SpaceViewState, spaceId: string, update: (ui: SpaceUi) => SpaceUi): SpaceViewState {
  const current = spaceOf(s, spaceId);
  const next = update(current);
  return next === current && s.spaces[spaceId] ? s : { ...s, spaces: { ...s.spaces, [spaceId]: next } };
}

/** 一个标签的右栏状态：第一次用到才建；成员标签默认只看这个成员（规范 10）。 */
const defaultPanels = new Map<TabKey, TabPanelState>();
export function panelOf(ui: SpaceUi, tab: TabKey): TabPanelState {
  const own = ui.panels[tab];
  if (own) return own;
  // 默认状态按标签缓存同一个对象：它会被 useSyncExternalStore 的选择器返回，每次新建会让快照不稳定而死循环。
  let fresh = defaultPanels.get(tab);
  if (!fresh) { fresh = freshPanel(tab === COORD_TAB ? [] : [tab]); defaultPanels.set(tab, fresh); }
  return fresh;
}

/** 一个标签的右栏现在显示哪个面板：选中的已经关掉时换成第一个开着的，全关了是 null（启动页）。 */
export function activePanelOf(s: SpaceViewState, ui: SpaceUi, tab: TabKey): PanelTabId | PreviewPanelId | null {
  const { active, sessionTabs } = panelOf(ui, tab);
  if (!isSpacePanel(active) || s.spacePanels.includes(active)) return active;
  return s.spacePanels[0] ?? sessionTabs.at(-1) ?? null;
}

const withSpacePanel = (s: SpaceViewState, id: SpacePanel): SpaceViewState =>
  s.spacePanels.includes(id) ? s : { ...s, spacePanels: [...s.spacePanels, id] };

function withPanel(ui: SpaceUi, tab: TabKey, update: (panel: TabPanelState) => TabPanelState): SpaceUi {
  const current = panelOf(ui, tab);
  const next = update(current);
  return next === current && ui.panels[tab] ? ui : { ...ui, panels: { ...ui.panels, [tab]: next } };
}

export const viewActions = {
  /** 进某个 Space 的对话页；`tab` 给了就同时打开并切到那个标签。 */
  openSpace(spaceId: string, tab?: TabKey): void {
    let next: SpaceViewState = { ...state, spaceId, screen: "chat", settingsTarget: null };
    next = withSpace(next, spaceId, (ui) => {
      if (!tab || tab === COORD_TAB) return tab === COORD_TAB ? { ...ui, activeTab: COORD_TAB } : ui;
      return { ...ui, openTabs: ui.openTabs.includes(tab) ? ui.openTabs : [...ui.openTabs, tab], activeTab: tab };
    });
    set(next);
  },
  leaveSpace(): void {
    set({ ...state, spaceId: null, screen: "chat", settingsTarget: null });
  },
  /** 点成员面板的行、头像引用、动态里的行、托盘「查看」：打开并切过去。 */
  openTab(spaceId: string, tab: TabKey): void {
    set(withSpace({ ...state, screen: "chat" }, spaceId, (ui) => tab === COORD_TAB
      ? { ...ui, activeTab: COORD_TAB }
      : { ...ui, openTabs: ui.openTabs.includes(tab) ? ui.openTabs : [...ui.openTabs, tab], activeTab: tab }));
  },
  /** 有人给它发消息或它被拉进来：开在最后，不切走用户正在看的标签。 */
  ensureTabOpen(spaceId: string, tab: TabKey): void {
    if (tab === COORD_TAB) return;
    set(withSpace(state, spaceId, (ui) => (ui.openTabs.includes(tab) ? ui : { ...ui, openTabs: [...ui.openTabs, tab] })));
  },
  activateTab(spaceId: string, tab: TabKey): void {
    set(withSpace({ ...state, screen: "chat" }, spaceId, (ui) => (ui.activeTab === tab ? ui : { ...ui, activeTab: tab })));
  },
  closeTab(spaceId: string, tab: TabKey): void {
    if (tab === COORD_TAB) return;
    set(withSpace(state, spaceId, (ui) => ui.openTabs.includes(tab)
      ? { ...ui, openTabs: ui.openTabs.filter((key) => key !== tab), activeTab: ui.activeTab === tab ? COORD_TAB : ui.activeTab }
      : ui));
  },
  closeOtherTabs(spaceId: string, keep: TabKey): void {
    set(withSpace(state, spaceId, (ui) => ({ ...ui, openTabs: ui.openTabs.filter((key) => key === keep), activeTab: ui.activeTab === COORD_TAB || ui.activeTab === keep ? ui.activeTab : keep })));
  },
  /** 名字菜单的「指令」：展开右栏，当前标签的右栏切到「指令」（关掉过就加回来）。 */
  showInstructions(spaceId: string): void {
    set(withSpace({ ...withSpacePanel(state, "instructions"), screen: "chat", panelOpen: true }, spaceId, (ui) => withPanel(ui, ui.activeTab, (panel) => (panel.active === "instructions" ? panel : { ...panel, active: "instructions" }))));
  },
  setPanelOpen(open: boolean): void {
    set(state.panelOpen === open ? state : { ...state, panelOpen: open });
  },
  selectPanelTab(spaceId: string, tab: TabKey, id: PanelTabId | PreviewPanelId): void {
    set(withSpace(state, spaceId, (ui) => {
      const dotCleared = id === "board" && ui.boardDot ? { ...ui, boardDot: false } : ui;
      return withPanel(dotCleared, tab, (panel) => (panel.active === id ? panel : { ...panel, active: id }));
    }));
  },
  /** 打开并切到一个 Space 面板；关掉过的加回到最后。 */
  openSpacePanel(spaceId: string, tab: TabKey, id: SpacePanel): void {
    set(withSpacePanel(state, id));
    viewActions.selectPanelTab(spaceId, tab, id);
  },
  closeSpacePanel(id: SpacePanel): void {
    if (state.spacePanels.includes(id)) set({ ...state, spacePanels: state.spacePanels.filter((item) => item !== id) });
  },
  openSessionPanel(spaceId: string, tab: TabKey, kind: SessionPanelKind): void {
    set(withSpace(state, spaceId, (ui) => withPanel(ui, tab, (panel) => ({
      ...panel, active: kind, sessionTabs: panel.sessionTabs.includes(kind) ? panel.sessionTabs : [...panel.sessionTabs, kind],
    }))));
  },
  closeSessionPanel(spaceId: string, tab: TabKey, kind: SessionPanelKind): void {
    set(withSpace(state, spaceId, (ui) => withPanel(ui, tab, (panel) => {
      if (!panel.sessionTabs.includes(kind)) return panel;
      const sessionTabs = panel.sessionTabs.filter((item) => item !== kind);
      return { ...panel, sessionTabs, active: panel.active === kind ? (sessionTabs[sessionTabs.length - 1] ?? "members") : panel.active };
    })));
  },
  setFeedFilter(spaceId: string, tab: TabKey, feedFilter: readonly TabKey[]): void {
    set(withSpace(state, spaceId, (ui) => withPanel(ui, tab, (panel) => ({ ...panel, feedFilter }))));
  },
  /** 从动态行、派活卡、任务号、看板通知条跳到看板并高亮一条（高亮 1.8 秒后由组件自己淡掉）。 */
  showOnBoard(spaceId: string, target: { kind: "task" | "notice"; id: string }): void {
    set(withSpace({ ...withSpacePanel(state, "board"), panelOpen: true }, spaceId, (ui) => {
      const tab = ui.activeTab;
      return withPanel({ ...ui, boardDot: false, highlight: { ...target, nonce: ++nonce } }, tab, (panel) => ({ ...panel, active: "board" }));
    }));
  },
  highlightMessage(spaceId: string, messageId: string): void {
    set(withSpace(state, spaceId, (ui) => ({ ...ui, highlight: { kind: "message", id: messageId, nonce: ++nonce } })));
  },
  clearHighlight(spaceId: string): void {
    set(withSpace(state, spaceId, (ui) => (ui.highlight ? { ...ui, highlight: null } : ui)));
  },
  /** 看板有新变化：当前标签的右栏不在看板上时亮蓝点。 */
  markBoardChanged(spaceId: string): void {
    set(withSpace(state, spaceId, (ui) => {
      const showingBoard = state.panelOpen && activePanelOf(state, ui, ui.activeTab) === "board";
      return showingBoard || ui.boardDot ? ui : { ...ui, boardDot: true };
    }));
  },
  openSettings(section: SettingsSection = "basic", target: SettingsTarget = null): void {
    set({ ...state, screen: "settings", settingsSection: section, settingsTarget: target });
  },
  setSettingsSection(section: SettingsSection): void {
    set(state.settingsSection === section && state.settingsTarget === null ? state : { ...state, settingsSection: section, settingsTarget: null });
  },
  closeSettings(): void {
    set(state.screen === "chat" ? state : { ...state, screen: "chat", settingsTarget: null });
  },
  forgetSpace(spaceId: string): void {
    if (!state.spaces[spaceId] && state.spaceId !== spaceId) return;
    const { [spaceId]: _gone, ...rest } = state.spaces;
    set({ ...state, spaces: rest, ...(state.spaceId === spaceId ? { spaceId: null, screen: "chat" as const, settingsTarget: null } : {}) });
  },
};

/** 当前 Space 的界面状态（没有时给空的）。 */
export function selectSpaceUi(s: SpaceViewState, spaceId: string | null): SpaceUi {
  return spaceId ? spaceOf(s, spaceId) : EMPTY_UI;
}