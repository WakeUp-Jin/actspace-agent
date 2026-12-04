import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRecord, EvolutionAgentFilter, EvolutionEditSummary, EvolutionHistoryEntry, EvolutionOverview } from "@actspace/shared";
import { listAgents } from "../../api/agents";
import { eventsApi } from "../../api/events";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { friendlyError } from "./evolution-model";

export type EvolutionFeed =
  | { readonly phase: "loading" }
  | { readonly phase: "unavailable"; readonly message: string }
  | { readonly phase: "ready"; readonly overview: EvolutionOverview; readonly edits: readonly EvolutionEditSummary[] };

/**
 * 自进化的概况和修改列表。Host 推来变化通知就重新拉一次（V2-03 §4）；Host 没起来时是 `unavailable`，起来后的第一次通知会让它恢复。
 * 侧栏入口只要概况（`withEdits` 为假），页面还要列表。每个调用方各自订阅，不放模块级单例，测试里换 bridge 不会串。
 */
export function useEvolutionFeed(withEdits: boolean, agentId?: string): { feed: EvolutionFeed; refresh: () => void } {
  const [feed, setFeed] = useState<EvolutionFeed>({ phase: "loading" });
  const sequence = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    // 选了某个 Agent：待审核数和列表都只算它的（`main` 是底座）。
    const filter: EvolutionAgentFilter | undefined = agentId ? { agentId } : undefined;
    void Promise.all([harnessEvolutionApi.overview(filter), withEdits ? harnessEvolutionApi.listEdits(filter) : Promise.resolve([] as EvolutionEditSummary[])]).then(
      ([overview, edits]) => { if (mine === sequence.current) setFeed({ phase: "ready", overview, edits }); },
      (error: unknown) => { if (mine === sequence.current) setFeed({ phase: "unavailable", message: friendlyError(error, "Harness 还没有启动。") }); },
    );
  }, [withEdits, agentId]);
  useEffect(() => {
    refresh();
    const stop = eventsApi.harnessEvolutionChanged(() => refresh());
    return () => { sequence.current += 1; stop(); };
  }, [refresh]);
  return { feed, refresh };
}

/** 侧栏入口右边的数字：待审核的数量；没有或 Host 没起来时是 0。 */
export function useEvolutionPendingCount(): number {
  const { feed } = useEvolutionFeed(false);
  return feed.phase === "ready" ? feed.overview.pendingReviewCount : 0;
}

export type EvolutionHistoryState =
  | { readonly phase: "loading" }
  | { readonly phase: "error"; readonly message: string }
  | { readonly phase: "ready"; readonly entries: readonly EvolutionHistoryEntry[] };

/** 历史：进入历史页时才拉；Host 推来变化通知时刷新。 */
export function useEvolutionHistory(active: boolean, agentId?: string): { history: EvolutionHistoryState; reload: () => void } {
  const [history, setHistory] = useState<EvolutionHistoryState>({ phase: "loading" });
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const mine = ++sequence.current;
    void harnessEvolutionApi.history(agentId ? { agentId } : undefined).then(
      (entries) => { if (mine === sequence.current) setHistory({ phase: "ready", entries }); },
      (error: unknown) => { if (mine === sequence.current) setHistory({ phase: "error", message: friendlyError(error, "读取历史失败，请重试。") }); },
    );
  }, [agentId]);
  useEffect(() => {
    if (!active) return undefined;
    setHistory({ phase: "loading" });
    reload();
    const stop = eventsApi.harnessEvolutionChanged(() => reload());
    return () => { sequence.current += 1; stop(); };
  }, [active, reload]);
  return { history, reload };
}

/** 「哪个 Agent」筛选要的数据：每个 Agent 的待审核数，以及有待审核或历史修改的 Agent 记录（含局部的）。 */
export type EvolutionAgentChoices = {
  /** 全部待审核数（不按筛选）。 */
  readonly pendingTotal: number;
  /** 按 agentId 数待审核；底座的修改没有 agentId，记在 `main` 下。 */
  readonly pendingByAgent: ReadonlyMap<string, number>;
  /** 名册里的全部 Agent（含局部）。局部的只在有待审核或历史修改时才应出现在筛选里，由页面按 `involved` 过滤。 */
  readonly agents: readonly AgentRecord[];
  /** 有待审核或历史修改的 Agent id。 */
  readonly involved: ReadonlySet<string>;
};

export type EvolutionAgentChoicesState =
  | { readonly phase: "loading" }
  | { readonly phase: "error"; readonly message: string }
  | { readonly phase: "ready"; readonly value: EvolutionAgentChoices };

/** 读一次全量的待审核、历史和名册，用来画筛选；Host 推来变化通知时刷新。 */
export function useEvolutionAgentChoices(): { state: EvolutionAgentChoicesState; reload: () => void } {
  const [state, setState] = useState<EvolutionAgentChoicesState>({ phase: "loading" });
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const mine = ++sequence.current;
    void Promise.all([harnessEvolutionApi.listEdits(), harnessEvolutionApi.history(), listAgents("all")]).then(
      ([edits, history, agents]) => {
        if (mine !== sequence.current) return;
        const pendingByAgent = new Map<string, number>();
        let pendingTotal = 0;
        for (const edit of edits) {
          if (edit.status !== "pending-review") continue;
          pendingTotal += 1;
          const key = edit.agentId ?? "main";
          pendingByAgent.set(key, (pendingByAgent.get(key) ?? 0) + 1);
        }
        const involved = new Set<string>([...edits, ...history].flatMap((item) => (item.agentId ? [item.agentId] : [])));
        setState({ phase: "ready", value: { pendingTotal, pendingByAgent, agents, involved } });
      },
      (error: unknown) => { if (mine === sequence.current) setState({ phase: "error", message: friendlyError(error, "读取 Agent 列表失败，请重试。") }); },
    );
  }, []);
  useEffect(() => {
    reload();
    const stop = eventsApi.harnessEvolutionChanged(() => reload());
    return () => { sequence.current += 1; stop(); };
  }, [reload]);
  return { state, reload };
}
