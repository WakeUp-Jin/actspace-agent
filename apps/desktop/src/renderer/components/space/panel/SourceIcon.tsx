import type { ComponentType } from "react";
import { Bell, Clock, GitBranch, Mail, MessageSquare, Webhook } from "lucide-react";
import { cn } from "../../ui/cn";
import { FeishuMark } from "../avatar/FeishuMark";

type SourceGlyph = ComponentType<{ size?: number | string; className?: string }>;

/** 外部来源的图标块（规范 10.1：外部来源用来源图标块，不用 Agent 头像）。来源 id 由订阅模块定，这里按名字里的关键字挑图标；飞书用飞书的标志。 */
export function sourceIconOf(source: string): SourceGlyph {
  const key = source.toLowerCase();
  if (/feishu|lark|飞书/.test(key)) return FeishuMark;
  if (/slack|chat|im\b/.test(key)) return MessageSquare;
  if (/github|git|gitlab/.test(key)) return GitBranch;
  if (/mail|imap|smtp|邮/.test(key)) return Mail;
  if (/cron|schedule|timer|clock|定时/.test(key)) return Clock;
  if (/webhook|http/.test(key)) return Webhook;
  return Bell;
}

export type SourceIconSize = 16 | 18 | 22;
const BOX_CLASS: Record<SourceIconSize, string> = {
  16: "size-4 rounded-act-xs",
  18: "size-[18px] rounded-act-xs",
  22: "size-[22px] rounded-act-sm",
};
const ICON_PX: Record<SourceIconSize, number> = { 16: 10, 18: 11, 22: 13 };
/** 彩色品牌标志（飞书）在块里放大一点，块用中性底，不套警告色。 */
const MARK_PX: Record<SourceIconSize, number> = { 16: 12, 18: 14, 22: 16 };

export function SourceIcon({ source, size, className = "" }: { source: string; size: SourceIconSize; className?: string }) {
  const Icon = sourceIconOf(source);
  const officialMark = Icon === FeishuMark;
  return (
    <span className={cn("inline-grid shrink-0 place-items-center", officialMark ? "border border-line bg-surface" : "bg-warning-soft text-warning", BOX_CLASS[size], className)} data-source-icon={source} aria-hidden="true">
      <Icon size={officialMark ? MARK_PX[size] : ICON_PX[size]} />
    </span>
  );
}
