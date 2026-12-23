import { cn } from "../../ui/cn";
/** 外部引擎 Agent 名字旁的「临时」灰底胶囊：名册卡片和详情、Space 成员列表和成员头部、加成员弹窗有；对话标签不带。 */
export function TemporaryTag({ className = "" }: { className?: string }) {
  return (
    <span data-temporary-tag className={cn("inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-act-xs bg-surface-subtle px-1.5 text-act-xxs text-text-muted", className)}>
      临时
    </span>
  );
}
