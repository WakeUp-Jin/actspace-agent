import { cn } from "../../ui/cn";
/** 服务器 Agent 名字旁的「服务器」灰底胶囊：名册卡片和详情、加成员弹窗、新建会话选择器、Space 成员面板和头部、Space 设置 › 成员、库的发送者有；对话标签不带。 */
export function ServerTag({ className = "" }: { className?: string }) {
  return (
    <span data-server-tag className={cn("inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-act-xs bg-surface-subtle px-1.5 text-act-xxs text-text-muted", className)}>
      服务器
    </span>
  );
}
