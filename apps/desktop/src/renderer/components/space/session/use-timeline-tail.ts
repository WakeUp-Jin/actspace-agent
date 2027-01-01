import { useCallback, useRef, useState } from "react";
import { TAIL_ITEMS, earlierStart, mountedFrom, tailStart, type ViewItem } from "./space-timeline";

/**
 * 消息流挂载哪一段：打开标签时只挂末尾（`tailStart`），新内容接在后面，贴底停稳后收回远处的内容；
 * 更早的要往上滚到接近顶部（`use-earlier-on-scroll.ts`）或定位到某一块才挂上。组件按标签换 key 重建，所以每次切回来都从末尾开始。
 *
 * 记的是第一块的 key，不是下标：前面补进更早的一页时下标会变，key 不变。
 * 每次渲染先看上次的下标还对不对，对就不找；只有前插历史之后才从头找一遍。
 */
export function useTimelineTail(timeline: readonly ViewItem[]) {
  const [firstKey, setFirstKey] = useState<string | null>(null);
  const hint = useRef(0);
  /** 上一次渲染挂了末尾多少块。 */
  const count = useRef(0);

  let first = -1;
  if (firstKey !== null) {
    first = timeline[hint.current]?.key === firstKey ? hint.current : timeline.findIndex((item) => item.key === firstKey);
  }
  if (first < 0) {
    // 刚有内容：从末尾算。记着的那一块不在了（最上面半截的一轮补到开头后换了 key、步骤被收进一行、回退）：
    // 末尾照原来的块数挂，不把已经展开的收回去。在渲染里直接改，不先把整条画出来一帧。
    first = firstKey === null || count.current === 0 ? tailStart(timeline) : Math.max(0, timeline.length - count.current);
    if (timeline[first]?.kind === "divider" && first + 1 < timeline.length) first += 1;
    const key = timeline[first]?.key ?? null;
    if (key !== firstKey) setFirstKey(key);
  }
  hint.current = first;
  count.current = timeline.length - first;
  const from = mountedFrom(timeline, first);

  // 下面的回调经 ref 读最新一次渲染的结果，自己保持不变：时间线重排时引用会变。
  const latest = useRef({ timeline, first, from });
  latest.current = { timeline, first, from };

  const revealFrom = useCallback((index: number) => {
    const now = latest.current;
    let next = Math.max(0, Math.min(index, now.first));
    if (now.timeline[next]?.kind === "divider") next += 1;
    const key = now.timeline[next]?.key;
    if (next >= now.first || key === undefined) return false;
    hint.current = next;
    setFirstKey(key);
    return true;
  }, []);
  /** 再往前挂一段已加载的内容；前面没有了返回 false。 */
  const showEarlier = useCallback(() => revealFrom(earlierStart(latest.current.timeline, latest.current.from)), [revealFrom]);
  /** 把某一块和它后面的都挂上。只在点一下定位时调用，可以把没挂载的那一段扫一遍。 */
  const reveal = useCallback((key: string) => {
    const now = latest.current;
    for (let index = 0; index < now.from; index += 1) if (now.timeline[index]?.key === key) return revealFrom(index);
    return false;
  }, [revealFrom]);

  // 至少多出半页才回收，避免每来一个块就移动边界。只在顶层块之间截断，不拆连续的过程行。
  const cut = timeline.length - TAIL_ITEMS;
  const trimKey = cut - from >= TAIL_ITEMS / 2 ? timeline[cut]?.key : undefined;
  const trim = useCallback((key: string) => {
    const now = latest.current;
    const index = now.timeline.length - TAIL_ITEMS;
    if (index - now.from < TAIL_ITEMS / 2 || now.timeline[index]?.key !== key) return;
    hint.current = index;
    setFirstKey(key);
  }, []);

  return { from, showEarlier, reveal, trimKey, trim };
}
