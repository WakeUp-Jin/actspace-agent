import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

/** 服务器胶囊等小标签按钮：发丝边框的圆角胶囊。样式 .host-chip 在 styles/list.css。 */
export const ChipButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function ChipButton({ className, type = "button", ...rest }, ref) {
  return <button ref={ref} type={type} className={cn("host-chip hit", className)} {...rest} />;
});
