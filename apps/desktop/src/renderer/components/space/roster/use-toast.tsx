import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** 界面规范第 1 节：toast 屏幕下方居中，2.4 秒消失。每个页面自己持有一个，不做全局队列。 */
const TOAST_MS = 2400;

export function useToast(): { readonly notify: (text: string) => void; readonly toastNode: ReactNode } {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const notify = useCallback((next: string) => {
    window.clearTimeout(timer.current);
    setText(next);
    timer.current = window.setTimeout(() => setText(null), TOAST_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const toastNode = text ? (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-7 left-1/2 z-(--act-z-popover) inline-flex min-h-[30px] max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 items-center rounded-act-md bg-action px-3 py-1.5 text-act-xs font-medium text-on-action shadow-act-popover"
    >
      {text}
    </div>
  ) : null;
  return { notify, toastNode };
}
