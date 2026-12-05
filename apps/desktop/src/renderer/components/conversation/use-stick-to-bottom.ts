import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const SCROLL_BOTTOM_THRESHOLD_PX = 80;
/** `release()` 之后最多这么久不恢复贴底，够一次平滑滚动离开底部。 */
const RELEASE_MS = 1000;

/**
 * 贴底跟随：内容增长（流式输出、消息变高）时停在底部；用户上滑阅读时暂停，滚回接近底部时恢复。
 * `contentKey` 变化（换了消息列表）时按当前状态跟随一次；同一条消息内部变高由 ResizeObserver 兜住。
 * 主会话的 ConversationView 还要处理轮次导航和向上补页，保留自己的实现；右栏这类简单列表用这个。
 */
export function useStickToBottom(contentKey: unknown) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stuckRef = useRef(true);
  const releasedRef = useRef(false);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [awayFromBottom, setAwayFromBottom] = useState(false);

  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const scrollable = el.scrollHeight > el.clientHeight + 1;
    const atBottom = !scrollable || el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_BOTTOM_THRESHOLD_PX;
    if (releasedRef.current && !atBottom) {
      // 已经滚离底部，暂停贴底的任务完成，回到正常判断。
      releasedRef.current = false;
      clearTimeout(releaseTimer.current);
    }
    stuckRef.current = atBottom && !releasedRef.current;
    setAwayFromBottom(scrollable && !atBottom);
  }, []);

  const followIfStuck = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !stuckRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    releasedRef.current = false;
    clearTimeout(releaseTimer.current);
    stuckRef.current = true;
    setAwayFromBottom(false);
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  /**
   * 暂停贴底：要滚到中间某一条（定位、高亮）时先调，免得目标展开后内容变高把滚动顶回底部。
   * 平滑滚动起步时还在底部附近，`update()` 会把贴底改回来，所以暂停一直持续到离开底部；
   * 目标本来就在底部、根本不用滚时，最多 1 秒后恢复正常判断。
   */
  const release = useCallback(() => {
    releasedRef.current = true;
    stuckRef.current = false;
    clearTimeout(releaseTimer.current);
    releaseTimer.current = setTimeout(() => {
      releasedRef.current = false;
      update();
    }, RELEASE_MS);
  }, [update]);
  useEffect(() => () => clearTimeout(releaseTimer.current), []);

  useLayoutEffect(() => {
    followIfStuck();
    update();
  }, [contentKey, followIfStuck, update]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      followIfStuck();
      update();
    });
    if (scrollRef.current) observer.observe(scrollRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [followIfStuck, update]);

  return { scrollRef, contentRef, awayFromBottom, onScroll: update, scrollToBottom, release };
}
