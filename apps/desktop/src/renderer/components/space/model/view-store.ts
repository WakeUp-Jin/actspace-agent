import { useSyncExternalStore } from "react";
import type { MemberStatus } from "@actspace/shared";
import { rememberPanel } from "../../right-panel/panel-history";
import { DEFAULT_LAYOUT, isSpacePanel, loadPanelLayout, movePanel, savePanelLayout, type SpacePanel, type SpacePanelLayout } from "./space-panel-layout";
import { COORD_TAB, type TabKey } from "./space-selectors";

export { SPACE_PANELS, isSpacePanel, type SpacePanel } from "./space-panel-layout";

/**
 * Space 工作台的界面状态（仅常用面板布局按 Space 落盘）：在看哪个 Space、哪个标签、开了哪些成员标签、
 * 每个标签各自的右栏状态、跳转后的高亮、看板蓝点。后端的数据在 space-store 里，这里不放。
 */

/** 跟着当前标签那条会话走的面板。「子 Agent」「文件」只由对话里的卡片和文件名打开。 */
export type SessionPanelKind = "context" | "subagents" | "files";
export type PanelTabId = SpacePanel | SessionPanelKind;
/** 点文件打开的预览标签（图片、文本、某一轮改动）；内容在 `space-right-panel.ts` 的那一套右栏状态里。 */
export type PreviewPanelId = `preview:${string}`;
type PanelId = PanelTabId | PreviewPanelId;
export const previewPanelId = (tabId: string): PreviewPanelId => `preview:${tabId}`;
export const isPreviewPanelId = (id: string): id is PreviewPanelId => id.startsWith("preview:");

export type TabPanelState = {
  /** 通过跳转打开的隐藏面板，只留在当前成员的标签栏。 */
  readonly temporary: readonly SpacePanel[];
  /** 打开着的会话面板。 */
  readonly sessionTabs: readonly SessionPanelKind[];
  /** 最后选中的面板，可能已经被关掉；实际显示哪个用 `activePanelOf`。 */
  readonly active: PanelId;
  /** 这个 Space 的这个成员上次离开的面板排在最前面，不随常用面板设置落盘。 */
  readonly recent: readonly PanelId[];
  /** 动态的成员筛选。空为全部，单人看相关动态，双人看直接往来。 */
  readonly feedFilter: readonly TabKey[];
};

export type Highlight = { readonly kind: "task" | "notice" | "message"; readonly id: string; readonly nonce: number };

export type SettingsSection = "basic" | "subscriptions" | "members" | "danger";
export type SettingsTarget =
  | { readonly kind: "subscription"; readonly id: string }
  | { readonly kind: "new-subscription"; readonly proposalId?: string }
  | null;

export type SpaceUi = {
  readonly layout: SpacePanelLayout;
  /** 打开着的成员标签（agentId，按打开顺序）；协调 Agent 固定在最左，不在里面。 */
  readonly openTabs: readonly TabKey[];
  readonly activeTab: TabKey;
  readonly panels: Readonly<Record<TabKey, TabPanelState>>;
  readonly highlight: Highlight | null;
  readonly boardDot: boolean;
};

export type SpaceViewState = {
  /** 仅用于本次成员定位，不覆盖任务或消息的高亮。重复点击也产生新请求。 */
  readonly memberJump?: { readonly spaceId: string; readonly tab: TabKey; readonly status: MemberStatus };
  readonly spaceId: string | null;
  readonly screen: "chat" | "settings";
  readonly settingsSection: SettingsSection;
  readonly settingsTarget: SettingsTarget;
  readonly panelOpen: boolean;
  readonly spaces: Readonly<Record<string, SpaceUi>>;
};

const initial: SpaceViewState = { spaceId: null, screen: "chat", settingsSection: "basic", settingsTarget: null, panelOpen: true, spaces: {} };
let state: SpaceViewState = initial;
const listeners = new Set<() => void>();
/** 跟着界面状态一起清掉的东西（每个标签的右栏内容）。 */
export const viewResetHooks = new Set<() => void>();
let nonce = 0;

// 只跟踪前台导航。即使切走又切回来，也不能让上次点击的文件抢走右栏。
let panelNavigation = 0;

