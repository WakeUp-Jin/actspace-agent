import { createContext, useContext } from "react";
import type { PluginEditOutcome } from "./plugin-edit-model";

const NO_OUTCOMES: ReadonlyMap<string, PluginEditOutcome> = new Map();

/**
 * 会话里插件修改卡的最终结果（卡片块 id → 收件箱里的结果通知），由 `ConversationView` 用 `pluginEditOutcomes` 算出。
 * 结果在会话记录里，所以重启后打开历史会话，卡片显示的状态一样。没有提供的地方（侧边对话等）卡片停在「已批准」一类的等待状态。
 */
export const PluginEditOutcomeContext = createContext<ReadonlyMap<string, PluginEditOutcome>>(NO_OUTCOMES);

export function usePluginEditOutcome(blockId: string): PluginEditOutcome | undefined {
  return useContext(PluginEditOutcomeContext).get(blockId);
}
