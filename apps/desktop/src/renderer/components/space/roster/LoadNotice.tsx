import type { ReactNode } from "react";
import { Button } from "../../ui/Button";
import type { LoadState } from "../../../hooks/use-async-load";
import { cn } from "../../ui/cn";

/** 界面规范第 1 节：加载中一行灰字；读取失败一行原因加「重试」，不弹窗。 */
export function LoadingNote({ className = "" }: { className?: string }) {
  return <p role="status" className={cn("text-act-sm text-text-faint", className)}>加载中…</p>;
}

export function LoadFailure({ message, onRetry, className = "", extra }: { message: string; onRetry: () => void; className?: string; extra?: ReactNode }) {
  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-2 text-act-sm text-text-muted", className)}>
      <span className="min-w-0 break-words">读取失败：{message}</span>
      <Button variant="secondary" size="xs" onClick={onRetry}>重试</Button>
      {extra}
    </div>
  );
}

/** 按读取状态三选一：加载中、读取失败、内容。 */
export function LoadBoundary<T>({ state, onRetry, className, failureExtra, children }: {
  state: LoadState<T>;
  onRetry: () => void;
  className?: string;
  failureExtra?: ReactNode;
  children: (value: T) => ReactNode;
}) {
  if (state.status === "loading") return <LoadingNote {...(className ? { className } : {})} />;
  if (state.status === "error") return <LoadFailure message={state.message} onRetry={onRetry} {...(className ? { className } : {})} extra={failureExtra} />;
  return <>{children(state.value)}</>;
}
