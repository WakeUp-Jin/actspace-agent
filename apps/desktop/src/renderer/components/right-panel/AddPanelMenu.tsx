import { Plus } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/Tooltip";

export type PanelMenuItem = {
  id: string;
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  onSelect: () => void;
};

/** 普通会话和 Space 共用。没有可添加的面板时仍可聚焦，提示原因。 */
export function AddPanelMenu({ items }: { items: readonly PanelMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const restoringFocus = useRef(false);
  const empty = items.length === 0;
  // 选中最后一项或切换会话时，不能让空菜单继续占用焦点。
  if (empty && open) setOpen(false);
  return (
    <div className="flex items-center [-webkit-app-region:no-drag]">
      <Menu open={open} onOpenChange={(next) => {
        if (next && !empty) setTooltipOpen(false);
        setOpen(next && !empty);
      }}>
        <Tooltip open={tooltipOpen && !open} onOpenChange={(next) => setTooltipOpen(next && !open && !restoringFocus.current)}>
          <TooltipTrigger asChild>
            <MenuTrigger asChild>
              <IconButton
                className="chrome-button"
                size="xs"
                label="添加面板"
                tooltip={false}
                aria-disabled={empty}
              >
                <Plus size={15} />
              </IconButton>
            </MenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{empty ? "没有可添加的面板" : "添加面板"}</TooltipContent>
        </Tooltip>
        <MenuContent
          align="end"
          className="w-[188px]"
          onCloseAutoFocus={() => {
            // Radix 在本次事件里把焦点还给加号。此时弹出提示会吃掉下一次 Esc。
            restoringFocus.current = true;
            queueMicrotask(() => { restoringFocus.current = false; });
          }}
        >
          {items.map((item) => (
            <MenuItem key={item.id} disabled={item.disabled} onSelect={item.onSelect}>
              {item.icon}
              {item.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}
