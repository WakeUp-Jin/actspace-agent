import { memo, useCallback, useState, useSyncExternalStore } from "react";
import type { ActiveTurn } from "./conversation/active-turn";
import { cn } from "./ui/cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/Tooltip";

export type ConversationTurnNavigationItem = {
  id: string;
  input: string;
  reply: string | null;
  pending: boolean;
};

const RAIL_CLASS =
  "pointer-events-none absolute left-2 top-1/2 z-30 -translate-y-1/2";
const RAIL_STACK_CLASS = "flex flex-col gap-0.5";
const RAIL_STACK_DENSE_CLASS =
  "flex h-[min(260px,55vh)] flex-col";
const MARKER_BUTTON_CLASS =
  "group pointer-events-auto flex w-8 items-center border-0 bg-transparent pl-1 focus-visible:outline-none";
const MARKER_BUTTON_DEFAULT_CLASS = "h-3.5";
const MARKER_BUTTON_DENSE_CLASS = "min-h-[2px] flex-1";
const MARKER_CLASS =
  "h-[2px] rounded-act-pill bg-line-strong transition-[width,background-color] duration-(--motion-base) ease-out group-hover:bg-text-main group-focus-visible:bg-text-main motion-reduce:transition-none";
const MARKER_ACTIVE_CLASS = "bg-text-main";
const MARKER_RESTING_CLASS = "w-1.5";
const MARKER_ACTIVE_WIDTH_CLASS = "w-5";
const MARKER_WAVE_WIDTH_CLASSES = ["w-6", "w-5", "w-4", "w-3", "w-2"] as const;
const PREVIEW_CARD_CLASS =
  "w-[min(340px,calc(100vw-64px))] rounded-act-md border border-line bg-surface-raised px-3 py-2.5 text-left shadow-act-popover";
const PREVIEW_INPUT_CLASS =
  "line-clamp-2 whitespace-pre-wrap break-words text-act-sm font-semibold leading-normal text-text-main";
const PREVIEW_REPLY_CLASS =
  "mt-2 border-t border-line pt-2 line-clamp-3 whitespace-pre-wrap break-words text-act-xs leading-normal text-text-muted";

function previewLabel(item: ConversationTurnNavigationItem, number: number | null): string {
  const compactInput = item.input.replace(/\s+/g, " ").trim();
  const suffix = compactInput ? `：${compactInput.slice(0, 48)}` : "";
  return number === null ? `跳到对话${suffix}` : `跳到第 ${number} 轮对话${suffix}`;
}

function useMarkerIndex(items: ConversationTurnNavigationItem[]) {
  const [marker, setMarker] = useState<MarkerPosition | null>(null);
  // 只在补页或删除使原位置失效时重新定位，流式更新不扫描列表。
  if (marker && items[marker.index]?.id !== marker.id) {
    const index = items.findIndex(item => item.id === marker.id);
    setMarker(index < 0 ? null : { id: marker.id, index });
  }
  return [marker?.index ?? null, setMarker] as const;
}

function markerWidthClass(index: number, waveCenterIndex: number | null, active: boolean): string {
  if (waveCenterIndex === null) return active ? MARKER_ACTIVE_WIDTH_CLASS : MARKER_RESTING_CLASS;
  const distance = Math.abs(index - waveCenterIndex);
  const waveWidth = MARKER_WAVE_WIDTH_CLASSES[distance] ?? MARKER_RESTING_CLASS;
  return active && distance > 1 ? MARKER_ACTIVE_WIDTH_CLASS : waveWidth;
}

export function ConversationTurnRail({
  items,
  numbered,
  activeTurn,
  onNavigate,
}: {
  items: ConversationTurnNavigationItem[];
  numbered: boolean;
  activeTurn: ActiveTurn;
  onNavigate: (turnId: string) => void;
}) {
  const dense = items.length > 14;
  const [hoveredIndex, setHovered] = useMarkerIndex(items);
  const [focusedIndex, setFocused] = useMarkerIndex(items);
  const waveCenterIndex = hoveredIndex ?? focusedIndex;

  return (
    <nav className={RAIL_CLASS} aria-label="会话轮次导航" onPointerLeave={() => setHovered(null)}>
      <div className={dense ? RAIL_STACK_DENSE_CLASS : RAIL_STACK_CLASS}>
        {items.map((item, index) => (
          <TurnMarker
            key={item.id}
            item={item}
            index={index}
            number={numbered ? index + 1 : null}
            activeTurn={activeTurn}
            dense={dense}
            waveCenterIndex={waveCenterIndex}
            onNavigate={onNavigate}
            onHover={setHovered}
            onFocus={setFocused}
          />
        ))}
      </div>
    </nav>
  );
}

// 跨过阅读线只更新新旧两个刻度，避免重新构造其余轮次的 Tooltip。
type MarkerPosition = { id: string; index: number };
const TurnMarker = memo(function TurnMarker({
  item, index, number, activeTurn, dense, waveCenterIndex, onNavigate, onHover, onFocus,
}: {
  item: ConversationTurnNavigationItem;
  index: number;
  number: number | null;
  activeTurn: ActiveTurn;
  dense: boolean;
  waveCenterIndex: number | null;
  onNavigate: (turnId: string) => void;
  onHover: (marker: MarkerPosition) => void;
  onFocus: (marker: MarkerPosition | null) => void;
}) {
  const subscribe = useCallback((notify: () => void) => activeTurn.subscribe(item.id, notify), [activeTurn, item.id]);
  const active = useSyncExternalStore(subscribe, () => activeTurn.isActive(item.id));
  const markerWidth = markerWidthClass(index, waveCenterIndex, active);
  return (
    <Tooltip delayDuration={120}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(MARKER_BUTTON_CLASS, dense ? MARKER_BUTTON_DENSE_CLASS : MARKER_BUTTON_DEFAULT_CLASS)}
          aria-label={previewLabel(item, number)}
          aria-current={active ? "location" : undefined}
          onPointerEnter={() => onHover({ id: item.id, index })}
          onFocus={() => onFocus({ id: item.id, index })}
          onBlur={() => onFocus(null)}
          onClick={() => onNavigate(item.id)}
        >
          <span className={cn(MARKER_CLASS, markerWidth, active && MARKER_ACTIVE_CLASS)} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="!max-w-none !select-text !border-0 !bg-transparent !p-0 !shadow-none"
      >
        <div className={PREVIEW_CARD_CLASS}>
          <div className={PREVIEW_INPUT_CLASS}>{item.input}</div>
          <div className={PREVIEW_REPLY_CLASS}>
            {item.reply ?? (item.pending ? "正在执行…" : "本轮没有最终回复")}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
});
