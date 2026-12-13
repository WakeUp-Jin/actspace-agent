import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { AgentRecord } from "@actspace/shared";
import { getAgent } from "../../../api/agents";
import { rosterStore, type RosterState } from "./roster-store";

/**
 * 名册里的全局 Agent（「我的 Agent」排第一）。先给现状、之后实时更新；加载中和读取失败用 `status` 区分。
 * `retry` 在读取失败时重连。名册页、新建会话选择器、新建 Space、加成员弹窗共用。
 */
export function useRoster(): RosterState & { readonly retry: () => void } {
  const state = useSyncExternalStore(rosterStore.subscribe, rosterStore.getState, rosterStore.getState);
  return { ...state, retry: useCallback(() => rosterStore.retry(), []) };
}

// 局部 Agent 不在名册里：按 id 读一次记录，之后缓存在这个窗口里。
// 读取失败单独记（UNREADABLE）：读不到不等于已删除，界面不能把它当成已删除。
const UNREADABLE = Symbol("unreadable");
type Fetched = AgentRecord | null | typeof UNREADABLE;
const fetched = new Map<string, Fetched>();
const inflight = new Map<string, Promise<Fetched>>();

function fetchAgent(agentId: string): Promise<Fetched> {
  let pending = inflight.get(agentId);
  if (!pending) {
    pending = getAgent(agentId).catch((): typeof UNREADABLE => UNREADABLE).then((agent) => {
      fetched.set(agentId, agent);
      inflight.delete(agentId);
      return agent;
    });
    inflight.set(agentId, pending);
  }
  return pending;
}

export type AgentLookup =
  /** 还在读。 */
  | { readonly status: "loading"; readonly agent: undefined }
  | { readonly status: "ready"; readonly agent: AgentRecord }
  /** 服务确认它已被删除：界面用灰色占位、写「已删除的 Agent」。 */
  | { readonly status: "missing"; readonly agent: null }
  /** 读取失败：不知道它在不在，不能当成已删除。 */
  | { readonly status: "unreadable"; readonly agent: null };

/**
 * 按 id 取一个 Agent（全局的走名册推送，局部的读一次）。`agentId` 为空返回 missing。
 * 左栏会话行的头像、成员标签、「去名册」链接都用它。
 */
export function useAgent(agentId: string | null | undefined): AgentLookup {
  const roster = useRoster();
  const inRoster = agentId ? roster.agents.find((agent) => agent.id === agentId) : undefined;
  const [, bump] = useState(0);
  useEffect(() => {
    if (!agentId || inRoster || fetched.has(agentId)) return undefined;
    let live = true;
    void fetchAgent(agentId).then(() => { if (live) bump((n) => n + 1); });
    return () => { live = false; };
  }, [agentId, inRoster]);
  if (!agentId) return { status: "missing", agent: null };
  if (inRoster) return { status: "ready", agent: inRoster };
  if (fetched.has(agentId)) {
    const cached = fetched.get(agentId) ?? null;
    if (cached === UNREADABLE) return { status: "unreadable", agent: null };
    return cached ? { status: "ready", agent: cached } : { status: "missing", agent: null };
  }
  return { status: "loading", agent: undefined };
}

/** 测试用：清掉按 id 缓存的局部 Agent 记录。 */
export function resetAgentCache(): void {
  fetched.clear();
  inflight.clear();
}
