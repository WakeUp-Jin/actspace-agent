import { useUsableModels } from "../dialogs/AgentModelSelect";

/** 可用的对话模型列表（标签显示名字用）；还没读到时是 null。 */
export function useSessionModels() {
  return useUsableModels().models;
}
