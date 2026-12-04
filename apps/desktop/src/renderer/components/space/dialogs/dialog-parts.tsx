import type { ReactNode } from "react";
import { AgentAvatar } from "../avatar/AgentAvatar";

/** 对话框的 `onOpenChange`：写入进行中不能关（Esc、遮罩、取消都不生效）。 */
export function guardedOpenChange(pending: boolean, onOpenChange: (open: boolean) => void): (open: boolean) => void {
  return (open) => {
    if (!open && pending) return;
    onOpenChange(open);
  };
}

/** 弹窗里列一个 Agent：头像、名字、右边一段说明（局部标签、状态名……）。 */
export function AgentLine({ id, avatar, name, local = false, trailing }: {
  id: string;
  avatar?: number | null;
  name: string;
  local?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 py-1">
      <AgentAvatar id={id} avatar={avatar} size={22} local={local} />
      <span className="min-w-0 flex-1 truncate text-act-sm text-text-main">{name}</span>
      {trailing ? <span className="shrink-0 text-act-xs text-text-faint">{trailing}</span> : null}
    </li>
  );
}

export const DIALOG_TITLE_CLASS = "text-act-lg font-semibold text-text-main";
export const DIALOG_TEXT_CLASS = "text-act-xs leading-relaxed text-text-muted";
