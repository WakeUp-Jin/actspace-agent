import { useCallback, useRef } from "react";

/** 只保留已挂载的轮次，导航和提问条共用。卸载时由 React 的 ref 回调移除。 */
export function useTurnElements() {
  const elements = useRef(new Map<string, HTMLElement>());
  const setTurnElement = useCallback((id: string, element: HTMLElement | null) => {
    if (element) elements.current.set(id, element);
    else elements.current.delete(id);
  }, []);
  const getTurnElement = useCallback((id: string) => elements.current.get(id), []);
  return { setTurnElement, getTurnElement };
}
