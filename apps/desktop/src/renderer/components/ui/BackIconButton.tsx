import { ChevronLeft } from "lucide-react";
import { IconButton } from "./IconButton";

/** 二级页的返回箭头：放在标题行最左边，设置二级页和自进化历史页共用。`backLabel` 是返回目标的名字，生成「返回 X」。 */
export function BackIconButton({ backLabel, onClick }: { backLabel?: string; onClick: () => void }) {
  // 目标名以英文字母开头（「Harness 自进化」）时，「返回」和它之间留一个空格。
  const label = backLabel ? `返回${/^[A-Za-z]/.test(backLabel) ? " " : ""}${backLabel}` : "返回";
  return (
    <IconButton label={label} tooltip={label} tooltipSide="bottom" className="-ml-2 shrink-0" onClick={onClick}>
      <ChevronLeft size={18} aria-hidden="true" />
    </IconButton>
  );
}
