import type { PanelTabId, SessionPanelKind } from "../model/view-store";

/** 右栏标签的名字和一句说明（启动页、「新建对象」菜单共用）。会话面板跟着当前标签的会话走。 */
export const PANEL_LABEL: Record<PanelTabId, string> = {
  members: "成员", board: "看板", library: "库", activity: "动态",
  review: "Review", context: "上下文", subagents: "子 Agent", files: "文件",
};

export const SESSION_PANEL_DESCRIPTION: Record<SessionPanelKind, string> = {
  review: "这个 Agent 这次的改动",
  context: "上下文用了多少",
  subagents: "这个 Agent 派出的子智能体",
  files: "工作区里的 Markdown，可预览和编辑",
};
