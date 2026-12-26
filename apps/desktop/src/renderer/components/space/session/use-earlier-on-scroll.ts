import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type WheelEvent } from "react";
import { EARLIER_PAGES_PER_REQUEST } from "./space-timeline";

/** 离顶部不到这么远、而且不到一屏时，就把更早的内容接上。和主会话区一样（`use-conversation-scroll.ts`）。 */
const AHEAD_MIN_PX = 240;
const UP_KEYS = new Set(["PageUp", "Home", "ArrowUp"]);

type Anchor = {
  readonly node: Element;
  top: number;
  /** 消息流的底边离屏幕上沿多远。那一块被重建了（找不到了）就按它补。 */
  below: number;
  /** 记下时流的块数和挂载起点：读完之后这两个变了，说明内容挂上了，位置补完就不用再记。 */
  shown: number;
  from: number;
};

/**
 * 往上滚到接近顶部时接上更早的内容，不用点按钮。
 *
 * 先挂已经读到、只是没挂载的（`showEarlier`），都挂上了才向服务读上一页（`readPage`）。
 * 一页按事件条数切，工具调用多的一轮要好几页才读得完，中间几页只给收着的那一行添内容，界面上什么都没多，
 * 所以一次一直读到流里多出一块为止（最多 `EARLIER_PAGES_PER_REQUEST` 页），读完再挂上。
 *
 * 只在用户往上滚（滚动、已经在顶部时的滚轮和按键）时触发：打开标签时不自己往回读。
 * 内容接在前面之后视图留在原处：记着触发时屏幕上一块内容的位置，前面的内容变了之后按它的位移把滚动位置补回来。
 * 读回的一页会让最前面那一轮整轮重建（它原来缺前半段，补齐后换了标识），记着的那一块跟着没了，这时按消息流底边的位置补。
 * 已经在最顶上时前面的内容变矮是补不了的（滚动位置不能小于 0），欠着的等前面有了内容再补上。
 * 读失败了不自动再试（否则每个滚动事件都重读一次），等用户点「重试」。
 */
