import { memo } from "react";
import { Check, CornerDownRight, LoaderCircle, X } from "lucide-react";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { LINK_CLASS } from "./event-shell";

export type ReplyStatus = "sending" | "sent" | "failed";

/** `card`：卡片里的一行（上沿一条线）；`inline`：外部消息输入行下面的一行，缩进到和正文对齐，没有线。 */
const FRAME_CLASS = { card: "border-t border-line px-3 py-1.5", inline: "pl-8.5 pr-2 pb-1" } as const;

/**
 * 对外回复行：箭头加「协调 Agent 回复：{文字}」，右侧发送状态；失败时写「没发出去：{原因}」，给了 `onRetry` 才出「重试」。
 * `text` 为 null 表示没回复，显示 `emptyText`（「还没回复」或不能回复的原因）。
 */
export const ReplyRow = memo(function ReplyRow({ text, status, error, emptyText, onRetry, variant = "card" }: {
  text: string | null;
  status: ReplyStatus;
  error?: string | undefined;
  emptyText?: string;
  onRetry?: (() => void) | undefined;
  variant?: keyof typeof FRAME_CLASS;
}) {
  const frame = FRAME_CLASS[variant];
  if (text === null) {
    return <div className={cn(frame, "text-act-xxs text-text-faint")} data-reply-row="none">{emptyText ?? "还没回复"}</div>;
  }
  return (
    <div className={cn("flex flex-col gap-0.5", frame)} data-reply-row={status}>
      <div className="flex items-center gap-1.5 text-act-xs">
        <CornerDownRight size={12} className="shrink-0 text-text-faint" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-text-muted">协调 Agent 回复：{text}</span>
        {status === "sending" ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-act-xxs text-text-muted">
            <LoaderCircle size={11} className="motion-safe:animate-spin" aria-hidden="true" />发送中
          </span>
        ) : status === "sent" ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-act-xxs text-operational"><Check size={11} aria-hidden="true" />已发</span>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 text-act-xxs text-danger">
            <X size={11} aria-hidden="true" />失败
            {onRetry ? <PlainButton className={cn(LINK_CLASS, "text-act-xxs")} onClick={onRetry}>重试</PlainButton> : null}
          </span>
        )}
      </div>
      {status === "failed" && error ? <p className="pl-4.5 text-act-xxs text-text-faint">没发出去：{error}</p> : null}
    </div>
  );
});
