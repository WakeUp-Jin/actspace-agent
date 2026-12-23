import feishuLogo from "../../../assets/source-marks/feishu.svg";
import { cn } from "../../ui/cn";

/**
 * 飞书的官方彩色标志（出处见 `assets/source-marks/README.md`）。用法和 lucide 图标一样传 `size`；
 * 原图 20×16，按宽度缩放、居中。彩色标志不跟主题换色，所以放它的图标块用中性底（见 `SourceIcon`）。
 */
export function FeishuMark({ size = 16, className }: { size?: number | string; className?: string }) {
  return <img src={feishuLogo} alt="" width={size} height={size} className={cn("object-contain", className)} draggable={false} data-mark="feishu" />;
}
