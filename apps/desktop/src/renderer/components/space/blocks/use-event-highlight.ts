import { useEffect, useRef, useState } from "react";
import { selectSpaceUi, useSpaceView, viewActions, viewStore } from "../model/view-store";

const LIT_MS = 1600;

/**
 * 被「点开看这一条」定位到时：这张卡亮 1.6 秒（`space-lit`）。
 * `onHit` 给了（信）就在命中时调用，并立刻清掉高亮；没给就等亮完再清。返回当前是否在亮。
 */
export function useEventHighlight(spaceId: string, eventKey: string, onHit?: () => void): boolean {
  const nonce = useSpaceView((state) => {
    const highlight = selectSpaceUi(state, spaceId).highlight;
    return highlight && highlight.kind === "message" && highlight.id === eventKey ? highlight.nonce : 0;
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
