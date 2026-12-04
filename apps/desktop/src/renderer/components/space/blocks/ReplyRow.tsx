import { memo } from "react";
import { Check, CornerDownRight, LoaderCircle, X } from "lucide-react";
import { PlainButton } from "../../ui/PlainButton";
import { LINK_CLASS } from "./event-shell";

export type ReplyStatus = "sending" | "sent" | "failed";

/**
 * 对外回复行：箭头加「协调 Agent 回复：{文字}」，右侧发送状态；失败时写「没发出去：{原因}」，给了 `onRetry` 才出「重试」。
 * `text` 为 null 表示没回复，显示 `emptyText`（「还没回复」或不能回复的原因）。
 */
export const ReplyRow = memo(function ReplyRow({ text, status, error, emptyText, onRetry }: {
  text: string | null;
  status: ReplyStatus;
  error?: string | undefined;
  emptyText?: string;
  onRetry?: (() => void) | undefined;
}) {
  if (text === null) {
    return <div className="border-t border-line px-3 py-1.5 text-act-xxs text-text-faint" data-reply-row="none">{emptyText ?? "还没回复"}</div>;
  }
  return (
    <div className="flex flex-col gap-0.5 border-t border-line px-3 py-1.5" data-reply-row={status}>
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
            {onRetry ? <PlainButton className={`${LINK_CLASS} text-act-xxs`} onClick={onRetry}>重试</PlainButton> : null}
          </span>
        )}
      </div>
      {status === "failed" && error ? <p className="pl-4.5 text-act-xxs text-text-faint">没发出去：{error}</p> : null}
    </div>
  );
});
