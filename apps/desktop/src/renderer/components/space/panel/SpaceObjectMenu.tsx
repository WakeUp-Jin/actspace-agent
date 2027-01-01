import { AddPanelMenu } from "../../right-panel/AddPanelMenu";
import { panelOf, selectSpaceUi, useSpaceView } from "../model/view-store";
import { PanelKindIcon } from "./panel-kind-icons";
import { PANEL_LABEL, addablePanels, openAddablePanel } from "./panel-meta";

/** 常用项属于当前 Space，临时查看和上下文只看当前成员。 */
export function SpaceObjectMenu({ spaceId }: { spaceId: string }) {
  const tab = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab);
  const panels = useSpaceView((state) => selectSpaceUi(state, spaceId).layout.visible);
  const panel = useSpaceView((state) => panelOf(selectSpaceUi(state, spaceId), tab));
  const items = addablePanels(tab)
    .filter((kind) => kind === "context" ? !panel.sessionTabs.includes(kind) : !panels.includes(kind) && !panel.temporary.includes(kind))
    .map((kind) => ({
      id: kind,
      label: PANEL_LABEL[kind],
      icon: <PanelKindIcon kind={kind} />,
      onSelect: () => openAddablePanel(spaceId, tab, kind),
    }));
  return <AddPanelMenu items={items} />;
}
