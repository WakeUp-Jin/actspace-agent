import { Plus } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../ui/Menu";
import { COORD_TAB } from "../model/space-selectors";
import { hasNarrowInput } from "../roster/engine-agent";
import { SESSION_PANEL_KINDS, selectSpaceUi, useSpaceView, viewActions } from "../model/view-store";
import { PanelKindIcon } from "./panel-kind-icons";
import { PANEL_LABEL } from "./panel-meta";

/** Space 右栏 chrome 右侧的「+」：往当前标签的右栏加会话面板（Review、上下文、子 Agent、文件）。 */
export function SpaceObjectMenu({ spaceId }: { spaceId: string }) {
  const tab = useSpaceView((state) => selectSpaceUi(state, spaceId).activeTab) ?? COORD_TAB;
  // 外部引擎成员和服务器成员没有本机的上下文窗口，菜单里不给「上下文」。
  const kinds = hasNarrowInput(tab) ? SESSION_PANEL_KINDS.filter((kind) => kind !== "context") : SESSION_PANEL_KINDS;
  return (
    <div className="flex items-center [-webkit-app-region:no-drag]">
      <Menu>
        <MenuTrigger asChild>
          <button className="chrome-button" type="button" aria-label="新建右侧面板对象" title="新建对象">
            <Plus size={15} />
          </button>
        </MenuTrigger>
        <MenuContent align="end" className="w-[188px]">
          {kinds.map((kind) => (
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
