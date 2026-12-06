import { useCallback, useEffect, useRef, useState } from "react";
import type { SpaceStats } from "@actspace/shared";
import { getSpaceStats } from "../../../api/spaces";

/** 统计没有推送：打开时读一次；开着的时候 Space 有变化就重读，两次读之间至少隔这么久（统计设计文档 §4）。 */
export const STATS_REFRESH_MIN_MS = 5_000;

export type StatsState =
  | { readonly status: "loading" }
  /** 读失败：`message` 是一句话，`details` 是原始错误（可展开）。 */
  | { readonly status: "error"; readonly message: string; readonly details: string }
  | { readonly status: "ready"; readonly value: SpaceStats };

function detailsOf(error: unknown): string {
  if (error instanceof Error) return error.message.trim() || error.name;
  return typeof error === "string" && error.trim() ? error : "没有更多信息。";
}

/**
 * 读一个 Space 的统计。`changeKey` 是「Space 有没有变化」的指纹（消息、看板、成员状态），变了就按节流重读；
 * 重读期间保留旧数；已经有数之后重读失败也保留旧数，只有第一次读失败才显示错误。
 */
export function useSpaceStats(spaceId: string, changeKey: string, load: (spaceId: string) => Promise<SpaceStats> = getSpaceStats): { state: StatsState; retry: () => void } {
  const [state, setState] = useState<StatsState>({ status: "loading" });
  const loadRef = useRef(load);
  loadRef.current = load;
  const hasData = useRef(false);
  const run = useRef<{ epoch: number; inFlight: boolean; lastStart: number; dirty: boolean; timer: ReturnType<typeof setTimeout> | null; seenKey: string }>({
    epoch: 0, inFlight: false, lastStart: 0, dirty: false, timer: null, seenKey: changeKey,
  });
  const keyRef = useRef(changeKey);
  keyRef.current = changeKey;
  // fetchNow 读完要按节流再排一次，而 schedule 又要调 fetchNow：经 ref 调，免得两者互相依赖。
  const scheduleRef = useRef<(id: string) => void>(() => {});

  const fetchNow = useCallback((id: string) => {
    const current = run.current;
    if (current.timer) { clearTimeout(current.timer); current.timer = null; }
    current.inFlight = true;
    current.dirty = false;
    current.lastStart = Date.now();
    current.seenKey = keyRef.current;
    const epoch = current.epoch;
    loadRef.current(id).then(
      (value) => {
        if (epoch !== run.current.epoch) return;
        hasData.current = true;
        setState({ status: "ready", value });
      },
      (error: unknown) => {
        if (epoch !== run.current.epoch || hasData.current) return;
        setState({ status: "error", message: "没读到统计", details: detailsOf(error) });
      },
    ).finally(() => {
      if (epoch !== run.current.epoch) return;
      run.current.inFlight = false;
      if (run.current.dirty) scheduleRef.current(id);
    });
  }, []);

  const schedule = useCallback((id: string) => {
    const current = run.current;
    if (current.inFlight) { current.dirty = true; return; }
    if (current.timer) return;
    const wait = Math.max(0, current.lastStart + STATS_REFRESH_MIN_MS - Date.now());
    if (wait === 0) { fetchNow(id); return; }
    current.timer = setTimeout(() => { current.timer = null; fetchNow(id); }, wait);
  }, [fetchNow]);
  scheduleRef.current = schedule;

  // 换了 Space：丢掉旧结果，重新读一次。
  useEffect(() => {
    const current = run.current;
    current.epoch += 1;
    current.inFlight = false;
    current.lastStart = 0;
    hasData.current = false;
    setState({ status: "loading" });
    fetchNow(spaceId);
    return () => {
      current.epoch += 1;
      if (current.timer) { clearTimeout(current.timer); current.timer = null; }
    };
  }, [spaceId, fetchNow]);

  // Space 有变化：节流后重读。
  useEffect(() => {
    if (run.current.seenKey === changeKey) return;
    run.current.seenKey = changeKey;
    schedule(spaceId);
  }, [changeKey, spaceId, schedule]);

  const retry = useCallback(() => {
    if (!hasData.current) setState({ status: "loading" });
    fetchNow(spaceId);
  }, [spaceId, fetchNow]);

  return { state, retry };
}
