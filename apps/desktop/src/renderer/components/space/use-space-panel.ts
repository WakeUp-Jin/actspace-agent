import { useCallback, useSyncExternalStore } from "react";
import { spaceRightPanel } from "./model/space-right-panel";
import { panelOf, selectSpaceUi, useSpaceView, viewActions } from "./model/view-store";

const openPanel = () => viewActions.setPanelOpen(true);
const closePanel = () => viewActions.setPanelOpen(false);
const selectPanelOpen = (state: { readonly panelOpen: boolean }) => state.panelOpen;

/** Space 的右栏开关记在 view-store 里（每个标签各自的内容在 view-store 的 panels 里）。回调是模块级常量，保持稳定。 */
export function useSpacePanel(): { readonly isOpen: boolean; readonly openPanel: () => void; readonly closePanel: () => void } {
  const isOpen = useSpaceView(selectPanelOpen);
  return { isOpen, openPanel, closePanel };
}

/** Space 当前标签的右栏是不是停在文档面板上、有没有展开盖住对话：外壳据此定宽度，和普通会话的「MD 文档」一致。 */
export function useSpaceDocsPanel(spaceId: string | null): { readonly docsActive: boolean; readonly docsExpanded: boolean } {
  const tabKey = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab);
  const docsActive = useSpaceView((state) => spaceId !== null && panelOf(selectSpaceUi(state, spaceId), selectSpaceUi(state, spaceId).activeTab).active === "files");
  const store = spaceId ? spaceRightPanel(spaceId, tabKey) : null;
  const subscribe = useCallback((onChange: () => void) => store?.subscribe(onChange) ?? (() => undefined), [store]);
  const getExpanded = () => store?.getValue().docsExpanded ?? false;
  const docsExpanded = useSyncExternalStore(subscribe, getExpanded, getExpanded);
  return { docsActive, docsExpanded };
}
