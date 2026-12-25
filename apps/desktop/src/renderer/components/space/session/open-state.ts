// Space 消息流里哪些行展开着。状态放在视图这一层：新内容到来、条目重新分组时展开状态保持，
// 动态面板定位时也能先把外层展开。
import { createContext, useContext, useSyncExternalStore } from "react";

export type OpenStore = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly isOpen: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly open: (keys: readonly string[]) => void;
};

export function createOpenStore(): OpenStore {
  const keys = new Set<string>();
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  return {
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    isOpen: (key) => keys.has(key),
    toggle: (key) => { if (!keys.delete(key)) keys.add(key); emit(); },
    open: (added) => {
      const before = keys.size;
      for (const key of added) keys.add(key);
      if (keys.size !== before) emit();
    },
  };
}

export const OpenStoreContext = createContext<OpenStore>(createOpenStore());

/** `[是否展开, 切换]`。 */
export function useOpen(key: string): [boolean, () => void] {
  const store = useContext(OpenStoreContext);
  const open = useSyncExternalStore(store.subscribe, () => store.isOpen(key), () => false);
  return [open, () => store.toggle(key)];
}
