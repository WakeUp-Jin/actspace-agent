import { ArrowUp } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

/** 输入框右下角 34px 圆钮：发送（墨色向上箭头）或停止（墨色方块）；不可用时置灰。样式 .send-btn 在 styles/web.css。 */
export function SendButton({ stop = false, sendLabel = "发送", className, type = "button", ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { readonly stop?: boolean; readonly sendLabel?: string }) {
  const label = stop ? "停止" : sendLabel;
  return (
    <button type={type} aria-label={label} title={label} className={cn("send-btn hit", className)} {...rest}>
      {stop ? <span aria-hidden className="send-stop" /> : <ArrowUp size={16} aria-hidden />}
    </button>
  );
}
