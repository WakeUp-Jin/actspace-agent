import { useCallback, useEffect, useLayoutEffect, useRef, useState, type WheelEvent as ReactWheelEvent } from "react";
import type { MessageBlock } from "@actspace/shared";
import type { SessionBrowseState } from "../../session/SessionBrowseContext";
import type { ConversationTurnNavigationItem } from "../ConversationTurnRail";
import { useTurnNavigator } from "./TurnNavigator";

// 距顶部小于该距离时预取更早消息，让用户上滑时历史已经接上，而不是撞到顶部再等。
const EARLIER_PRELOAD_THRESHOLD_PX = 240;
const SCROLL_BOTTOM_THRESHOLD_PX = 80;
// 吸顶提问条点回某一轮时，提问卡片顶部留出的距离。
const TURN_JUMP_OFFSET_PX = 8;

export function useConversationScroll({
  sessionId, messages, browse, turnNavigationItems, isInitialComposer, messageScrollMounted, sendScrollRequestId, startTurnEdit,
}: {
  sessionId: string | null;
  messages: readonly MessageBlock[];
  browse: SessionBrowseState | null;
  turnNavigationItems: readonly ConversationTurnNavigationItem[];
  isInitialComposer: boolean;
  messageScrollMounted: boolean;
  sendScrollRequestId: number;
  startTurnEdit: (turnId: string) => void;
}) {
  const historyAnchor = useRef<{ sessionId: string | null; height: number; top: number } | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const messageStackRef = useRef<HTMLDivElement | null>(null);
  const updateConversationViewportRef = useRef<() => void>(() => {});
  // 是否「贴底自动跟随」：流式输出时保持视图贴底；用户向上滚动阅读历史则暂停，
  // 滚回接近底部时恢复（类似 Cursor 的聊天滚动）。只由用户的滚动意图改写：程序写 scrollTop
  // 之后内容可能又涨了，离底部的距离不能反推出「用户离开了底部」。
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  const turnNavigator = useTurnNavigator(turnNavigationItems);
  const { sync: syncTurnNavigator, scrollToTurn, getTurnElement } = turnNavigator;

  const updateConversationViewport = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const scrollable = el.scrollHeight > el.clientHeight + 1;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = !scrollable || distanceFromBottom < SCROLL_BOTTOM_THRESHOLD_PX;
    // 放不满视口时没有可离开的位置，重新跟随；其余情况不碰贴底状态。
    if (!scrollable) stickToBottomRef.current = true;
    // 贴底跟随中，内容比滚动写入涨得更快只是暂时落后，不算离开底部，按钮不闪。
    setIsAwayFromBottom(scrollable && !atBottom && !stickToBottomRef.current);
    syncTurnNavigator(el, scrollable, atBottom);
  }, [syncTurnNavigator]);

  useLayoutEffect(() => {
    updateConversationViewportRef.current = updateConversationViewport;
  }, [updateConversationViewport]);

  const requestEarlier = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el || !browse?.hasEarlier || browse.earlierLoading) return;
    stickToBottomRef.current = false;
    historyAnchor.current = { sessionId, height: el.scrollHeight, top: el.scrollTop };
    void browse.loadEarlier();
  }, [browse, sessionId]);
  // 用户滚动时统一更新贴底状态、回底按钮和当前轮次。
  const handleMessagesScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const top = el.scrollTop;
      const previousTop = lastScrollTopRef.current;
      lastScrollTopRef.current = top;
      const distanceFromBottom = el.scrollHeight - top - el.clientHeight;
      // 上滚暂停跟随。浏览器修正屏外占位高度也可能改变 scrollTop，只有回到底部附近才恢复。
      if (top < previousTop - 1 && distanceFromBottom >= 1) stickToBottomRef.current = false;
      else if (top > previousTop && distanceFromBottom < SCROLL_BOTTOM_THRESHOLD_PX) stickToBottomRef.current = true;
    }
    updateConversationViewport();
    if ((scrollContainerRef.current?.scrollTop ?? Infinity) < EARLIER_PRELOAD_THRESHOLD_PX && !browse?.earlierError) requestEarlier();
  }, [updateConversationViewport, requestEarlier, browse?.earlierError]);
  // 已停在顶部时继续向上滚不会产生 scroll 事件，用 wheel 兜底。
  const handleMessagesWheel = useCallback((event: ReactWheelEvent<HTMLElement>) => {
    // 向上滚轮的意图立刻生效：它的 scroll 事件可能晚于同一帧里的跟随写入。
    if (event.deltaY < 0) stickToBottomRef.current = false;
    if (event.deltaY >= 0 || (scrollContainerRef.current?.scrollTop ?? Infinity) > 0 || browse?.earlierError) return;
    requestEarlier();
  }, [requestEarlier, browse?.earlierError]);

  // 流式输出 / 消息增长时，若仍处于贴底状态则跟随滚动到底部。
  const scrollToBottomIfStuck = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    // 已经在底部就不写：同一帧里 layout effect 和 ResizeObserver 都会来，每帧只留一次真正的滚动写入。
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 1) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    bottomAnchorRef.current?.scrollIntoView?.({ block: "end" });
    el.scrollTop = el.scrollHeight;
    setIsAwayFromBottom(false);
    updateConversationViewportRef.current();
  }, []);

  const navigateToTurn = useCallback((turnId: string) => {
    const scrolled = scrollToTurn(turnId, () => {
      stickToBottomRef.current = false;
      setIsAwayFromBottom(true);
    });
    if (scrolled) updateConversationViewport();
  }, [scrollToTurn, updateConversationViewport]);

  // 吸顶提问条：平滑滚回这一轮（卡片顶部留 8px），可编辑就直接进入编辑（agent-edit-resend-rewind.md §5.3）。
  const jumpToPinnedTurn = useCallback((turnId: string) => {
    const el = scrollContainerRef.current;
    const turnElement = getTurnElement(turnId);
    if (!el || !turnElement) return;
    stickToBottomRef.current = false;
    setIsAwayFromBottom(true);
    const top = el.scrollTop + turnElement.getBoundingClientRect().top - el.getBoundingClientRect().top - TURN_JUMP_OFFSET_PX;
    el.scrollTo?.({ top: Math.max(0, top), behavior: "smooth" });
    startTurnEdit(turnId);
  }, [getTurnElement, startTurnEdit]);

  useEffect(() => {
    if (sendScrollRequestId === 0) {
      return;
    }

    // 发送新消息时强制回到底部并恢复自动跟随。
    scrollToBottom();
  }, [scrollToBottom, sendScrollRequestId]);

  // 切换会话时重置为贴底状态，避免上一会话的「已上滚」状态影响新会话。
  useEffect(() => {
    stickToBottomRef.current = true;
    historyAnchor.current = null;
    setIsAwayFromBottom(false);
  }, [sessionId]);

  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    const el = scrollContainerRef.current;
    if (anchor && anchor.sessionId === sessionId && el && !browse?.earlierLoading) {
      el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
      historyAnchor.current = null;
    } else if (!anchor) scrollToBottomIfStuck();
    updateConversationViewport();
  }, [messages, sessionId, browse?.earlierLoading, scrollToBottomIfStuck, updateConversationViewport]);

  // 已加载的消息填不满视口时没有滚动条，也就不会有上滑动作：继续自动补页直到出现滚动或没有更早消息。
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || el.clientHeight === 0 || browse?.earlierError) return;
    if (el.scrollHeight > el.clientHeight + 1) return;
    // 补页不是用户上滑，保留贴底跟随，避免刚打开会话后流式输出不再自动滚到底。
    const wasStuckToBottom = stickToBottomRef.current;
    requestEarlier();
    stickToBottomRef.current = wasStuckToBottom;
  }, [messages, browse?.hasEarlier, browse?.earlierLoading, browse?.earlierError, requestEarlier]);

  // 同一条 running 消息内部变高时（例如 write_file 持续追加 code preview），
  // messages 引用可能不变；观察消息栈尺寸，保持贴底状态继续跟随尾部。
  // 只在滚动容器 / 消息栈挂载或换掉时重建；最新的回调经 ref 读取，流式每帧更新 messages 不重建观察者。
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const viewport = scrollContainerRef.current;
    const stack = messageStackRef.current;
    if (!viewport) return;

    const observer = new ResizeObserver(() => {
      scrollToBottomIfStuck();
      updateConversationViewportRef.current();
    });
    observer.observe(viewport);
    if (stack) observer.observe(stack);
    return () => observer.disconnect();
  }, [messageScrollMounted, isInitialComposer, scrollToBottomIfStuck]);

  // 屏外轮次首次排版会修正占位高度。阅读时由浏览器保持锚点，贴底与补页由上面的逻辑独占。
  const overflowAnchor = isAwayFromBottom && !browse?.earlierLoading ? "auto" : "none";
  return {
    bottomAnchorRef, scrollContainerRef, messageStackRef, isAwayFromBottom, overflowAnchor,
    turnNavigator, handleMessagesScroll, handleMessagesWheel, requestEarlier, jumpToPinnedTurn, navigateToTurn, scrollToBottom,
  } as const;
}
