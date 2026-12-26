import type { PanelTabId } from "../model/view-store";

/** 右栏标签的名字（启动页、「新建对象」菜单共用）。会话面板跟着当前标签的会话走。 */
export const PANEL_LABEL: Record<PanelTabId, string> = {
  members: "成员", board: "看板", library: "库", activity: "动态", stats: "统计", instructions: "指令",
  review: "Review", context: "上下文", subagents: "子 Agent", files: "文件",
};
