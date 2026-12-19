import { Button } from "./ui/Button";
import { ErrorDetails } from "./ui/ErrorBoundary";

/**
 * 整个界面都渲染不出来时显示的一页，排版和 `renderBridgeMissing` 的致命错误页一致。
 * 会话和正在跑的任务都在 Host 里，重新加载页面后照常读回来。
 */
export function AppCrashScreen({ error, onReload }: { error: Error; onReload: () => void }) {
  return (
    // 上下两行各占一半：标题和按钮贴着中线，详情从中线往下展开，展开时标题不跟着移动。
    <main role="alert" className="relative grid h-screen grid-rows-2 justify-items-center gap-3 bg-app-bg px-6 text-center">
      {/* macOS 隐藏了系统标题栏，留一条能拖动窗口的区域。 */}
      <div className="absolute inset-x-0 top-0 h-(--window-chrome-strip-height) [-webkit-app-region:drag]" aria-hidden="true" />
      <div className="flex flex-col items-center gap-3 self-end">
        <h1 className="m-0 text-act-md font-semibold text-text-main">界面出错了</h1>
        <Button variant="primary" size="md" onClick={onReload}>重新加载</Button>
      </div>
      <ErrorDetails error={error} centered className="w-full max-w-[640px] self-start" />
    </main>
  );
}
