import { cn } from "./cn";

// 开关：一拨就生效的二态设置。要点「保存」「提交」才生效的选项用 Checkbox。
// 实现是 button + role="switch"：空格和回车都能切换，开启靠滑块位置和 aria-checked 表达，不只靠颜色。
// 开关自己没有文字，名称必填。放进 <label> 里时，点那一行的文字也会切换（浏览器把对 label 的点击转给按钮）。
export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-[background-color,transform] duration-(--motion-base) active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
        checked ? "bg-toggle-on" : "bg-toggle-off",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <span
        className={cn(
          "inline-block h-3.5 w-3.5 rounded-full bg-white shadow-act-knob transition-transform duration-(--motion-base)",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
  );
}
