import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { SPACE_MESSAGE_PREVIEW_CHARS } from "@actspace/shared";
import { cn } from "../../ui/cn";

/**
 * 消息流里「一行」的共用件（设计规范第 4 节）：无边框、无底色，悬停整行有底（`hover-overlay`）；
 * 点开在下面平铺，不跳转。外壳 `-mx-2`，让悬停底比正文宽 8px，图标和正文对齐。
 */
export const ROW_SHELL_CLASS = "-mx-2";
export const ROW_HEAD_CLASS = "flex w-full min-w-0 items-center gap-2 rounded-act-md px-2 py-1.25 text-left hover:bg-hover-overlay";
/** 展开的内容缩进到和一行里的正文对齐：8px 内边距 + 18px 头像 + 8px 间距。 */
export const ROW_INDENT_CLASS = "pl-8.5 pr-2";
export const ROW_TIME_CLASS = "shrink-0 text-act-xxs tabular-nums text-text-faint";
/** 展开区里的文字链接（比 `LINK_CLASS` 小一档，焦点环由 PlainButton 给）。 */
export const ROW_LINK_CLASS = "rounded-act-xs text-act-xxs text-info underline-offset-2 hover:underline";

export function RowChevron({ open }: { open: boolean }) {
  return <ChevronDown size={13} className={cn("shrink-0 text-text-faint transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />;
}

/** 展开的内容：小字标题、正文、脚注依次平铺。 */
export function RowBody({ children }: { children: ReactNode }) {
  return <div className={cn("flex flex-col gap-1 pb-1.5 pt-0.5", ROW_INDENT_CLASS)}>{children}</div>;
}

export function RowText({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <p className={cn("whitespace-pre-wrap text-act-sm leading-relaxed [overflow-wrap:anywhere]", muted ? "text-text-faint" : "text-text-main")} data-row-text>{children}</p>;
}

/** 脚注行：一行小字，里面的文字链接并排。 */
export function RowFoot({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-act-xxs text-text-faint">{children}</div>;
}

/** 流水里的预览最多 80 字，满了就当被截断过，末尾补「…」。 */
export function previewText(preview: string): string {
  return [...preview].length >= SPACE_MESSAGE_PREVIEW_CHARS ? `${preview}…` : preview;
}
