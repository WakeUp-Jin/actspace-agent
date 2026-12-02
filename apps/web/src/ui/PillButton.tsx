import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx";

export type PillButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** outline 描边、ink 墨色实心（主操作）、text 纯文字（次要）。 */
  readonly tone?: "outline" | "ink" | "text";
  /** sm 32px（对话里的审批）、lg 38px（底部面板）、xs 28px（排队托盘）。 */
  readonly size?: "sm" | "lg" | "xs";
  readonly busy?: boolean;
  readonly icon?: ReactNode;
};

/** 胶囊小按钮（审批卡、排队托盘）。样式 .pill-btn 在 styles/web.css。 */
export const PillButton = forwardRef<HTMLButtonElement, PillButtonProps>(function PillButton({ tone = "outline", size = "sm", busy = false, icon, className, children, disabled, type = "button", ...rest }, ref) {
  return (
    <button ref={ref} type={type} data-tone={tone} data-size={size} disabled={disabled || busy} aria-busy={busy || undefined} className={cx("pill-btn hit", className)} {...rest}>
      {busy ? <span className="spinner spinner-current" aria-hidden /> : icon}
      {children}
    </button>
  );
});
