import { Plus } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/Menu";
import { COORD_TAB } from "../model/space-selectors";
import { SESSION_PANEL_KINDS, selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { PanelKindIcon } from "./panel-kind-icons";
import { PANEL_LABEL } from "./panel-meta";

/** Space 右栏 chrome 右侧的「+」：往当前标签的右栏加会话面板（Review、上下文、子 Agent、文件）。 */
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
          {SESSION_PANEL_KINDS.map((kind) => (
            <MenuItem key={kind} onSelect={() => viewActions.openSessionPanel(spaceId, tab, kind)}>
              <PanelKindIcon kind={kind} />
              {PANEL_LABEL[kind]}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}
