import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

/** 服务器胶囊等小标签按钮：发丝边框的圆角胶囊。样式 .host-chip 在 styles/list.css。 */
export const ChipButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function ChipButton({ className, type = "button", ...rest }, ref) {
  return <button ref={ref} type={type} className={cx("host-chip hit", className)} {...rest} />;
});
