import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type WheelEvent } from "react";
import { flushSync } from "react-dom";
import { EARLIER_PAGES_PER_REQUEST } from "./space-timeline";

/** 离顶部不到这么远、而且不到一屏时，就把更早的内容接上。和主会话区一样（`use-conversation-scroll.ts`）。 */
const AHEAD_MIN_PX = 240;
const UP_KEYS = new Set(["PageUp", "Home", "ArrowUp"]);

type Anchor = {
  node: Element;
  /** 这一块的顶边应该在屏幕上的什么位置。 */
  top: number;
  /** 消息流的底边应该在屏幕上的什么位置。那一块被重建了（找不到了）就按它补。 */
  below: number;
  /** 还在读页：补完位置接着记，后面的页还要用。 */
  keep: boolean;
};

/**
 * 往上滚到接近顶部时接上更早的内容，不用点按钮。
 *
 * 先挂已经读到、只是没挂载的（`showEarlier`），都挂上了才向服务读上一页（`readPage`）。
 * 一页按事件条数切，工具调用多的一轮要好几页才读得完，中间几页只给收着的那一行添内容，没有新的块可挂，
 * 所以一次一直读到有东西可挂为止（最多 `EARLIER_PAGES_PER_REQUEST` 页）。
 *
 * 什么时候读：
 * - 用户往上滚（滚动、已经在顶部时的滚轮和按键）。
 * - 挂着的内容不满一屏：没有滚动条也就没有往上滚这个动作，自己往前补，直到出现滚动条。
 *   一页是 100 条事件，有的标签读很多页也凑不满一屏，所以一个标签打开期间自己补的页数有上限，和上面是同一个数。
 *
 * 内容接在前面之后视图留在原处：记着触发时屏幕上一块内容的位置，前面的内容变了之后按它的位移把滚动位置补回来；
 * 记着的那一块被重建了就按消息流底边的位置补。已经在最顶上时前面的内容变矮是补不了的（滚动位置不能小于 0），
 * 欠着的等前面有了内容再补上。读回的一页并进来、挂上、补位置在同一个任务里同步做完，中间不画。
 * 自己往前补的时候不记位置：内容不满一屏，贴着底部就行。
 *
 * 读失败了不自动再试（否则每个滚动事件都重读一次），等用户点「重试」。
 */
