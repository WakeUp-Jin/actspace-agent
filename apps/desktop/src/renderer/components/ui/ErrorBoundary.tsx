import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./Button";
import { cn } from "./cn";

export type RenderFailureState = {
  error: Error;
  /** 清掉错误，把 children 重新渲染一遍。 */
  retry: () => void;
};

type ErrorBoundaryProps = {
  /** 哪一块界面，写进控制台日志。 */
  area: string;
  fallback: (failure: RenderFailureState) => ReactNode;
  /** 这个值变了，说明出错的内容已经换掉（换了标签、换了页、正文变了），自动重新渲染 children。 */
  resetKey?: unknown;
  children: ReactNode;
};

type ErrorBoundaryState = { error: Error | null };

/**
 * 渲染时抛出的错误只影响这一块：children 换成 `fallback`，外面的界面照常可用。
 * 没有它，React 会卸掉整棵树，窗口变成空白。事件回调和异步代码里的错误不经过这里。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 生产构建里 React 只打印错误本身，这里补上是哪一块、哪个组件。
    // 打的是堆栈文本：主进程把控制台输出记进日志时，错误对象只剩一行消息。
    console.error(`[${this.props.area}] render failed`, errorText(error), `\nComponent stack:${info.componentStack ?? ""}`);
  }

  componentDidUpdate(previousProps: ErrorBoundaryProps, previousState: ErrorBoundaryState): void {
    // 出错的那一次更新不算：换到一个一渲染就抛错的内容时，resetKey 的变化和错误在同一次更新里，这时重来只会再错一次。
    if (this.state.error && previousState.error && !Object.is(previousProps.resetKey, this.props.resetKey)) this.retry();
  }

  private readonly retry = (): void => this.setState({ error: null });

  render(): ReactNode {
    const { error } = this.state;
    return error ? this.props.fallback({ error, retry: this.retry }) : this.props.children;
  }
}

/** 有堆栈的错误返回堆栈全文（第一行就是错误消息），其余原样返回。 */
function errorText(error: unknown): unknown {
  return error instanceof Error && error.stack ? error.stack : error;
}

/** 错误的技术详情，默认收起（front-文案与状态表达规范.md §5「失败」）。`centered` 用在整页居中的版式里。 */
export function ErrorDetails({ error, centered = false, className }: { error: Error; centered?: boolean; className?: string }) {
  return (
    <details className={cn("min-w-0 text-act-xs text-text-faint", className)}>
      <summary className={cn("w-fit [cursor:pointer] focus-visible:outline-2 focus-visible:outline-focus-ring", centered && "mx-auto")}>详情</summary>
      <pre className="m-0 mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all text-left font-mono">{error.stack ?? error.message}</pre>
    </details>
  );
}

/** 一块界面渲染失败时的占位：中文主提示、「重试」和收起的技术详情。 */
export function RenderFailure({ message, error, onRetry, className }: { message: string; error: Error; onRetry: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("min-w-0 text-act-sm text-text-muted", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words">{message}</span>
        <Button variant="secondary" size="xs" onClick={onRetry}>重试</Button>
      </div>
      <ErrorDetails error={error} className="mt-2" />
    </div>
  );
}
