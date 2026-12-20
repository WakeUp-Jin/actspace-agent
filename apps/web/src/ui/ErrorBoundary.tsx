import { Component, type ErrorInfo, type ReactNode } from "react";

type ErrorBoundaryProps = { readonly fallback: (error: Error) => ReactNode; readonly children: ReactNode };
type ErrorBoundaryState = { readonly error: Error | null };

/**
 * 渲染时抛出的错误不再让整页变白：children 换成 `fallback`。
 * 事件回调和异步代码里的错误不经过这里。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 生产构建里 React 只打印错误本身，这里补上是哪个组件。
    console.error("[app] render failed", error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    return error ? this.props.fallback(error) : this.props.children;
  }
}
