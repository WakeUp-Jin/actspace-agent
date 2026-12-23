import { useCallback, useEffect, useLayoutEffect, useRef, useState, type WheelEvent as ReactWheelEvent } from "react";
import { flushSync } from "react-dom";
import type { MessageBlock } from "@actspace/shared";
import type { SessionBrowseState } from "../../session/SessionBrowseContext";
import type { ConversationTurnNavigationItem } from "../ConversationTurnRail";
import { openingTurns, turnIndexOf } from "./mounted-turns";
import { useTurnNavigator } from "./TurnNavigator";
import type { ConversationTurn } from "./turns";
import { useMountedTurns } from "./use-mounted-turns";

// 距顶部小于该距离时预取更早消息，让用户上滑时历史已经接上，而不是撞到顶部再等。
const EARLIER_PRELOAD_THRESHOLD_PX = 240;
/**
 * 已加载但没挂载的轮不用等 Host，离已挂载内容的顶还有一屏时就挂回下一批：
 * 滚轮一格、Page Up 一页都落在已挂载的内容里，不会先撞到顶、下一次滚动才接上。
 */
function mountAheadPx(el: HTMLElement): number {
  return Math.max(EARLIER_PRELOAD_THRESHOLD_PX, el.clientHeight);
}
const SCROLL_BOTTOM_THRESHOLD_PX = 80;
// 吸顶提问条点回某一轮时，提问卡片顶部留出的距离。
const TURN_JUMP_OFFSET_PX = 8;
// 末尾一段分批补齐时，主线程一直忙（流式）也最多等这么久就补下一批。
const FILL_IDLE_TIMEOUT_MS = 200;

/** 主线程空下来时跑一次，返回取消函数。没有 `requestIdleCallback` 的环境退回定时器。 */
function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run, { timeout: FILL_IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(run, 0);
  return () => window.clearTimeout(handle);
}

