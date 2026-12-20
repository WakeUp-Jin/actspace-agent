import { Button } from "../ui/Button";

/**
 * 整个界面都渲染不出来时显示的一页。会话和正在跑的任务都在服务器上，重新加载后照常读回来。
 * `onHome`：出错的那一页重新加载后地址不变，还会再错一次；装成 PWA 后没有地址栏，所以不在首页时多给一个回到会话列表的出口。
 */
export function AppCrashScreen({ error, onReload, onHome }: { readonly error: Error; readonly onReload: () => void; readonly onHome?: () => void }) {
  return (
    // 上下两行各占一半：标题和按钮贴着中线，详情从中线往下展开，展开时标题不跟着移动。
    <main role="alert" className="grid h-dvh grid-rows-2 justify-items-center bg-app-bg px-6 text-center">
      <div className="flex flex-col items-center gap-4 self-end">
        <h1 className="m-0 text-act-lg font-semibold text-text-main">界面出错了</h1>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" onClick={onReload}>重新加载</Button>
          {onHome ? <Button onClick={onHome}>返回会话列表</Button> : null}
        </div>
      </div>
      <details className="w-full min-w-0 max-w-[640px] self-start text-act-xs text-text-faint">
        {/* 上下内边距把可点高度补到 44px。 */}
        <summary className="mx-auto w-fit cursor-pointer px-4 py-3.5">详情</summary>
        <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap break-all text-left font-mono">{error.stack ?? error.message}</pre>
      </details>
    </main>
  );
}
