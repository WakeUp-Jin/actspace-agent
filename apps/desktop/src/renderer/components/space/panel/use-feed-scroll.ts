import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** 往上找最近的可滚动祖先（外壳给面板包的 overflow-y-auto）。 */
export function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

const NEAR_BOTTOM_PX = 48;

/**
 * 动态是按时间升序排的，最新的在底部：
 * 第一次有内容滚到底；新行到达时，原来就在底部的跟着滚；上滑加载更早的（顶部多出行）保持原来看的位置不跳。
 */
export function useFeedScroll(rootRef: RefObject<HTMLElement | null>, firstKey: string | undefined, lastKey: string | undefined): void {
  const last = useRef<{ first: string | undefined; last: string | undefined; height: number; started: boolean }>({
    first: undefined, last: undefined, height: 0, started: false,
  });
  const atBottom = useRef(true);

  useEffect(() => {
    const scroller = scrollParentOf(rootRef.current);
    if (!scroller) return;
    const onScroll = () => { atBottom.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= NEAR_BOTTOM_PX; };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [rootRef]);

  useLayoutEffect(() => {
    const scroller = scrollParentOf(rootRef.current);
    const prev = last.current;
    if (!scroller) { last.current = { first: firstKey, last: lastKey, height: 0, started: prev.started }; return; }
    if (!prev.started && lastKey !== undefined) {
      scroller.scrollTop = scroller.scrollHeight;
      atBottom.current = true;
      prev.started = true;
    } else if (prev.first !== firstKey && prev.last === lastKey && prev.first !== undefined) {
      scroller.scrollTop += scroller.scrollHeight - prev.height;
    } else if (prev.last !== lastKey && atBottom.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    last.current = { first: firstKey, last: lastKey, height: scroller.scrollHeight, started: prev.started };
  });
}

/** 哨兵进入视野就调 `onReach`（上滑加载更早的）。`watch` 变了重新观察，这样加载完仍在视野里会接着加载。 */
export function useReachTop(ref: RefObject<HTMLElement | null>, enabled: boolean, onReach: () => void, watch: unknown): void {
  const callback = useRef(onReach);
  callback.current = onReach;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) callback.current();
    }, { rootMargin: "80px 0px 0px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled, watch]);
}
