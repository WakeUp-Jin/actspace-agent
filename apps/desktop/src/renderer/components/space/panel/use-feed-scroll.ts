import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SpaceEvent } from "../model/space-selectors";
import type { SpaceStore } from "../model/space-store";

/** 新动态插在顶部，只补偿旧首行上方新增的高度。底部翻页和推送同时完成也不计入旧页的高度。 */
export function useFeedScroll(rows: readonly SpaceEvent[], filterKey: string) {
  const scroller = useRef<HTMLDivElement>(null);
  const previous = useRef<{ filter: string; head: HTMLElement | null }>({ filter: filterKey, head: null });
  const [pending, setPending] = useState(0);
  const latest = () => {
    if (scroller.current) scroller.current.scrollTop = 0;
    setPending(0);
  };
  const first = rows[0]?.key;
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const before = previous.current;
    const head = first ? root.querySelector<HTMLElement>("[data-feed-row]") : null;
    previous.current = { filter: filterKey, head };
    if (before.filter !== filterKey || root.scrollTop <= 1) {
      root.scrollTop = 0;
      setPending(0);
    } else if (head && before.head && root.contains(before.head) && head !== before.head) {
      const inserted = rows.findIndex((row) => row.key === before.head?.dataset.feedRow);
      if (inserted <= 0) return;
      root.scrollTop += before.head.offsetTop - head.offsetTop;
      setPending((count) => count + inserted);
    }
  }, [first, filterKey, rows]);
  return { scroller, pending, latest, onScroll: () => {
    if (pending && scroller.current && scroller.current.scrollTop <= 1) setPending(0);
  } };
}

// 很少参与的成员可能连续多页都没有命中，限制无滚动时连续自动取页的次数。
const AUTO_PAGES = 12;

export function useEarlierFeed(store: SpaceStore | null, before: number | undefined, loading: boolean, filterKey: string) {
  const sentinel = useRef<HTMLDivElement>(null);
  const [failedAt, setFailedAt] = useState<number>();
  const [paused, setPaused] = useState(false);
  const remaining = useRef(AUTO_PAGES);
  const busy = useRef(false);
  const failed = before !== undefined && failedAt === before;
  const load = async () => {
    if (!store || busy.current || loading || before === undefined) return;
    busy.current = true;
    setFailedAt(undefined);
    const loaded = await store.loadEarlier();
    busy.current = false;
    if (!loaded) setFailedAt(before);
  };
  const retry = () => {
    remaining.current = AUTO_PAGES;
    setPaused(false);
    void load();
  };

  const request = useRef(load);
  request.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 换了筛选重新给一屏补页额度
  useEffect(() => {
    remaining.current = AUTO_PAGES;
    setPaused(false);
  }, [filterKey]);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || before === undefined || loading || failed || paused || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) { remaining.current = AUTO_PAGES; return; }
      if (remaining.current <= 0) { setPaused(true); return; }
      remaining.current--;
      void request.current();
    }, { root: el.parentElement, rootMargin: "0px 0px 80px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [before, loading, failed, paused]);
  return { sentinel, failed, paused, retry };
}