function panelNavigationChanged(next: SpaceViewState): boolean {
  const before = selectSpaceUi(state, state.spaceId);
  const after = selectSpaceUi(next, next.spaceId);
  return state.spaceId !== next.spaceId || state.screen !== next.screen || state.panelOpen !== next.panelOpen
    || before.activeTab !== after.activeTab || activePanelOf(before, before.activeTab) !== activePanelOf(after, after.activeTab);
}

function showingBoard(s: SpaceViewState, spaceId: string): boolean {
  if (s.spaceId !== spaceId || s.screen !== "chat" || !s.panelOpen) return false;
  const ui = spaceOf(s, spaceId);
  return activePanelOf(ui, ui.activeTab) === "board";
}

function set(next: SpaceViewState, intent?: "select-panel"): void {
  // 主动点回当前面板时，选中项和状态引用都可能没变。
  if (intent === "select-panel" || (next !== state && panelNavigationChanged(next))) {
    panelNavigation += 1;
    if (next.memberJump && next.memberJump === state.memberJump) next = { ...next, memberJump: undefined };
    // 以导航完成后的前台面板为准，涵盖展开右栏、切换成员和关闭后回退。
    const id = next.spaceId;
    if (id && next.spaces[id]?.boardDot && showingBoard(next, id)) {
      next = withSpace(next, id, (ui) => ({ ...ui, boardDot: false }));
    }
  }
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

export const viewStore = {
  getState: (): SpaceViewState => state,
  getPanelNavigation: () => panelNavigation,
  /** 离开工作台时仍保留 Space 和选中项，只让未完成的前台打开请求过期。 */
  leaveWorkbench(): void {
    panelNavigation += 1;
    if (state.memberJump) set({ ...state, memberJump: undefined });
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** 测试用。 */
  reset(): void { state = initial; nonce = 0; panelNavigation += 1; for (const hook of viewResetHooks) hook(); for (const listener of listeners) listener(); },
};

export function useSpaceView<T>(select: (state: SpaceViewState) => T): T {
  return useSyncExternalStore(viewStore.subscribe, () => select(state), () => select(initial));
}

const freshPanel = (filter: readonly TabKey[]): TabPanelState => ({ temporary: [], sessionTabs: [], active: "members", recent: [], feedFilter: filter });
const freshSpace = (layout: SpacePanelLayout): SpaceUi => ({ layout, openTabs: [], activeTab: COORD_TAB, panels: {}, highlight: null, boardDot: false });
const EMPTY_UI: SpaceUi = freshSpace(DEFAULT_LAYOUT);
const spaceOf = (s: SpaceViewState, spaceId: string): SpaceUi => s.spaces[spaceId] ?? EMPTY_UI;

function withSpace(s: SpaceViewState, spaceId: string, update: (ui: SpaceUi) => SpaceUi): SpaceViewState {
  const current = s.spaces[spaceId] ?? freshSpace(loadPanelLayout(spaceId));
  const next = update(current);
  if (next.layout !== current.layout) savePanelLayout(spaceId, next.layout);
  return next === s.spaces[spaceId] ? s : { ...s, spaces: { ...s.spaces, [spaceId]: next } };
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
export function activePanelOf(ui: SpaceUi, tab: TabKey): PanelId | null {
  const { active, sessionTabs, temporary } = panelOf(ui, tab);
  if (!isSpacePanel(active) || ui.layout.visible.includes(active) || temporary.includes(active)) return active;
  return ui.layout.visible[0] ?? temporary[0] ?? sessionTabs.at(-1) ?? null;
}

/** 加回原位。其他成员可能也正在临时查看这项，保留当前选择和访问顺序。 */
function keepPanel(ui: SpaceUi, id: SpacePanel): SpaceUi {
  const { order, visible } = ui.layout;
  if (visible.includes(id)) return ui;
  let next: SpaceUi = { ...ui, layout: { order, visible: order.filter((item) => item === id || visible.includes(item)) } };
  for (const [tab, panel] of Object.entries(ui.panels)) {
    if (panel.temporary.includes(id)) {
      next = withPanel(next, tab, () => ({ ...panel, temporary: panel.temporary.filter((item) => item !== id) }));
    }
  }
  return next;
}

function withPanel(ui: SpaceUi, tab: TabKey, update: (panel: TabPanelState) => TabPanelState): SpaceUi {
  const current = panelOf(ui, tab);
  const next = update(current);
  return next === current && ui.panels[tab] ? ui : { ...ui, panels: { ...ui.panels, [tab]: next } };
}

function selectPanel(ui: SpaceUi, tab: TabKey, id: PanelId): SpaceUi {
  const previous = activePanelOf(ui, tab);
  return withPanel(ui, tab, (panel) => {
    if (panel.active === id && previous === id) return panel;
    const temporary = isSpacePanel(id) && !ui.layout.visible.includes(id) && !panel.temporary.includes(id)
      ? [...panel.temporary, id] : panel.temporary;
    const sessionTabs = isSpacePanel(id) || isPreviewPanelId(id) || panel.sessionTabs.includes(id)
      ? panel.sessionTabs : [...panel.sessionTabs, id];
    const recent = previous === id ? panel.recent : rememberPanel(panel.recent, previous);
    return { ...panel, temporary, sessionTabs, active: id, recent };
  });
}

function removePanel(ui: SpaceUi, tab: TabKey, id: PanelId, neighbor?: PanelId): SpaceUi {
  const panel = panelOf(ui, tab);
  const current = activePanelOf(ui, tab);
  const sessionTabs = isSpacePanel(id) || isPreviewPanelId(id) ? panel.sessionTabs : panel.sessionTabs.filter((item) => item !== id);
  const temporary = isSpacePanel(id) && panel.temporary.includes(id) ? panel.temporary.filter((item) => item !== id) : panel.temporary;
  const recent = panel.recent.filter((item) => item !== id);
  if (current !== id && temporary === panel.temporary && recent.length === panel.recent.length && sessionTabs.length === panel.sessionTabs.length) return ui;
  const active = current === id ? recent[0] ?? neighbor ?? sessionTabs.at(-1) ?? "members" : panel.active;
  return withPanel(ui, tab, () => ({ ...panel, temporary, sessionTabs, recent, active }));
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
  openTab(spaceId: string, tab: TabKey, options?: { closePanel: boolean }): void {
    set(withSpace({ ...state, screen: "chat", panelOpen: state.panelOpen && !options?.closePanel }, spaceId, (ui) => tab === COORD_TAB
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
  /** 名字菜单的「指令」：展开右栏，当前标签的右栏切到「指令」（已隐藏时临时查看）。 */
  showInstructions(spaceId: string): void {
    set(withSpace({ ...state, screen: "chat", panelOpen: true }, spaceId, (ui) => selectPanel(ui, ui.activeTab, "instructions")), "select-panel");
  },
  setPanelOpen(open: boolean): void {
    set(state.panelOpen === open ? state : { ...state, panelOpen: open });
  },
  selectPanelTab(spaceId: string, tab: TabKey, id: PanelId): void {
    set(withSpace(state, spaceId, (ui) => selectPanel(ui, tab, id)), "select-panel");
  },
  /** 用户从添加菜单或启动页主动打开。其他跳转只调用 selectPanel，保持原布局。 */
  openSpacePanel(spaceId: string, tab: TabKey, id: SpacePanel): void {
    set(withSpace(state, spaceId, (ui) => keepPanel(selectPanel(ui, tab, id), id)), "select-panel");
  },
  keepSpacePanel(spaceId: string, id: SpacePanel): void {
    set(withSpace(state, spaceId, (ui) => keepPanel(ui, id)));
  },
  reorderSpacePanel(spaceId: string, from: SpacePanel, to: SpacePanel): void {
    set(withSpace(state, spaceId, (ui) => {
      const layout = movePanel(ui.layout, from, to);
      if (layout === ui.layout) return ui;
      // 刚进入时默认的「成员」可能已隐藏。移动标签不能顺带切换当前显示的内容。
      const active = activePanelOf(ui, ui.activeTab);
      const next = active && panelOf(ui, ui.activeTab).active !== active
        ? withPanel(ui, ui.activeTab, (panel) => ({ ...panel, active })) : ui;
      return { ...next, layout };
    }));
  },
  closeSpacePanel(spaceId: string, id: SpacePanel): void {
    set(withSpace(state, spaceId, (ui) => {
      const { visible } = ui.layout;
      const index = visible.indexOf(id);
      if (index === -1) {
        const panel = panelOf(ui, ui.activeTab);
        if (!panel.temporary.includes(id)) return ui;
        const neighbor = panel.temporary.find((item) => item !== id) ?? panel.sessionTabs[0] ?? visible.at(-1);
        return removePanel(ui, ui.activeTab, id, neighbor);
      }
      // 只清理同一个 Space 里各成员的回退记录。
      let next = ui;
      for (const tab of new Set([...Object.keys(ui.panels), ui.activeTab])) {
        const panel = panelOf(ui, tab);
        const neighbor = visible[index + 1] ?? panel.temporary[0] ?? panel.sessionTabs[0] ?? visible[index - 1];
        next = removePanel(next, tab, id, neighbor);
      }
      return { ...next, layout: { ...ui.layout, visible: visible.filter((item) => item !== id) } };
    }));
  },
  openSessionPanel(spaceId: string, tab: TabKey, kind: SessionPanelKind): void {
    viewActions.selectPanelTab(spaceId, tab, kind);
  },
  closeSessionPanel(spaceId: string, tab: TabKey, kind: SessionPanelKind | PreviewPanelId, neighbor?: PreviewPanelId): void {
    set(withSpace(state, spaceId, (ui) => removePanel(ui, tab, kind, neighbor)));
  },
  setFeedFilter(spaceId: string, tab: TabKey, feedFilter: readonly TabKey[]): void {
    set(withSpace(state, spaceId, (ui) => withPanel(ui, tab, (panel) => ({ ...panel, feedFilter }))));
  },
  showMemberGroup(spaceId: string, tab: TabKey, status: MemberStatus): void {
    const memberJump = { spaceId, tab, status };
    set(withSpace({ ...state, panelOpen: true, memberJump }, spaceId, (ui) => selectPanel(ui, tab, "members")), "select-panel");
  },
  clearMemberJump(jump: NonNullable<SpaceViewState["memberJump"]>): void {
    if (state.memberJump === jump) set({ ...state, memberJump: undefined });
  },
  /** 从动态行、派活卡、任务号、看板通知条跳到看板并高亮一条（高亮 1.8 秒后由组件自己淡掉）。 */
  showOnBoard(spaceId: string, target: { kind: "task" | "notice"; id: string }): void {
    set(withSpace({ ...state, panelOpen: true }, spaceId, (ui) => {
      const tab = ui.activeTab;
      return selectPanel({ ...ui, highlight: { ...target, nonce: ++nonce } }, tab, "board");
    }), "select-panel");
  },
  highlightMessage(spaceId: string, messageId: string): void {
    set(withSpace(state, spaceId, (ui) => ({ ...ui, highlight: { kind: "message", id: messageId, nonce: ++nonce } })));
  },
  clearHighlight(spaceId: string): void {
    set(withSpace(state, spaceId, (ui) => (ui.highlight ? { ...ui, highlight: null } : ui)));
  },
  /** 看板有新变化：当前标签的右栏不在看板上时亮蓝点。 */
  markBoardChanged(spaceId: string): void {
    if (showingBoard(state, spaceId)) return;
    set(withSpace(state, spaceId, (ui) => ui.boardDot ? ui : { ...ui, boardDot: true }));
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
    savePanelLayout(spaceId, null);
    if (!state.spaces[spaceId] && state.spaceId !== spaceId) return;
    const { [spaceId]: _gone, ...rest } = state.spaces;
    set({ ...state, spaces: rest, ...(state.spaceId === spaceId ? { spaceId: null, screen: "chat" as const, settingsTarget: null } : {}) });
  },
};

/** 当前 Space 的界面状态（没有时给空的）。 */
export function selectSpaceUi(s: SpaceViewState, spaceId: string | null): SpaceUi {
  return spaceId ? spaceOf(s, spaceId) : EMPTY_UI;
}
