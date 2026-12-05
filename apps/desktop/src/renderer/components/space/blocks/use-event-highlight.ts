import { useEffect, useRef, useState } from "react";
import { selectSpaceUi, useSpaceView, viewActions, viewStore } from "../model/view-store";

const LIT_MS = 1600;

/**
 * 被「点开看这一条」定位到时：这张卡亮 1.6 秒（`space-lit`）。
 * `eventKey` 可以给多个：派活行同时认自己和合进它的那封信（动态面板点那封信，落到派活行）。
 * `onHit` 给了（要展开的行）就在命中时调用，并立刻清掉高亮；没给就等亮完再清。返回当前是否在亮。
 */
export function useEventHighlight(spaceId: string, eventKey: string | readonly string[], onHit?: () => void): boolean {
  const nonce = useSpaceView((state) => {
    const highlight = selectSpaceUi(state, spaceId).highlight;
    if (!highlight || highlight.kind !== "message") return 0;
    return (typeof eventKey === "string" ? highlight.id === eventKey : eventKey.includes(highlight.id)) ? highlight.nonce : 0;
  });
  const [lit, setLit] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hit = useRef(onHit);
  hit.current = onHit;
  const handled = useRef(0);

  useEffect(() => {
    if (nonce === 0 || handled.current === nonce) return;
    handled.current = nonce;
    setLit(true);
    clearTimeout(timer.current);
    if (hit.current) {
      hit.current();
      viewActions.clearHighlight(spaceId);
    }
    timer.current = setTimeout(() => {
      setLit(false);
      const current = selectSpaceUi(viewStore.getState(), spaceId).highlight;
      if (current && current.nonce === nonce) viewActions.clearHighlight(spaceId);
    }, LIT_MS);
  }, [nonce, spaceId]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return lit;
}