/** 键盘焦点、选中的文字落在消息栈里 `kept` 这一轮前面的轮里：那些轮现在不能卸掉。 */
function holdsFocusOrSelection(stack: HTMLElement, kept: HTMLElement): boolean {
  const above = (node: Node | null) => node !== null && stack.contains(node) && !node.contains(kept)
    && (kept.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  if (above(document.activeElement)) return true;
  const selection = document.getSelection();
  return selection !== null && !selection.isCollapsed && (above(selection.anchorNode) || above(selection.focusNode));
}

export function useConversationScroll({
  sessionId, messages, turns, browse, turnNavigationItems, isInitialComposer, messageScrollMounted, sendScrollRequestId, startTurnEdit, turnEditActive,
}: {
  sessionId: string | null;
  messages: readonly MessageBlock[];
  /** `messages` 分成的轮次。只挂载末尾一段（见 `mounted-turns.ts`），调用方从返回的 `mountedFrom` 起渲染。 */
  turns: readonly ConversationTurn[];
  browse: SessionBrowseState | null;
  turnNavigationItems: readonly ConversationTurnNavigationItem[];
  isInitialComposer: boolean;
  messageScrollMounted: boolean;
  sendScrollRequestId: number;
  startTurnEdit: (turnId: string) => void;
  /** 有提问正在原地编辑：它所在的轮不能被收回。 */
  turnEditActive: boolean;
}) {
  // 前面插进内容（Host 补回上一页、挂回没挂载的轮）之前记下的位置，插进去之后用它把视图留在原处。
  // `local`：挂回的是已加载的轮，不用等 Host。
  const historyAnchor = useRef<{ sessionId: string | null; height: number; top: number; local: boolean } | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const messageStackRef = useRef<HTMLDivElement | null>(null);
  const updateConversationViewportRef = useRef<() => void>(() => {});
  // 是否「贴底自动跟随」：流式输出时保持视图贴底；用户向上滚动阅读历史则暂停，
  // 滚回接近底部时恢复（类似 Cursor 的聊天滚动）。只由用户的滚动意图改写：程序写 scrollTop
  // 之后内容可能又涨了，离底部的距离不能反推出「用户离开了底部」。
  const stickToBottomRef = useRef(true);
  // 上一次知道的滚动位置：scroll 事件处理时的，或者跟随逻辑确认在底部时的（见 `scrollToBottomIfStuck`）。
  const lastScrollTopRef = useRef(0);
  const [isAwayFromBottom, setIsAwayFromBottom] = useState(false);
  // 会话区量到过的最高高度，打开下一个会话时用它估第一帧要挂几轮；还没量过是 0。
  // 取最高值：输入框里有多行草稿时会话区会矮一截，换到下一个会话又变高，按矮的估会填不满。
  const viewportHeight = useRef(0);
  const turnEditActiveRef = useRef(turnEditActive);
  turnEditActiveRef.current = turnEditActive;
  const {
    from: mountedFrom, revealedBefore, hasHidden, isPartial, surplus, isHidden, expand, fill, collapse, reveal,
  } = useMountedTurns(sessionId, turns, openingTurns(viewportHeight.current));
  // 导航项只有用户轮：已挂载的第一个用户轮是其中第几项。往后找到第一个用户轮就停，项的位置记着上次的，不扫整个列表。
  const navigationHint = useRef(0);
  let navigationFrom = 0;
  if (mountedFrom > 0) {
    let first = mountedFrom;
    while (first < turns.length && !turns[first].user) first += 1;
    navigationFrom = first < turns.length ? Math.max(0, turnIndexOf(turnNavigationItems, turns[first].id, navigationHint)) : turnNavigationItems.length;
  }
  const turnNavigator = useTurnNavigator(turnNavigationItems, navigationFrom);
  const { sync: syncTurnNavigator, scrollToTurn, getTurnElement } = turnNavigator;
  const lastTurnId = turns.length > 0 ? turns[turns.length - 1].id : null;
  const seenLastTurnId = useRef(lastTurnId);

  const updateConversationViewport = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    viewportHeight.current = Math.max(viewportHeight.current, el.clientHeight);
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
    historyAnchor.current = { sessionId, height: el.scrollHeight, top: el.scrollTop, local: false };
    void browse.loadEarlier();
  }, [browse, sessionId]);
  // 往上要更早的内容。已加载但没挂载的轮先挂回一批，不用问 Host；都挂上了才向 Host 要上一页（上次读失败了就等用户点重试）。
  // `fromScroll`：用户滚动触发的，同步提交，记下的位置和挂回来之后的高度之间不隔着别的滚动。
  const showEarlier = useCallback((fromScroll: boolean) => {
    if (!hasHidden()) {
      if (!browse?.earlierError) requestEarlier();
      return;
    }
    const el = scrollContainerRef.current;
    // 用户在看上面的内容：记下位置，挂回来之后留在原处。跟着底部的时候不记，挂回来之后照常滚到底。
    if (el && !stickToBottomRef.current) historyAnchor.current = { sessionId, height: el.scrollHeight, top: el.scrollTop, local: true };
    let expanded = false;
    if (fromScroll) flushSync(() => { expanded = expand(); });
    else expanded = expand();
    if (!expanded) historyAnchor.current = null;
  }, [browse?.earlierError, requestEarlier, sessionId, hasHidden, expand]);
  // 用户滚动时统一更新贴底状态、回底按钮和当前轮次。
  const handleMessagesScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const top = el.scrollTop;
      const previousTop = lastScrollTopRef.current;
      lastScrollTopRef.current = top;
      const distanceFromBottom = el.scrollHeight - top - el.clientHeight;
      // 上滚暂停跟随：位置比上一次知道的小，而且不在底部。浏览器修正屏外占位高度也可能改变 scrollTop，只有回到底部附近才恢复。
      if (top < previousTop - 1 && distanceFromBottom >= 1) stickToBottomRef.current = false;
      else if (top > previousTop && distanceFromBottom < SCROLL_BOTTOM_THRESHOLD_PX) stickToBottomRef.current = true;
    }
    updateConversationViewport();
    if (!el) return;
    // 没挂载的轮只在用户离开底部往上看时挂回，和回底按钮出现、浏览器滚动锚定打开是同一个条件：
    // 跟着底部时末尾一段就够，刚收回的轮不会被下一个滚动事件挂回来；挂回来的轮随后修正高度，也有滚动锚定把位置补上。
    const awayFromBottom = !stickToBottomRef.current && el.scrollHeight - el.scrollTop - el.clientHeight >= SCROLL_BOTTOM_THRESHOLD_PX;
    const wantsEarlier = hasHidden() ? awayFromBottom && el.scrollTop < mountAheadPx(el) : el.scrollTop < EARLIER_PRELOAD_THRESHOLD_PX;
    if (wantsEarlier) showEarlier(true);
  }, [updateConversationViewport, hasHidden, showEarlier]);
  // 已停在顶部时继续向上滚不会产生 scroll 事件，用 wheel 兜底。
  const handleMessagesWheel = useCallback((event: ReactWheelEvent<HTMLElement>) => {
    // 向上滚轮的意图立刻生效：它的 scroll 事件可能晚于同一帧里的跟随写入。
    if (event.deltaY < 0) stickToBottomRef.current = false;
    if (event.deltaY >= 0 || (scrollContainerRef.current?.scrollTop ?? Infinity) > 0) return;
    showEarlier(true);
  }, [showEarlier]);

  // 流式输出 / 消息增长时，若仍处于贴底状态则跟随滚动到底部。
  const scrollToBottomIfStuck = useCallback(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    // 已经在底部就不写：同一帧里 layout effect 和 ResizeObserver 都会来，每帧只留一次真正的滚动写入。
    if (el.scrollHeight - el.scrollTop - el.clientHeight >= 1) el.scrollTop = el.scrollHeight;
    // 跟随着的时候，这里看到的位置就是底部，记下来给 scroll 事件比。回复里某一块变矮时（公式渲染出来比源码矮），
    // 浏览器把 scrollTop 收回到新的底部，那次 scroll 事件下一帧才到，到的时候内容可能又变高了：
    // 拿它和更早的位置比，就成了「位置变小、不在底部」，会被当成用户往上滚。
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    // 回到底部之后，往上翻时记下的位置不再恢复。
    historyAnchor.current = null;
    bottomAnchorRef.current?.scrollIntoView?.({ block: "end" });
    el.scrollTop = el.scrollHeight;
    setIsAwayFromBottom(false);
    updateConversationViewportRef.current();
    collapse();
  }, [collapse]);

  const navigateToTurn = useCallback((turnId: string) => {
    const jump = () => scrollToTurn(turnId, () => {
      stickToBottomRef.current = false;
      setIsAwayFromBottom(true);
    });
    // 这一轮还没挂载：同步把它和它后面的轮挂上，再滚过去。
    const revealTurn = () => {
      let revealed = false;
      flushSync(() => { revealed = reveal((turn) => turn.id === turnId); });
      return revealed;
    };
    if (jump() || (revealTurn() && jump())) updateConversationViewport();
  }, [scrollToTurn, reveal, updateConversationViewport]);

  // 批注要定位的回复可能在没挂载的轮里：先问它是不是已加载、只是没挂载，要滚过去时再把它所在的轮挂上。
  const isMessageHidden = useCallback((messageId: string) => (
    isHidden((turn) => turn.messages.some((message) => message.id === messageId))
  ), [isHidden]);
  /** 把这条消息所在的轮同步挂上。本来就挂着、找不到这条消息，返回 false。 */
  const revealMessage = useCallback((messageId: string) => {
    let revealed = false;
    flushSync(() => { revealed = reveal((turn) => turn.messages.some((message) => message.id === messageId)); });
    // 调用方接着要滚到这条消息，它在原来挂载的范围上面：先停掉跟随，否则内容变高后视图又被拉回底部。
    if (revealed) stickToBottomRef.current = false;
    return revealed;
  }, [reveal]);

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
    // 跟着底部的时候来了新的一轮：收回到末尾一段，一直聊下去挂载的轮数也不涨。
    // 往上翻着看的时候不收，正在看的轮不能被卸掉。
    if (seenLastTurnId.current !== lastTurnId) {
      seenLastTurnId.current = lastTurnId;
      if (stickToBottomRef.current && !historyAnchor.current) collapse();
    }
    const anchor = historyAnchor.current;
    const el = scrollContainerRef.current;
    if (anchor && anchor.sessionId === sessionId && el && (anchor.local || !browse?.earlierLoading)) {
      const top = anchor.top + el.scrollHeight - anchor.height;
      // 浏览器自己的滚动锚定可能已经把位置补好了，这时不再写。
      if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top;
      historyAnchor.current = null;
    } else if (!anchor) scrollToBottomIfStuck();
    updateConversationViewport();
  }, [messages, sessionId, browse?.earlierLoading, mountedFrom, lastTurnId, collapse, scrollToBottomIfStuck, updateConversationViewport]);

  // 挂载的轮填不满视口时没有滚动条，也就不会有上滑动作：继续自动往上补，直到出现滚动或没有更早消息。
  // 还有没挂载的轮时多留一点：能滚的距离不到回底按钮出现的距离，滚动时就永远等不到挂回的条件。
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || el.clientHeight === 0) return;
    if (el.scrollHeight > el.clientHeight + (hasHidden() ? SCROLL_BOTTOM_THRESHOLD_PX : 1)) return;
    // 补页不是用户上滑，保留贴底跟随，避免刚打开会话后流式输出不再自动滚到底。
    const wasStuckToBottom = stickToBottomRef.current;
    showEarlier(false);
    stickToBottomRef.current = wasStuckToBottom;
  }, [messages, mountedFrom, browse?.hasEarlier, browse?.earlierLoading, hasHidden, showEarlier]);

  // 打开会话的那一帧只挂了视口里放得下的几轮（`openingTurns`）：主线程空下来再把末尾一段补齐，一次一批。
  // 只在跟着底部时补：上面多出来的高度，跟随写入和 ResizeObserver 会在画出来之前滚回底部。用户已经往上看了就停下，
  // 之后由滚动时的挂回接手；回到底部再接着补（`settleAtBottom`）。
  const cancelFill = useRef<(() => void) | null>(null);
  const scheduleFill = useCallback(() => {
    if (cancelFill.current || !isPartial()) return;
    cancelFill.current = whenIdle(() => {
      cancelFill.current = null;
      if (stickToBottomRef.current && !historyAnchor.current) fill();
    });
  }, [isPartial, fill]);
  // 每补一批 `mountedFrom` 变一次，接着排下一批。
  useEffect(() => {
    scheduleFill();
  }, [sessionId, mountedFrom, scheduleFill]);
  useEffect(() => () => {
    cancelFill.current?.();
    cancelFill.current = null;
  }, []);

  // 滚动停下来时人在最底下：翻回来的轮收回到末尾一段，这之后流式的每一帧不再带着它们。
  // 滚动事件本身不收：拖着滚动条、触控板还在惯性滚动的时候卸掉上面的内容，滚动条会在手底下变长。
  // 例外是流式时按着滚动条停在最底下不松手：跟随写入也算一次滚动停下，这时会收，视图不动。
  const settleAtBottom = useCallback(() => {
    if (!stickToBottomRef.current || historyAnchor.current) return;
    if (isPartial()) {
      scheduleFill();
      return;
    }
    const range = surplus();
    // 正在编辑的提问可能就在要卸掉的轮里，编辑完再说。
    if (!range || turnEditActiveRef.current) return;
    const el = scrollContainerRef.current;
    const stack = messageStackRef.current;
    const first = getTurnElement(range.first);
    const kept = getTurnElement(range.kept);
    if (!el || !stack || !first || !kept) return;
    // 离最底下还差一点也不收：收回之后跟随会把视图拉到底，等于替用户滚了一下。下一次内容变高、来了新的一轮时再收。
    if (el.scrollHeight - el.scrollTop - el.clientHeight >= 1) return;
    if (holdsFocusOrSelection(stack, kept)) return;
    // 末尾一段自己要有滚动的余地：不够的话收回之后会被上面的自动补挂回来，一收一挂停不下来。
    // `scrollHeight` 取过整，多留 1px。
    const removed = kept.getBoundingClientRect().top - first.getBoundingClientRect().top;
    if (el.scrollHeight - removed <= el.clientHeight + SCROLL_BOTTOM_THRESHOLD_PX + 1) return;
    collapse();
  }, [isPartial, scheduleFill, surplus, getTurnElement, collapse]);
  // React 18 没有 onScrollEnd，直接监听。Chrome 157 里量的：滚轮每一格、键盘滚完、松开滚动条各发一次（拖着的时候不发）；
  // 触控板惯性没量过，按规范是滚完才发。跟随写入的 scrollTop 每次也发一次，所以上面先查不用读布局的条件。
  // 滚动容器在消息加载出来之前不挂载，挂上了再监听。
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.addEventListener("scrollend", settleAtBottom);
    return () => el.removeEventListener("scrollend", settleAtBottom);
  }, [messageScrollMounted, settleAtBottom]);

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
    bottomAnchorRef, scrollContainerRef, messageStackRef, isAwayFromBottom, overflowAnchor, mountedFrom, revealedBefore,
    turnNavigator, handleMessagesScroll, handleMessagesWheel, requestEarlier, jumpToPinnedTurn, navigateToTurn, isMessageHidden, revealMessage, scrollToBottom,
  } as const;
}
