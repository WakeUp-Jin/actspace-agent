import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "./ui/cn";

type SplitSide = "left" | "right";

type SplitPanelBounds = {
  minWidth: number;
  maxWidth: number;
};

type DragState = {
  pointerId: number;
  side: SplitSide;
  startWidth: number;
  startX: number;
};

const SPLIT_VIEW_CLASS = "relative grid h-screen overflow-hidden";
const SPLIT_VIEW_RESIZING_CLASS = "cursor-col-resize select-none";
const SPLIT_VIEW_PANE_CLASS = "min-h-0 min-w-0 overflow-hidden";
const SPLIT_SEPARATOR_CLASS =
  "group absolute bottom-0 top-0 z-(--act-z-pane) grid w-[14px] -translate-x-1/2 cursor-col-resize touch-none place-items-center outline-none [-webkit-app-region:no-drag]";
const SPLIT_SEPARATOR_LINE_BASE_CLASS =
  "h-full w-px bg-line transition-colors duration-(--motion-base) ease-in-out group-hover:bg-line-strong group-active:bg-focus-ring group-focus-visible:bg-focus-ring";
const SPLIT_SEPARATOR_LINE_RESIZING_CLASS =
  "bg-focus-ring";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function SplitView({
  left,
  main,
  right,
  leftWidth,
  leftHidden = false,
  rightWidth,
  rightExpanded = false,
  leftBounds,
  rightBounds,
  minMainWidth,
  leftSeparatorLabel,
  rightSeparatorLabel,
  onContainerWidthChange,
  onLeftResize,
  onRightResize,
  onLeftKeyResize,
  onRightKeyResize,
  onLeftResizeEnd,
  onRightResizeEnd,
  onLeftSeparatorDoubleClick,
  onRightSeparatorDoubleClick
}: {
  left: ReactNode;
  main: ReactNode;
  right?: ReactNode;
  leftWidth: number;
  /** 完全隐藏左侧 pane 与分隔条；Sidebar 折叠到 hidden 态时使用。 */
  leftHidden?: boolean;
  rightWidth: number;
  /** 右栏撑满主区（「文档」面板的展开态）：主区折成 0 宽但保持挂载，聊天状态不丢。 */
  rightExpanded?: boolean;
  leftBounds: SplitPanelBounds;
  rightBounds: SplitPanelBounds;
  minMainWidth: number;
  leftSeparatorLabel: string;
  rightSeparatorLabel: string;
  onContainerWidthChange: (width: number) => void;
  onLeftResize: (width: number) => void;
  onRightResize: (width: number) => void;
  onLeftKeyResize?: (width: number) => void;
  onRightKeyResize?: (width: number) => void;
  onLeftResizeEnd?: () => void;
  onRightResizeEnd?: () => void;
  onLeftSeparatorDoubleClick?: () => void;
  onRightSeparatorDoubleClick?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const rightOpen = right !== undefined;

  const getAvailableMaxWidth = useCallback((side: SplitSide): number => {
    const otherPanelWidth = side === "left" ? (rightOpen ? rightWidth : 0) : leftWidth;
    const containerLimit = containerWidth > 0 ? containerWidth - otherPanelWidth - minMainWidth : Number.POSITIVE_INFINITY;
    const bounds = side === "left" ? leftBounds : rightBounds;
    return Math.max(bounds.minWidth, Math.min(bounds.maxWidth, containerLimit));
  }, [containerWidth, leftBounds, leftWidth, minMainWidth, rightBounds, rightOpen, rightWidth]);

  const getBoundedWidth = useCallback((side: SplitSide, width: number): number => {
    const bounds = side === "left" ? leftBounds : rightBounds;
    return clamp(width, bounds.minWidth, getAvailableMaxWidth(side));
  }, [getAvailableMaxWidth, leftBounds, rightBounds]);

  const resizeSide = useCallback((side: SplitSide, width: number) => {
    if (side === "left") {
      // 左栏拖动需保留越过展开下限的距离，由工作台判断吸附隐藏或维持最小宽度。
      onLeftResize(clamp(width, 0, getAvailableMaxWidth(side)));
      return;
    }

    onRightResize(getBoundedWidth(side, width));
  }, [getAvailableMaxWidth, getBoundedWidth, onLeftResize, onRightResize]);

  function handleSeparatorKeyDown(side: SplitSide, event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 40 : 16;
    const bounds = side === "left" ? leftBounds : rightBounds;
    const currentWidth = side === "left" ? leftWidth : rightWidth;
    let nextWidth: number | null = null;

    switch (event.key) {
      case "ArrowLeft":
        nextWidth = side === "left" ? currentWidth - step : currentWidth + step;
        break;
      case "ArrowRight":
        nextWidth = side === "left" ? currentWidth + step : currentWidth - step;
        break;
      case "Home":
        nextWidth = bounds.minWidth;
        break;
      case "End":
        nextWidth = getAvailableMaxWidth(side);
        break;
    }

    if (nextWidth === null) {
      return;
    }

    event.preventDefault();
    const boundedWidth = getBoundedWidth(side, nextWidth);
    if (side === "left") {
      (onLeftKeyResize ?? onLeftResize)(boundedWidth);
      return;
    }

    (onRightKeyResize ?? onRightResize)(boundedWidth);
  }

  function handlePointerDown(side: SplitSide, event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    // 聚焦是为了点完能直接按方向键；鼠标点的不显示键盘焦点样式（TS 的 DOM 类型还没有 focusVisible）。
    event.currentTarget.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragState({
      pointerId: event.pointerId,
      side,
      startWidth: side === "left" ? leftWidth : rightWidth,
      startX: event.clientX
    });
  }

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }

    function publishWidth(width: number) {
      const measuredWidth = width > 0 ? width : window.innerWidth;
      const roundedWidth = Math.round(measuredWidth);
      setContainerWidth(roundedWidth);
      onContainerWidthChange(roundedWidth);
    }

    publishWidth(root.getBoundingClientRect().width);

    const resizeObserver = new ResizeObserver((entries) => {
      publishWidth(entries[0]?.contentRect.width ?? root.getBoundingClientRect().width);
    });

    resizeObserver.observe(root);
    return () => resizeObserver.disconnect();
  }, [onContainerWidthChange]);

  useEffect(() => {
    if (!dragState) {
      return;
    }
    const drag = dragState;

    function handlePointerMove(event: PointerEvent) {
      if (event.pointerId !== drag.pointerId) {
        return;
      }

      const delta = event.clientX - drag.startX;
      const nextWidth = drag.side === "left" ? drag.startWidth + delta : drag.startWidth - delta;
      resizeSide(drag.side, nextWidth);
    }

    function endDrag(event?: PointerEvent) {
      if (event && event.pointerId !== drag.pointerId) {
        return;
      }

      if (drag.side === "left") {
        onLeftResizeEnd?.();
      } else {
        onRightResizeEnd?.();
      }

      setDragState(null);
    }

    // 窗口失焦没有 pointerId，直接结束拖拽。
    const handleBlur = () => endDrag();

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", handleBlur);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("blur", handleBlur);
    };
  }, [dragState, onLeftResizeEnd, onRightResizeEnd, resizeSide]);

  const effectiveLeftWidth = leftHidden ? 0 : leftWidth;
  const expanded = rightExpanded && rightOpen;
  let columns: string;
  if (expanded) {
    columns = leftHidden ? `0px minmax(0, 1fr)` : `${leftWidth}px 0px minmax(0, 1fr)`;
  } else if (leftHidden) {
    columns = rightOpen ? `minmax(0, 1fr) ${rightWidth}px` : `minmax(0, 1fr)`;
  } else {
    columns = rightOpen
      ? `${leftWidth}px minmax(0, 1fr) ${rightWidth}px`
      : `${leftWidth}px minmax(0, 1fr)`;
  }
  const leftMaxWidth = getAvailableMaxWidth("left");
  const rightMaxWidth = getAvailableMaxWidth("right");
  const style = {
    "--split-left-width": `${effectiveLeftWidth}px`,
    "--split-right-width": `${rightWidth}px`,
    gridTemplateColumns: columns
  } as CSSProperties;
  const separatorLineClass = cn(SPLIT_SEPARATOR_LINE_BASE_CLASS, dragState && SPLIT_SEPARATOR_LINE_RESIZING_CLASS);

  return (
    <div
      className={cn(SPLIT_VIEW_CLASS, dragState && SPLIT_VIEW_RESIZING_CLASS)}
      ref={rootRef}
      style={style}
    >
      {leftHidden ? null : (
        <>
          <div className={SPLIT_VIEW_PANE_CLASS}>{left}</div>
          <div
            className={cn(SPLIT_SEPARATOR_CLASS, "left-[var(--split-left-width)]")}
            role="separator"
            tabIndex={0}
            aria-label={leftSeparatorLabel}
            aria-orientation="vertical"
            aria-valuemin={leftBounds.minWidth}
            aria-valuemax={Math.round(leftMaxWidth)}
            aria-valuenow={Math.round(leftWidth)}
            onDoubleClick={onLeftSeparatorDoubleClick}
            onKeyDown={(event) => handleSeparatorKeyDown("left", event)}
            onPointerDown={(event) => handlePointerDown("left", event)}
          >
            <span aria-hidden="true" className={separatorLineClass} />
          </div>
        </>
      )}
      <div className={cn(SPLIT_VIEW_PANE_CLASS, expanded && "invisible")} aria-hidden={expanded || undefined}>{main}</div>
      {rightOpen ? (
        <>
          {expanded ? null : <div
            className={cn(SPLIT_SEPARATOR_CLASS, "left-[calc(100%_-_var(--split-right-width))]")}
            role="separator"
            tabIndex={0}
            aria-label={rightSeparatorLabel}
            aria-orientation="vertical"
            aria-valuemin={rightBounds.minWidth}
            aria-valuemax={Math.round(rightMaxWidth)}
            aria-valuenow={Math.round(rightWidth)}
            onDoubleClick={onRightSeparatorDoubleClick}
            onKeyDown={(event) => handleSeparatorKeyDown("right", event)}
            onPointerDown={(event) => handlePointerDown("right", event)}
          >
            <span aria-hidden="true" className={separatorLineClass} />
          </div>}
          <div className={SPLIT_VIEW_PANE_CLASS}>{right}</div>
        </>
      ) : null}
    </div>
  );
}
