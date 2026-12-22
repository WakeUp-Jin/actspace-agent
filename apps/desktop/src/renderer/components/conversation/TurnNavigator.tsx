import { memo, useCallback, useRef, useState } from "react";
import { ConversationTurnRail, type ConversationTurnNavigationItem } from "../ConversationTurnRail";
import { createActiveTurn, type ActiveTurn } from "./active-turn";
import { useTurnElements } from "./use-turn-elements";
import { pickActiveTurnId } from "./turns";

const TURN_RAIL_MIN_TURNS = 3;
const TURN_RAIL_MIN_VIEWPORT_WIDTH_PX = 640;

/**
 * 轮次导航的状态：每轮的 DOM 位置、当前高亮哪一轮、左侧导航条是否显示。
 * 贴底和滚动由 ConversationView 管，滚动后调 `sync` 更新这里。
 * `mountedFrom`：`items` 里从这一项起才挂载了（会话区只挂载末尾一段），找当前轮时不看它前面的。
 */
export function useTurnNavigator(items: readonly ConversationTurnNavigationItem[], mountedFrom = 0) {
  const { setTurnElement, getTurnElement } = useTurnElements();
  const cursor = useRef(0);
  const [railVisible, setRailVisible] = useState(false);
  const [activeTurn] = useState(createActiveTurn);
  // `sync` 经 ref 读最新的列表，自己不跟着换：流式时每来一批文字列表都可能是新的，
  // 依赖它的滚动回调和导航刻度的 `onNavigate` 才能保持不变。
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const mountedFromRef = useRef(mountedFrom);
  mountedFromRef.current = mountedFrom;

  const sync = useCallback((viewport: HTMLElement, scrollable: boolean, atBottom: boolean) => {
    const items = itemsRef.current;
    const visible = scrollable && items.length >= TURN_RAIL_MIN_TURNS && viewport.clientWidth >= TURN_RAIL_MIN_VIEWPORT_WIDTH_PX;
    setRailVisible(visible);
    if (!visible) return;

    if (atBottom) {
      cursor.current = items.length - 1;
      activeTurn.select(items[cursor.current].id);
      return;
    }

    const viewportRect = viewport.getBoundingClientRect();
    const readingLine = viewportRect.top + Math.min(viewport.clientHeight * 0.32, 180);
    activeTurn.select(pickActiveTurnId(items, (turnId) => getTurnElement(turnId)?.getBoundingClientRect().top, readingLine, cursor, mountedFromRef.current));
  }, [getTurnElement, activeTurn]);

  /** 滚到某一轮的顶部。这一轮还没挂载时什么也不做，返回 false；`beforeScroll` 在滚动前调用。 */
  const scrollToTurn = useCallback((turnId: string, beforeScroll: () => void) => {
    const turnElement = getTurnElement(turnId);
    if (!turnElement) return false;
    beforeScroll();
    activeTurn.select(turnId);
    turnElement.scrollIntoView({ block: "start" });
    return true;
  }, [getTurnElement, activeTurn]);

  return { railVisible, activeTurn, sync, setTurnElement, getTurnElement, scrollToTurn };
}

// memo：流式时 ConversationView 每来一批文字都重渲染，导航项和回调没变就不进这里。
export const TurnNavigator = memo(function TurnNavigator({
  items,
  numbered,
  visible,
  activeTurn,
  onNavigate,
}: {
  items: ConversationTurnNavigationItem[];
  numbered: boolean;
  visible: boolean;
  activeTurn: ActiveTurn;
  onNavigate: (turnId: string) => void;
}) {
  if (!visible) return null;
  return <ConversationTurnRail items={items} numbered={numbered} activeTurn={activeTurn} onNavigate={onNavigate} />;
});
