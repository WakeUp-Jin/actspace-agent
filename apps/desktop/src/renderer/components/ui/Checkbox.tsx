import { Check } from "lucide-react";
import { cn } from "./cn";

/**
 * 勾选框里看得见的那个方块。整块可点的勾选行、勾选 chip 直接用它：
 * 那里行本身是 role="checkbox" 的按钮，方块只是画出来的，所以这里不带任何交互。
 * `muted` 是「已经选过、不能再改」的灰色样子。
 */
export function CheckMark({ checked, muted = false, className }: { checked: boolean; muted?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid h-3.5 w-3.5 shrink-0 place-items-center rounded-act-xs border",
        muted ? "border-line bg-surface-subtle text-text-faint" : checked ? "border-action bg-action text-on-action" : "border-line-strong bg-surface",
        className,
      )}
    >
      {checked ? <Check size={12} /> : null}
    </span>
  );
}

// 复选框：要点「提交」「保存」才生效的选项，或者只影响当前这块界面的勾选。一拨就生效的设置用 Switch。
// 底下是原生 <input type="checkbox">，透明地盖在方块上：空格切换、表单、<label> 关联都是浏览器自带的；
// 看得见的方块是 CheckMark，颜色跟着主题走（原生复选框不读 --act-color-*）。
// 名称：放进 <label> 里用那一行的文字，没有可见文字时传 ariaLabel。
export function Checkbox({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <span className="relative inline-grid h-3.5 w-3.5 shrink-0">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.checked)}
        className="peer absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <CheckMark
        checked={checked}
        className="peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus-ring peer-disabled:opacity-50"
      />
    </span>
  );
}
