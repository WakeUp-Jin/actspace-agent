import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useWide } from "../app/use-wide";
import { cx } from "./cx";
import { IconButton } from "./IconButton";

export type SheetProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: string;
  /** 标题栏右侧的动作；不给时是关闭按钮。 */
  readonly action?: ReactNode;
  readonly children: ReactNode;
};

/**
 * 窄屏是底部面板（拖动条、顶部圆角 18）；宽屏是居中对话框（宽 420px）。
 * 基于 Radix Dialog：Esc 只关最上层，关闭后焦点回到触发按钮。
 */
export function Sheet({ open, onOpenChange, title, description, action, children }: SheetProps) {
  const wide = useWide();
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  // 受控用法没有 Dialog.Trigger，Radix 不知道焦点该回哪；打开前记下当时的焦点，关闭后还回去。
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-fade fixed inset-0 z-(--act-z-modal) bg-overlay" />
        <Dialog.Content
          {...(description ? {} : { "aria-describedby": undefined })}
          onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}
          onCloseAutoFocus={event => { event.preventDefault(); returnFocus.current?.focus(); }}
          className={cx(
            "sheet-panel fixed z-(--act-z-modal) flex max-h-[86dvh] flex-col overflow-hidden px-4 text-text-main shadow-act-float outline-none",
            wide ? "anim-dialog left-1/2 top-1/2 w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-act-xl pb-4 pt-2" : "anim-sheet inset-x-0 bottom-0 rounded-t-act-xl border-b-0 pb-[max(20px,env(safe-area-inset-bottom))] pt-2",
          )}
        >
          <div
            className={cx("flex-none", !wide && "touch-none")}
            onTouchStart={event => {
              const touch = event.touches[0];
              const button = event.target instanceof Element && event.target.closest("button");
              swipeStart.current = !wide && !button && event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
            }}
            onTouchCancel={() => { swipeStart.current = null; }}
            onTouchEnd={event => {
              const start = swipeStart.current, end = event.changedTouches[0];
              swipeStart.current = null;
              if (!start || !end || wide) return;
              const dy = end.clientY - start.y;
              if (dy >= 48 && dy > Math.abs(end.clientX - start.x)) onOpenChange(false);
            }}
          >
            {!wide && <div aria-hidden className="mx-auto mb-1.5 h-[5px] w-9 rounded-act-pill bg-line" />}
            <div className="flex h-10 items-center justify-between gap-3">
              <Dialog.Title className="m-0 text-act-lg font-semibold">{title}</Dialog.Title>
              {action ?? <IconButton label="关闭" size="sm" tone="faint" onClick={() => onOpenChange(false)}><X size={18} aria-hidden /></IconButton>}
            </div>
          </div>
          {description ? <Dialog.Description className="m-0 pb-1 text-act-sm leading-relaxed text-text-muted">{description}</Dialog.Description> : null}
          {/* 底部留 4px：最后一行按钮的 .hit 点击区向下扩 3px，滚动容器会裁掉它。 */}
          <div className="no-scrollbar -mx-4 min-h-0 flex-1 overflow-y-auto px-4 pb-1">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
