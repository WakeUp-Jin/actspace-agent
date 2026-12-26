import { Plus } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/Menu";
import { COORD_TAB } from "../model/space-selectors";
import { selectSpaceUi, useSpaceView } from "../model/view-store";
import { PanelKindIcon } from "./panel-kind-icons";
import { PANEL_LABEL, addablePanels, openAddablePanel } from "./panel-meta";

/** Space 右栏 chrome 右侧的「+」：打开成员、看板、库、动态、统计、指令或上下文，已经开着的就切过去。 */
export function SpaceObjectMenu({ spaceId }: { spaceId: string }) {
  const tab = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab) ?? COORD_TAB;
  return (
    <div className="flex items-center [-webkit-app-region:no-drag]">
      <Menu>
        <MenuTrigger asChild>
          <button className="chrome-button" type="button" aria-label="新建右侧面板对象" title="新建对象">
            <Plus size={15} />
          </button>
        </MenuTrigger>
        <MenuContent align="end" className="w-[188px]">
          {addablePanels(tab).map((kind) => (
            <MenuItem key={kind} onSelect={() => openAddablePanel(spaceId, tab, kind)}>
              <PanelKindIcon kind={kind} />
              {PANEL_LABEL[kind]}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}
