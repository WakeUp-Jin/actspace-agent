import { useCallback, useRef, useState } from "react";
import {
  collapseMountedTurns, expandMountedTurns, fillMountedTurns, MOUNTED_TURNS, openMountedTurns, revealMountedTurn, tailStart, turnIndexOf,
  type MountedTurns,
} from "./mounted-turns";

/**
 * 会话区挂载哪一段轮次（见 `mounted-turns.ts`）。
 *
 * - `openingCount`：打开会话的那一帧挂载末尾几轮。比末尾一段少时，调用方之后用 `fill` 补齐。
 * - `from`：从 `turns[from]` 起挂载。
 * - `revealedBefore`：下标小于它的轮是后来挂回来、补回来的历史，挂载时不播入场动画。
 * - `expand` / `fill` / `collapse` / `reveal` 改了范围返回 true，之后这个组件会重渲染；没有可改的返回 false。
 *
 * 每次渲染的工作量和轮数无关：两个下标各记着上次的位置，只有前插历史、删掉轮次后才重新找一遍。
 */
export function useMountedTurns<Turn extends { readonly id: string }>(sessionId: string | null, turns: readonly Turn[], openingCount = MOUNTED_TURNS) {
  const [state, setState] = useState(() => openMountedTurns(sessionId, turns, openingCount));
  const firstHint = useRef(0);
  const openHint = useRef(0);

  let current = state;
  let from = -1;
  let revealedBefore = -1;
  if (current.sessionId === sessionId && (current.openId !== null || turns.length === 0)) {
    from = turnIndexOf(turns, current.firstId, firstHint);
    revealedBefore = turnIndexOf(turns, current.openId, openHint);
  }
  // 换了会话、这个会话的轮次刚到、记着的轮已经不在了（回退、编辑重发）：重新按打开时的轮数算。
  // 在渲染里直接改，不先把旧的范围画出来一帧。
  if (from < 0 || revealedBefore < 0) {
    current = openMountedTurns(sessionId, turns, openingCount);
    from = turnIndexOf(turns, current.firstId, firstHint);
    revealedBefore = from;
    openHint.current = from;
    setState(current);
  }

  // 下面的回调经 ref 读最新一次渲染的结果，自己保持不变：流式时 `turns` 每批文字都是新数组。
  const live = useRef({ state: current, turns, from });
  live.current = { state: current, turns, from };

  const apply = useCallback((next: MountedTurns) => {
    if (next === live.current.state) return false;
    setState(next);
    return true;
  }, []);
  /** 有没有已加载但没挂载的轮。 */
  const hasHidden = useCallback(() => live.current.from > 0, []);
  /** 末尾一段还没挂齐（打开时只挂了一部分，还没补完）。 */
  const isPartial = useCallback(() => live.current.from > tailStart(live.current.turns.length), []);
  /**
   * 挂载的比末尾一段多时，收回会卸掉的那一段：`first` 是现在挂载的第一轮，`kept` 是收回之后挂载的第一轮。
   * 不比末尾一段多返回 null。
   */
  const surplus = useCallback(() => {
    const now = live.current;
    const start = tailStart(now.turns.length);
    return start > now.from ? { first: now.turns[now.from].id, kept: now.turns[start].id } : null;
  }, []);
  const expand = useCallback(() => apply(expandMountedTurns(live.current.state, live.current.turns, live.current.from)), [apply]);
  const fill = useCallback(() => apply(fillMountedTurns(live.current.state, live.current.turns, live.current.from)), [apply]);
  const collapse = useCallback(() => apply(collapseMountedTurns(live.current.state, live.current.turns, live.current.from)), [apply]);
  /** 把第一个符合条件的轮和它后面的都挂上。点一下才会调用，可以把轮次扫一遍。 */
  const reveal = useCallback((match: (turn: Turn) => boolean) => {
    const now = live.current;
    return apply(revealMountedTurn(now.state, now.turns, now.from, now.turns.findIndex(match)));
  }, [apply]);
  /** 第一个符合条件的轮是不是已加载但没挂载。同样只在点一下、打开卡片时调用。 */
  const isHidden = useCallback((match: (turn: Turn) => boolean) => {
    const index = live.current.turns.findIndex(match);
    return index >= 0 && index < live.current.from;
  }, []);

  return { from, revealedBefore, hasHidden, isPartial, surplus, isHidden, expand, fill, collapse, reveal };
}
