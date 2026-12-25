import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";

// 和左侧会话栏的行提示同一个延时。
const DELAY_MS = 350;
// 菜单左右至少留出这么宽，提示才放到侧面。
const MIN_SIDE_SPACE = 220;
// 菜单关闭后这么久以内的聚焦算「还焦点」。
const REFOCUS_MS = 100;

type Placement = { side: "top" | "bottom" | "left" | "right"; sideOffset: number };
const ABOVE: Placement = { side: "top", sideOffset: 8 };

/** 菜单行的提示不能盖住别的行：优先放菜单侧面，两侧都放不下（窄窗口）就放到整个菜单的下方或上方。只在提示打开时量一次。 */
function placeOutsideMenu(row: HTMLElement): Placement {
  const menu = row.closest('[role="menu"]');
  if (!menu) return ABOVE;
  const box = menu.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  const right = window.innerWidth - box.right;
  if (right >= MIN_SIDE_SPACE) return { side: "right", sideOffset: 8 };
  if (box.left >= MIN_SIDE_SPACE) return { side: "left", sideOffset: 8 };
  return window.innerHeight - box.bottom >= box.top
    ? { side: "bottom", sideOffset: box.bottom - item.bottom + 4 }
    : { side: "top", sideOffset: item.top - box.top + 4 };
}

function useDelayedOpen() {
  const [placement, setPlacement] = useState<Placement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setPlacement(null);
  }, []);
  const show = useCallback((place: () => Placement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPlacement(place()), DELAY_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { placement, show, hide };
}

function PathContent({ path, placement, onEscape }: { path: string; placement: Placement; onEscape?: () => void }) {
  return (
    <TooltipContent
      {...placement}
      align="start"
      onEscapeKeyDown={onEscape}
      className="pointer-events-none max-w-[min(360px,var(--radix-tooltip-content-available-width))] font-mono font-normal [overflow-wrap:anywhere]"
    >
      {path}
    </TooltipContent>
  );
}

/**
 * 菜单里一行路径的完整提示。菜单的指针移动和键盘上下都是把焦点给到这一行，所以只看焦点。
 * 提示打开时 Esc 先到提示这一层，这里同时关掉菜单，保持按一次就关菜单。
 */
export function MenuItemPathTooltip({ path, onCloseMenu, children }: { path: string; onCloseMenu: () => void; children: ReactElement }) {
  const { placement, show, hide } = useDelayedOpen();
  return (
    <Tooltip open={placement !== null} onOpenChange={(next) => { if (!next) hide(); }} disableHoverableContent>
      <TooltipTrigger
        asChild
        onFocus={(event) => {
          const row = event.currentTarget;
          show(() => placeOutsideMenu(row));
        }}
        onBlur={hide}
      >
        {children}
      </TooltipTrigger>
      <PathContent path={path} placement={placement ?? ABOVE} onEscape={onCloseMenu} />
    </Tooltip>
  );
}

/**
 * 菜单触发按钮上的路径提示：悬浮或键盘聚焦时出现。菜单打开时不显示；
 * 菜单关闭后焦点回到按钮，那一次聚焦不弹。没有路径时只渲染按钮。
 */
export function TriggerPathTooltip({ path, menuOpen, children }: { path: string | null; menuOpen: boolean; children: ReactElement }) {
  const { placement, show, hide } = useDelayedOpen();
  const menuClosedAt = useRef(-Infinity);
  useEffect(() => {
    if (!menuOpen) return;
    hide();
    return () => { menuClosedAt.current = performance.now(); };
  }, [menuOpen, hide]);
  const visible = placement !== null && !menuOpen && path !== null;
  return (
    <Tooltip open={visible} onOpenChange={(next) => { if (!next) hide(); }} disableHoverableContent>
      <TooltipTrigger
        asChild
        onPointerEnter={() => show(() => ABOVE)}
        onPointerLeave={hide}
        onFocus={() => {
          // 菜单关闭时还焦点发生在紧接着的一个宏任务里。
          if (performance.now() - menuClosedAt.current > REFOCUS_MS) show(() => ABOVE);
        }}
        onBlur={hide}
      >
        {children}
      </TooltipTrigger>
      {path !== null ? <PathContent path={path} placement={placement ?? ABOVE} /> : null}
    </Tooltip>
  );
}
