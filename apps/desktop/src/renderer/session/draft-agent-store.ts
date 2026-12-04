import { useSyncExternalStore } from "react";

/**
 * 新建会话草稿上选的 Agent：null 是普通会话（底座）。
 * 和草稿的工作区选择一样只在「还没建会话」时有意义：App 的 `handleCreateSession` 设置它，第一次发送建会话时读走，建好就清掉。
 */
type Listener = () => void;

let current: string | null = null;
const listeners = new Set<Listener>();

export const draftAgentStore = {
  get: (): string | null => current,
  set(agentId: string | null): void {
    if (current === agentId) return;
    current = agentId;
    for (const listener of listeners) listener();
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function useDraftAgentId(): string | null {
  return useSyncExternalStore(draftAgentStore.subscribe, draftAgentStore.get, draftAgentStore.get);
}
