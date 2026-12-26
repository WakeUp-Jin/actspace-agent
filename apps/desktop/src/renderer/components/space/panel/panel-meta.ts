import type { TabKey } from "../model/space-selectors";
import { SPACE_PANELS, isSpacePanel, viewActions, type PanelTabId, type SpacePanel } from "../model/view-store";
import { hasNarrowInput } from "../roster/engine-agent";

/** 右栏标签的名字。 */
export const PANEL_LABEL: Record<PanelTabId, string> = {
  members: "成员", board: "看板", library: "库", activity: "动态", stats: "统计", instructions: "指令",
  context: "上下文", subagents: "子 Agent", files: "文件",
};

type AddablePanel = SpacePanel | "context";
const ADDABLE_PANELS: readonly AddablePanel[] = [...SPACE_PANELS, "context"];

/** 启动页和「+」菜单列出的面板。外部引擎成员和服务器成员没有本机的上下文窗口，不给「上下文」。 */
export const addablePanels = (tab: TabKey): readonly AddablePanel[] =>
  hasNarrowInput(tab) ? SPACE_PANELS : ADDABLE_PANELS;

export function openAddablePanel(spaceId: string, tab: TabKey, kind: AddablePanel): void {
  if (isSpacePanel(kind)) viewActions.openSpacePanel(spaceId, tab, kind);
  else viewActions.openSessionPanel(spaceId, tab, kind);
}
