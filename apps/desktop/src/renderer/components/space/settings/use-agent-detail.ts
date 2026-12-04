import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AgentDetail } from "@actspace/shared";
import { getAgentDetail } from "../../../api/agents";
import { describeFailure } from "../../../hooks/use-async-load";

/**
 * 成员行要的 Agent 详情（模型、配置摘要）：每个 Agent 只请求一次，缓存在模块里；
 * 行滚进视野才请求（没有 IntersectionObserver 的环境立即请求），不会一次打一堆。
 */
const cache = new Map<string, Promise<AgentDetail | null>>();

export function loadAgentDetail(agentId: string): Promise<AgentDetail | null> {
  let pending = cache.get(agentId);
  if (!pending) {
    pending = getAgentDetail(agentId);
    cache.set(agentId, pending);
    pending.catch(() => { if (cache.get(agentId) === pending) cache.delete(agentId); });
  }
  return pending;
}

export function forgetAgentDetail(agentId: string): void {
  cache.delete(agentId);
}

/** 测试用。 */
export function resetAgentDetailCache(): void {
  cache.clear();
}

export type AgentDetailState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly detail: AgentDetail | null };

export function useAgentDetail(agentId: string, anchor: RefObject<Element | null>): {
  readonly state: AgentDetailState;
  readonly retry: () => void;
  /** 本地改了（例如换了模型）就直接换掉。 */
  readonly replace: (detail: AgentDetail) => void;
} {
  const [state, setState] = useState<AgentDetailState>({ status: "idle" });
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  useEffect(() => {
    if (visible) return;
    const element = anchor.current;
    if (!element) { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setVisible(true); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible, anchor]);

  const run = useCallback(() => {
    setState({ status: "loading" });
    loadAgentDetail(agentId).then(
      (detail) => { if (alive.current) setState({ status: "ready", detail }); },
      (failure: unknown) => { if (alive.current) setState({ status: "error", message: describeFailure(failure) }); },
    );
  }, [agentId]);

  useEffect(() => { if (visible) run(); }, [visible, run]);

  const replace = useCallback((detail: AgentDetail) => setState({ status: "ready", detail }), []);
  return { state, retry: run, replace };
}