export function useEarlierOnScroll({ scrollRef, streamRef, shown, from, showEarlier, hasEarlier, readPage, onScroll }: {
  scrollRef: RefObject<HTMLElement | null>;
  /** 消息流的容器：它的子元素是一块一块的内容。 */
  streamRef: RefObject<HTMLElement | null>;
  /** 流里现在有多少块（含没挂载的）。读回的一页有没有让界面多出东西，看它变没变。 */
  shown: number;
  /** 从第几块起挂载。 */
  from: number;
  /** 再往前挂一段已加载的内容；前面没有了返回 false。 */
  showEarlier: () => boolean;
  /** 服务那边还有没有更早的一页。 */
  hasEarlier: boolean;
  /** 读上一页。读到了返回 true；读失败、或这一页没并进来返回 false。 */
  readPage: () => Promise<boolean>;
  onScroll: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pagesRead, setPagesRead] = useState(0);
  const run = useRef({ pages: 0, shown: 0, ok: true });
  const anchor = useRef<Anchor | null>(null);
  const lastTop = useRef(0);
  const latest = useRef({ shown, from, hasEarlier, loading, failed, readPage, showEarlier });
  latest.current = { shown, from, hasEarlier, loading, failed, readPage, showEarlier };

  /**
   * 记下屏幕上最靠下的一块内容现在的位置。
   * 不记最上面那一块：读回的一页常常并进它里面（同一轮的前半段），它自己的高度会变，按它补就偏了。
   */
  const mark = useCallback(() => {
    const scroller = scrollRef.current;
    const stream = streamRef.current;
    anchor.current = null;
    if (!scroller || !stream) return;
    const view = scroller.getBoundingClientRect();
    const { shown: markedShown, from: markedFrom } = latest.current;
    const below = stream.getBoundingClientRect().bottom - view.top;
    for (let index = 0; index < stream.children.length; index += 1) {
      const node = stream.children[index] as Element;
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= view.top) continue;
      if (rect.top >= view.bottom) return;
      anchor.current = { node, top: rect.top, below, shown: markedShown, from: markedFrom };
    }
  }, [scrollRef, streamRef]);
  /** 挂一段已加载的内容，视图留在原处。 */
  const reveal = useCallback(() => {
    // 读的过程中一直记着位置，读完接着用：重新记的话，在顶上欠着没补的那一段就丢了。
    if (!latest.current.loading || !anchor.current) mark();
    else { anchor.current.shown = latest.current.shown; anchor.current.from = latest.current.from; }
    const revealed = latest.current.showEarlier();
    if (!revealed) anchor.current = null;
    return revealed;
  }, [mark]);

  // 每次渲染后都看一眼：读回的一页可能只让已挂载的第一块变高，流的块数和挂载起点都没变。没记位置时什么都不做。
  useLayoutEffect(() => {
    const marked = anchor.current;
    const scroller = scrollRef.current;
    const stream = streamRef.current;
    if (!marked) return;
    if (!scroller || !stream) { anchor.current = null; return; }
    const found = marked.node.isConnected;
    const shift = found
      ? marked.node.getBoundingClientRect().top - marked.top
      : stream.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - marked.below;
    const before = scroller.scrollTop;
    // 浏览器自己的滚动锚定可能已经把位置补好了，这时位移是 0，不再写。已经在最顶上还要往上补的也不写。
    if (Math.abs(shift) >= 1 && (shift > 0 || before > 0)) scroller.scrollTop = before + shift;
    const owed = shift - (scroller.scrollTop - before);
    lastTop.current = scroller.scrollTop;
    // 还在读的时候留着，后面的页还要用；读完、内容也挂上了才放掉。
    if (!latest.current.loading && (marked.shown !== shown || marked.from !== from)) { anchor.current = null; return; }
    if (found) return;
    mark();
    const next = anchor.current as Anchor | null;
    if (next) { next.top -= owed; next.below -= owed; }
  });

  const readNext = useCallback(() => {
    run.current.pages += 1;
    void latest.current.readPage().catch(() => false).then((ok) => {
      run.current.ok = ok;
      setPagesRead((count) => count + 1);
    });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在读完一页时跑
  useEffect(() => {
    if (pagesRead === 0) return;
    const state = run.current;
    const now = latest.current;
    if (state.ok && state.shown === now.shown && state.pages < EARLIER_PAGES_PER_REQUEST && now.hasEarlier) { readNext(); return; }
    reveal();
    setLoading(false);
    if (!state.ok) setFailed(true);
  }, [pagesRead]);

  const read = useCallback(() => {
    setLoading(true);
    setFailed(false);
    run.current = { pages: 0, shown: latest.current.shown, ok: true };
    mark();
    readNext();
  }, [readNext, mark]);
  const request = useCallback(() => {
    const now = latest.current;
    if (now.loading || reveal()) return;
    if (now.hasEarlier && !now.failed) read();
  }, [reveal, read]);
  const retry = useCallback(() => { if (!latest.current.loading) read(); }, [read]);

  const handleScroll = useCallback(() => {
    onScroll();
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = scroller.scrollTop;
    const previous = lastTop.current;
    lastTop.current = top;
    // 等着挂上的时候用户又滚了：位置按最新的记。
    if (anchor.current) {
      anchor.current.top = anchor.current.node.getBoundingClientRect().top;
      const stream = streamRef.current;
      if (stream) anchor.current.below = stream.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
    }
    if (top < previous - 1 && top < Math.max(AHEAD_MIN_PX, scroller.clientHeight)) request();
  }, [onScroll, scrollRef, streamRef, request]);
  // 已经停在顶部（或内容不满一屏）时继续往上滚不会有 scroll 事件，用滚轮和按键兜底。
  const handleWheel = useCallback((event: WheelEvent<HTMLElement>) => {
    if (event.deltaY < 0 && (scrollRef.current?.scrollTop ?? 1) <= 0) request();
  }, [scrollRef, request]);
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (!UP_KEYS.has(event.key) || (scrollRef.current?.scrollTop ?? 1) > 0) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    request();
  }, [scrollRef, request]);

  return { loading, failed, retry, onScroll: handleScroll, onWheel: handleWheel, onKeyDown: handleKeyDown };
}
