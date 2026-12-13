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
// 缓存变了要叫醒所有正在看这个 Agent 的地方（侧栏行、会话页……），不能只叫醒发起读取的那一个。
const cacheListeners = new Set<() => void>();
const notifyCache = () => { for (const listener of cacheListeners) listener(); };

function fetchAgent(agentId: string): Promise<Fetched> {
  let pending = inflight.get(agentId);
  if (!pending) {
    pending = getAgent(agentId).catch((): typeof UNREADABLE => UNREADABLE).then((agent) => {
      // 读的途中它被删除了（inflight 已被清掉）：这份旧结果不能盖掉「已删除」。
      if (inflight.get(agentId) !== pending) return null;
      fetched.set(agentId, agent);
      inflight.delete(agentId);
      notifyCache();
      return agent;
    });
    inflight.set(agentId, pending);
  }
  return pending;
}

/**
 * 一个 Agent 被删除：缓存里它的记录直接记成「已删除」，所有用到它的地方立即转成只读。
 * 删除成功的那一刻（本窗口发起的）和服务推来的删除（别的窗口、局部 Agent 随 Space 或会话被删）都走这里。
 */
export function markAgentDeleted(agentId: string): void {
  inflight.delete(agentId);
  fetched.set(agentId, null);
  notifyCache();
}
rosterStore.observeRemoved(markAgentDeleted);

/**
 * 重新向服务确认一个 Agent 在不在（比如发送被服务以「找不到所属 Agent」拒绝之后）：覆盖缓存并通知所有用到它的地方。
 * 这次读取失败就保留原来的结果，不把「读不到」当成新的事实。
 */
export async function refreshAgent(agentId: string): Promise<void> {
  try {
    fetched.set(agentId, await getAgent(agentId));
    notifyCache();
  } catch { /* 读不到：保持现状 */ }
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
    const listener = () => bump((n) => n + 1);
    cacheListeners.add(listener);
    return () => { cacheListeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (!agentId || inRoster || fetched.has(agentId)) return;
    void fetchAgent(agentId);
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
