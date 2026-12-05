import { TooltipContent } from "../ui/Tooltip";

/** 左栏行（会话、Space）悬停提示：第一行名字，第二行完整路径（换行，不截断）。 */
export function RowTooltipContent({ title, detail }: { title: string; detail: string }) {
  return (
    <TooltipContent side="right" align="start" sideOffset={8} className="max-w-[360px] select-none px-2.5 py-2 font-normal">
      <span className="block text-act-xs font-medium text-text-main">{title}</span>
      <span className="mt-0.5 block text-act-xxs font-normal text-text-muted [overflow-wrap:anywhere]">{detail}</span>
    </TooltipContent>
  );
}
