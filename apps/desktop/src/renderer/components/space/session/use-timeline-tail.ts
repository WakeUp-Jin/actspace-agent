import { useCallback, useRef, useState } from "react";
import { earlierStart, mountedFrom, tailStart, type TimelineItem } from "./space-timeline";

/**
 * 时间线挂载哪一段：打开标签时只挂末尾（`tailStart`），之后新来的内容接着挂在后面；
 * 更早的要点「加载更早的」或定位到某一块才挂上。组件按标签换 key 重建，所以每次切回来都从末尾开始。
 *
 * 记的是第一项的 key，不是下标：前面补进更早的一页时下标会变，key 不变。
 * 每次渲染先看上次的下标还对不对，对就不找；只有前插历史之后才从头找一遍。
 */
export function useTimelineTail(timeline: readonly TimelineItem[]) {
  const [firstKey, setFirstKey] = useState<string | null>(null);
  const hint = useRef(0);

  let first = -1;
  if (firstKey !== null) {
    first = timeline[hint.current]?.key === firstKey ? hint.current : timeline.findIndex((item) => item.key === firstKey);
  }
  // 刚有内容，或者记着的那一项已经不在了（回退、编辑重发）：重新从末尾算。在渲染里直接改，不先把整条画出来一帧。
  if (first < 0) {
    first = tailStart(timeline);
    const key = timeline[first]?.key ?? null;
    if (key !== firstKey) setFirstKey(key);
  }
  hint.current = first;
  const from = mountedFrom(timeline, first);

  // 下面的回调经 ref 读最新一次渲染的结果，自己保持不变：流式时 `timeline` 每批文字都是新数组。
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
  /** 把某一项和它后面的都挂上。只在点一下定位时调用，可以把没挂载的那一段扫一遍。 */
  const reveal = useCallback((key: string) => {
    const now = latest.current;
    for (let index = 0; index < now.from; index += 1) if (now.timeline[index]?.key === key) return revealFrom(index);
    return false;
  }, [revealFrom]);

  return { from, showEarlier, reveal };
}
