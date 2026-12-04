import { useEffect, useSyncExternalStore } from "react";

/**
 * Space 区共用的 toast（规范第 1 节：屏幕下方居中，2.4 秒消失）。
 * 对话框、设置页、面板都直接 `notifySpace("已保存")`；`SpaceToastHost` 在外壳里挂一个。
 */
const TOAST_MS = 2400;
let current: { readonly id: number; readonly text: string } | null = null;
let nextId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const emit = () => { for (const listener of listeners) listener(); };

export function notifySpace(text: string): void {
  clearTimeout(timer);
  current = { id: ++nextId, text };
  emit();
  timer = setTimeout(() => { current = null; emit(); }, TOAST_MS);
}

/** 测试用。 */
export function clearSpaceToast(): void {
  clearTimeout(timer);
  current = null;
  emit();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => current;

export function SpaceToastHost() {
  const toast = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => () => clearTimeout(timer), []);
  if (!toast) return null;
  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-7 left-1/2 z-(--act-z-popover) inline-flex min-h-[30px] max-w-[min(480px,calc(100vw-32px))] -translate-x-1/2 items-center rounded-act-md bg-action px-3 py-1.5 text-act-xs font-medium text-on-action shadow-act-popover"
    >
      {toast.text}
    </div>
  );
}
