import { useEffect, type RefObject } from "react";

/** 滚动停稳才读一次边界位置。贴底跟随有 80px 容差，回收只允许在最底下。 */
export function useTrimAtBottom(
  scrollRef: RefObject<HTMLElement | null>,
  streamRef: RefObject<HTMLElement | null>,
  key: string | undefined,
  trim: (key: string) => void,
) {
  useEffect(() => {
    const scroller = scrollRef.current;
    const stream = streamRef.current;
    if (!scroller || !stream || key === undefined) return;
    const check = () => {
      const doc = stream.ownerDocument;
      if (doc.hidden || stream.contains(doc.activeElement) || doc.getSelection()?.isCollapsed === false) return;
      const height = scroller.clientHeight;
      if (!height || Math.abs(scroller.scrollHeight - scroller.scrollTop - height) > 2) return;
      const marker = stream.querySelector<HTMLElement>(":scope > [data-space-trim]");
      const kept = marker?.nextElementSibling;
      if (!kept || marker?.dataset.spaceTrim !== key) return;
      // 留足一屏缓冲，收回后的滚动事件不会立刻触发向上补页。
      if (kept.getBoundingClientRect().top >= scroller.getBoundingClientRect().top - Math.max(240, height) - 16) return;
      trim(key);
    };
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(check, 350);
    };
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", schedule);
      clearTimeout(timer);
    };
  }, [scrollRef, streamRef, key, trim]);
}