export function useEarlierOnScroll({ scrollRef, streamRef, shown, from, showEarlier, hasEarlier, readPage, onScroll }: {
  scrollRef: RefObject<HTMLElement | null>;
  /** 消息流的容器：它的子元素是一块一块的内容。 */
  streamRef: RefObject<HTMLElement | null>;
  /** 流里现在有多少块（含没挂载的）。 */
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
  const [, setPagesRead] = useState(0);
  /** 正在读。和 `loading` 是一回事，但读一开始就是真的，不用等下一次渲染。 */
  const reading = useRef(false);
  const run = useRef({ pages: 0, max: 0, auto: false });
  /** 内容不满一屏时还能自己往前补几页。 */
  const autoLeft = useRef(EARLIER_PAGES_PER_REQUEST);
  /** 出现过滚动条：之后不再自己补。 */
  const filled = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const anchor = useRef<Anchor | null>(null);
  const lastTop = useRef(0);
  const latest = useRef({ hasEarlier, failed, readPage, showEarlier });
  latest.current = { hasEarlier, failed, readPage, showEarlier };

  /**
   * 记下屏幕上最靠下的一块内容现在的位置。
   * 不记最上面那一块：读回的一页常常并进它里面（同一轮的前半段），它自己的高度会变，按它补就偏了。
   */
  const mark = useCallback((keep: boolean) => {
    const scroller = scrollRef.current;
    const stream = streamRef.current;
    anchor.current = null;
    if (!scroller || !stream) return;
    const view = scroller.getBoundingClientRect();
    const below = stream.getBoundingClientRect().bottom - view.top;
    for (let index = 0; index < stream.children.length; index += 1) {
      const node = stream.children[index] as Element;
      const rect = node.getBoundingClientRect();
      if (rect.bottom <= view.top) continue;
      if (rect.top >= view.bottom) return;
      anchor.current = { node, top: rect.top, below, keep };
    }
  }, [scrollRef, streamRef]);

  // 每次渲染后都看一眼：读回的一页可能只让已挂载的第一块变高，流的块数和挂载起点都没变。没记位置时什么都不做。
  useLayoutEffect(() => {
    const marked = anchor.current;
    if (!marked) return;
    const scroller = scrollRef.current;
    const stream = streamRef.current;
    if (!scroller || !stream) { anchor.current = null; return; }
    const edge = scroller.getBoundingClientRect().top;
    const found = marked.node.isConnected;
    const shift = found ? marked.node.getBoundingClientRect().top - marked.top : stream.getBoundingClientRect().bottom - edge - marked.below;
    const before = scroller.scrollTop;
    // 浏览器自己的滚动锚定可能已经把位置补好了，这时位移是 0，不再写。已经在最顶上还要往上补的也不写。
    if (Math.abs(shift) >= 1 && (shift > 0 || before > 0)) scroller.scrollTop = before + shift;
    const owed = shift - (scroller.scrollTop - before);
    lastTop.current = scroller.scrollTop;
    if (!marked.keep) { anchor.current = null; return; }
    if (found) { marked.below = stream.getBoundingClientRect().bottom - edge - owed; return; }
    mark(true);
    const next = anchor.current as Anchor | null;
    if (next) { next.top -= owed; next.below -= owed; }
  });

  /** 挂一段已加载的内容。`sync`：马上提交，位置在同一个任务里补好（不能在 effect 里这样调）。 */
  const reveal = useCallback((sync: boolean) => {
    let revealed = false;
    if (sync) flushSync(() => { revealed = latest.current.showEarlier(); });
    else revealed = latest.current.showEarlier();
    return revealed;
  }, []);

  const finish = useCallback((ok: boolean) => {
    reading.current = false;
    if (anchor.current) anchor.current.keep = false;
    flushSync(() => {
      setLoading(false);
      if (!ok) setFailed(true);
    });
    anchor.current = null;
  }, []);
  const readNext = useCallback(() => {
    run.current.pages += 1;
    if (run.current.auto) autoLeft.current -= 1;
    void latest.current.readPage().catch(() => false).then((ok) => {
      if (!alive.current) return;
      // 这一页并进来之后的流先渲染、提交：下面看到的才是并入之后的。
      flushSync(() => setPagesRead((count) => count + 1));
      const revealed = reveal(true);
      if (!revealed && ok && run.current.pages < run.current.max && latest.current.hasEarlier) readNext();
      else finish(ok);
    });
  }, [reveal, finish]);
  const read = useCallback((max: number, auto: boolean) => {
    reading.current = true;
    run.current = { pages: 0, max, auto };
    if (!auto) mark(true);
    setLoading(true);
    setFailed(false);
    readNext();
  }, [readNext, mark]);

  /** 用户往上滚了：接上更早的内容。 */
  const request = useCallback(() => {
    if (reading.current) return;
    mark(false);
    if (reveal(true)) return;
    anchor.current = null;
    if (latest.current.hasEarlier && !latest.current.failed) read(EARLIER_PAGES_PER_REQUEST, false);
  }, [mark, reveal, read]);
  const retry = useCallback(() => { if (!reading.current) read(EARLIER_PAGES_PER_REQUEST, false); }, [read]);

  // 挂着的内容不满一屏：自己往前补。`shown`、`from` 变了（补上了一段）接着看够不够。
  // 在画出来之前量：已经读到的内容这一帧就补上，不先画一帧半空的。出现过滚动条之后不再量。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变了之后重新量一次
  useLayoutEffect(() => {
    if (filled.current || reading.current || failed) return;
    const scroller = scrollRef.current;
    if (!scroller || scroller.clientHeight === 0) return;
    if (scroller.scrollHeight > scroller.clientHeight + 1) { filled.current = true; return; }
    if (reveal(false)) return;
    if (hasEarlier && autoLeft.current > 0) read(autoLeft.current, true);
  }, [shown, from, loading, failed, hasEarlier]);

  const handleScroll = useCallback(() => {
    onScroll();
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = scroller.scrollTop;
    const previous = lastTop.current;
    lastTop.current = top;
    // 等着内容接上的时候用户又滚了：位置按最新的记。
    const marked = anchor.current;
    const stream = streamRef.current;
    if (marked && stream) {
      if (marked.node.isConnected) marked.top = marked.node.getBoundingClientRect().top;
      marked.below = stream.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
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
