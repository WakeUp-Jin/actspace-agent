import { useCallback, useEffect, useRef, useState } from "react";
import type { EvolutionEditSummary, EvolutionHistoryEntry, EvolutionOverview } from "@actspace/shared";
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
export function useEvolutionFeed(withEdits: boolean): { feed: EvolutionFeed; refresh: () => void } {
  const [feed, setFeed] = useState<EvolutionFeed>({ phase: "loading" });
  const sequence = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++sequence.current;
    void Promise.all([harnessEvolutionApi.overview(), withEdits ? harnessEvolutionApi.listEdits() : Promise.resolve([] as EvolutionEditSummary[])]).then(
      ([overview, edits]) => { if (mine === sequence.current) setFeed({ phase: "ready", overview, edits }); },
      (error: unknown) => { if (mine === sequence.current) setFeed({ phase: "unavailable", message: friendlyError(error, "Harness 还没有启动。") }); },
    );
  }, [withEdits]);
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
export function useEvolutionHistory(active: boolean): { history: EvolutionHistoryState; reload: () => void } {
  const [history, setHistory] = useState<EvolutionHistoryState>({ phase: "loading" });
  const sequence = useRef(0);
  const reload = useCallback(() => {
    const mine = ++sequence.current;
    void harnessEvolutionApi.history().then(
      (entries) => { if (mine === sequence.current) setHistory({ phase: "ready", entries }); },
      (error: unknown) => { if (mine === sequence.current) setHistory({ phase: "error", message: friendlyError(error, "读取历史失败，请重试。") }); },
    );
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    setHistory({ phase: "loading" });
    reload();
    const stop = eventsApi.harnessEvolutionChanged(() => reload());
    return () => { sequence.current += 1; stop(); };
  }, [active, reload]);
  return { history, reload };
}
