import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";
import { BUTTON_VARIANT_CLASS } from "./Button";
import { cn } from "./cn";

// 纯图标按钮。label 必填：同时生成 aria-label 和 Tooltip（front-组件与交互模式规范.md §3），
// 从类型上保证不会再出现没有名字的图标按钮。className 只放布局与显隐类，不要覆盖尺寸、圆角、颜色。

export type IconButtonVariant = "ghost" | "strong" | "danger" | "soft" | "inherit" | "secondary" | "primary" | "accent" | "operational" | "warning";
export type IconButtonSize = "xs" | "sm" | "md" | "lg";
export type IconButtonShape = "square" | "round";

const ICON_BUTTON_BASE_CLASS =
  "inline-grid shrink-0 place-items-center border p-0 transition-[background-color,border-color,color,opacity,transform] duration-(--motion-fast) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50";

// xs = Sidebar / 文件树行内（22px）；sm = 面板工具条、设置（28px）；md = 弹窗标题栏、发送（32px）；lg = 需要更大点击区的常驻入口（36px）。
const ICON_BUTTON_SIZE_CLASS: Record<IconButtonSize, string> = {
  xs: "size-[22px]",
  sm: "size-7",
  md: "size-8",
  lg: "size-9",
};

const ICON_BUTTON_SHAPE_CLASS: Record<IconButtonShape, string> = {
  square: "rounded-act-sm",
  round: "rounded-act-pill",
};

// ghost 图标默认用更淡的 faint，hover 回到主文字；soft 是带浅底和描边的常驻入口；
// inherit 放在有底色的 chip 里：沿用 chip 的文字色，平时 75% 不透明，hover 变实并加一层浅底（Composer 模式 chip 的 ×）。
// strong 是平时就和正文一样深的 ghost，只给设置服务行的 ⋯（front-设置页规范.md §8）：它和开关并排，淡了不像能点。
// danger 是行内的删除：平时和 ghost 一样淡，hover 才变红。
// secondary / primary 与 Button 共用。展开态用 aria-expanded 统一变深。
// accent / operational / warning 只给 Composer 发送，分别对应 Agent / Chat / Plan：accent 跟随外观强调色，
// 默认调色板下与 primary 完全一致（front-视觉token规范.md §4）；warning 的实心底配 on-warning-solid，不能用浅底上的 on-warning。
const ICON_BUTTON_VARIANT_CLASS: Record<IconButtonVariant, string> = {
  ghost: "border-transparent bg-transparent text-text-faint enabled:hover:bg-hover-overlay enabled:hover:text-text-main aria-expanded:bg-selected aria-expanded:text-text-main",
  strong: "border-transparent bg-transparent text-text-main enabled:hover:bg-hover-overlay aria-expanded:bg-selected",
  danger: "border-transparent bg-transparent text-text-faint enabled:hover:bg-danger-soft enabled:hover:text-on-danger",
  soft: "border-line bg-surface-subtle text-text-muted enabled:hover:border-line-strong enabled:hover:bg-hover-overlay enabled:hover:text-text-main aria-expanded:border-line-strong aria-expanded:bg-selected aria-expanded:text-text-main",
  inherit: "border-transparent bg-transparent text-current opacity-75 enabled:hover:bg-hover-overlay enabled:hover:opacity-100",
  secondary: BUTTON_VARIANT_CLASS.secondary,
  primary: BUTTON_VARIANT_CLASS.primary,
  accent: BUTTON_VARIANT_CLASS.accent,
  operational: "border-transparent bg-operational text-on-operational enabled:hover:bg-operational-hover",
  warning: "border-transparent bg-warning text-on-warning-solid enabled:hover:brightness-95",
};

export function iconButtonClass({
  variant = "ghost",
  size = "sm",
  shape = "square",
}: { variant?: IconButtonVariant; size?: IconButtonSize; shape?: IconButtonShape } = {}): string {
  return cn(ICON_BUTTON_BASE_CLASS, ICON_BUTTON_VARIANT_CLASS[variant], ICON_BUTTON_SIZE_CLASS[size], ICON_BUTTON_SHAPE_CLASS[shape]);
}

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> & {
  /** 完整动作语义，作为 aria-label；未传 tooltip 时也作为 Tooltip 文案。 */
  label: string;
  /** Tooltip 文案，可比 label 更短；传 false 表示所在组合控件已有可见文字解释，不显示 Tooltip。 */
  tooltip?: ReactNode | false;
  tooltipSide?: "top" | "right" | "bottom" | "left";
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  shape?: IconButtonShape;
  children: ReactNode;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tooltip, tooltipSide, variant, size, shape, className, children, type = "button", ...rest },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      className={cn(iconButtonClass({ variant, size, shape }), className)}
      {...rest}
    >
      {children}
    </button>
  );
  if (tooltip === false) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={tooltipSide}>{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
});
