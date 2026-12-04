import { useSpaceView, viewActions } from "./model/view-store";

const openPanel = () => viewActions.setPanelOpen(true);
const closePanel = () => viewActions.setPanelOpen(false);
const selectPanelOpen = (state: { readonly panelOpen: boolean }) => state.panelOpen;

/** Space 的右栏开关记在 view-store 里（每个标签各自的内容在 view-store 的 panels 里）。回调是模块级常量，保持稳定。 */
export function useSpacePanel(): { readonly isOpen: boolean; readonly openPanel: () => void; readonly closePanel: () => void } {
  const isOpen = useSpaceView(selectPanelOpen);
  return { isOpen, openPanel, closePanel };
}
