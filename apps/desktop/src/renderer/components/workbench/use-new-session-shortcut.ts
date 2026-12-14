import { useEffect } from "react";
import { usesCommandKey } from "../../shortcuts";

/** 挂在工作台，侧栏折叠或窄窗口下也能新建会话。 */
export function useNewSessionShortcut(onNewSession: (() => void) | undefined) {
  useEffect(() => {
    if (!onNewSession) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
      if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "n") return;
      if (usesCommandKey() ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")) return;
      event.preventDefault();
      onNewSession();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onNewSession]);
}
