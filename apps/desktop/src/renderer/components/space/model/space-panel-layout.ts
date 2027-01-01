/** 每个 Space 自己的一行常用面板。隐藏只改变 visible，order 保留全部六个位置。 */
export const SPACE_PANELS = ["members", "board", "library", "activity", "stats", "instructions"] as const;
export type SpacePanel = (typeof SPACE_PANELS)[number];
export const isSpacePanel = (id: string): id is SpacePanel => (SPACE_PANELS as readonly string[]).includes(id);

export type SpacePanelLayout = {
  readonly order: readonly SpacePanel[];
  readonly visible: readonly SpacePanel[];
};

export const DEFAULT_LAYOUT: SpacePanelLayout = { order: SPACE_PANELS, visible: SPACE_PANELS };
const storageKey = (spaceId: string) => `actspace.space.panels.v3:${spaceId}`;

function read(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function panelList(value: unknown): SpacePanel[] | null {
  return Array.isArray(value) ? [...new Set(value.filter(isSpacePanel))] : null;
}

/** 只替换可见位置，隐藏项不参与拖动。旧版只存了可见项，也沿用同一规则补齐。 */
function arrange(order: readonly SpacePanel[], visible: SpacePanel[]): SpacePanelLayout {
  let cursor = 0;
  return { order: order.map((id) => visible.includes(id) ? visible[cursor++]! : id), visible };
}

export function loadPanelLayout(spaceId: string): SpacePanelLayout {
  const saved = read(storageKey(spaceId));
  if (saved && typeof saved === "object" && "order" in saved && "visible" in saved) {
    const order = panelList(saved.order);
    const visible = panelList(saved.visible);
    if (order?.length === SPACE_PANELS.length && visible) return { order, visible: order.filter((id) => visible.includes(id)) };
  }
  const current = panelList(read("actspace.space.panels.v2"));
  if (current) return arrange(SPACE_PANELS, current);
  // v1 尚无「指令」，未列出不代表用户关掉过它。
  const old = panelList(read("actspace.space.panels.v1"));
  return old ? arrange(SPACE_PANELS, [...old.filter((id) => id !== "instructions"), "instructions"]) : DEFAULT_LAYOUT;
}

export function savePanelLayout(spaceId: string, layout: SpacePanelLayout | null): void {
  try {
    if (layout) window.localStorage.setItem(storageKey(spaceId), JSON.stringify(layout));
    else window.localStorage.removeItem(storageKey(spaceId));
  } catch {
    // 禁用存储或超出配额时，窗口内的布局仍可用。
  }
}

export function movePanel(layout: SpacePanelLayout, from: SpacePanel, to: SpacePanel): SpacePanelLayout {
  const start = layout.visible.indexOf(from);
  const end = layout.visible.indexOf(to);
  if (start === -1 || end === -1 || start === end) return layout;
  const visible = [...layout.visible];
  visible.splice(start, 1);
  visible.splice(end, 0, from);
  return arrange(layout.order, visible);
}
