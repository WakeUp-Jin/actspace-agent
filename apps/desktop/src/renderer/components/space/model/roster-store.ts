import type { AgentRecord, RosterChange, Unsubscribe } from "@actspace/shared";
import { watchAgents } from "../../../api/agents";
import type { SpaceWatchHandlers } from "../../../api/space-call";

/** 名册里的全局 Agent。一个窗口一份：多个组件共用同一路推送，最后一个卸载才退订。 */
export type RosterState =
  | { readonly status: "loading"; readonly agents: readonly AgentRecord[] }
  | { readonly status: "error"; readonly agents: readonly AgentRecord[]; readonly message: string }
  | { readonly status: "ready"; readonly agents: readonly AgentRecord[] };

type Watch = (handlers: SpaceWatchHandlers<AgentRecord[], RosterChange>) => Unsubscribe;

/** 名册里排第一的「我的 Agent」：升级时把旧做法搬进来的那一个（来源为「迁移」）。 */
export function isMyAgent(agent: AgentRecord): boolean {
  return agent.origin === "migrated";
}

/** 「我的 Agent」排最前，其余保持后端顺序。 */
export function orderRoster(agents: readonly AgentRecord[]): AgentRecord[] {
  return [...agents.filter(isMyAgent), ...agents.filter((agent) => !isMyAgent(agent))];
}

/** 按 id 幂等合并一条名册变化（推送可能和现状重复）。局部 Agent 不进名册；变成全局（promoted）才加入。 */
export function applyRosterChange(agents: readonly AgentRecord[], change: RosterChange): readonly AgentRecord[] {
  switch (change.type) {
    case "removed":
      return agents.some((agent) => agent.id === change.agentId) ? agents.filter((agent) => agent.id !== change.agentId) : agents;
    case "added":
    case "updated":
    case "promoted": {
      if (change.agent.scope !== "global") return agents;
      const index = agents.findIndex((agent) => agent.id === change.agent.id);
      if (index < 0) return [...agents, change.agent];
      const next = agents.slice();
      next[index] = change.agent;
      return next;
    }
  }
}

export type RosterStore = {
  getState(): RosterState;
  subscribe(listener: () => void): () => void;
  /** 服务推来「某个 Agent 被删除」（全局或局部的都会推）。与订阅无关，模块级的缓存用它清掉已删除的记录。 */
  observeRemoved(listener: (agentId: string) => void): () => void;
  retry(): void;
};

export function createRosterStore(watch: Watch = watchAgents): RosterStore {
  let state: RosterState = { status: "loading", agents: [] };
  const listeners = new Set<() => void>();
  const removedListeners = new Set<(agentId: string) => void>();
  let stop: Unsubscribe | null = null;

  const set = (next: RosterState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const start = () => {
    stop = watch({
      onSnapshot: (snapshot) => set({ status: "ready", agents: orderRoster(snapshot.filter((agent) => agent.scope === "global")) }),
      onChange: (change) => {
        if (change.type === "removed") for (const listener of removedListeners) listener(change.agentId);
        const agents = applyRosterChange(state.agents, change);
        if (agents !== state.agents) set({ status: state.status === "error" ? "ready" : state.status, agents: orderRoster(agents) });
      },
      onError: (error) => set({ status: "error", agents: state.agents, message: error instanceof Error ? error.message : "请稍后重试。" }),
    });
  };
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && stop === null) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stop) {
          stop();
          stop = null;
          state = { status: "loading", agents: [] };
        }
      };
    },
    observeRemoved(listener) {
      removedListeners.add(listener);
      return () => { removedListeners.delete(listener); };
    },
    retry() {
      if (!stop) return;
      stop();
      set({ status: "loading", agents: state.agents });
      start();
    },
  };
}

export const rosterStore: RosterStore = createRosterStore();
