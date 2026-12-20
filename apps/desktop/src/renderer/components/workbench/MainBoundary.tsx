import type { ReactNode } from "react";
import { ErrorBoundary, RenderFailure } from "../ui/ErrorBoundary";

/**
 * 主栏整块的错误边界：会话、Space、扩展、自进化哪一页渲染抛错，都只换掉主栏，侧栏、标题栏和右栏照常。
 * `contentKey` 说的是主栏现在放着什么，它变了就重新渲染。
 */
export function MainBoundary({ contentKey, children }: { contentKey: string; children: ReactNode }) {
  return (
    <ErrorBoundary
      area="main"
      resetKey={contentKey}
      fallback={({ error, retry }) => (
        <div className="h-full min-h-0 overflow-auto bg-surface pt-[var(--window-chrome-strip-height)]">
          <RenderFailure className="px-[var(--conversation-inline-padding)] py-4" message="这一页出错了" error={error} onRetry={retry} />
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
