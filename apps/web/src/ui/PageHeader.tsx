import type { ReactNode } from "react";
import { IconButton } from "./IconButton";

/** 顶栏左右的 36px 图标按钮（返回、设置）。 */
export function HeaderButton({ label, onClick, children }: { readonly label: string; readonly onClick: () => void; readonly children: ReactNode }) {
  return <IconButton label={label} size="md" onClick={onClick}>{children}</IconButton>;
}

/**
 * 平顶栏：左钮 · 标题（加一行小字）· 右钮，下沿一条发丝线，避开顶部安全区。
 * large 是列表页的大标题；其余页面标题 16px。children 是标题下面的整行内容（服务器胶囊、汇总行）。
 */
export function PageHeader({ title, sub, left, right, large = false, children }: { readonly title: ReactNode; readonly sub?: ReactNode; readonly left?: ReactNode; readonly right?: ReactNode; readonly large?: boolean; readonly children?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-header-bar">
        {left}
        <div className={large ? "page-header-title px-3 pt-2" : "page-header-title px-2"}>
          {large ? <h1 className="m-0 text-act-title font-semibold leading-8">{title}</h1> : <b className="block truncate text-act-lg font-semibold leading-5">{title}</b>}
          {sub ? <span className="flex min-w-0 items-center gap-1.5 text-act-xs leading-4 text-text-muted">{sub}</span> : null}
        </div>
        {right}
      </div>
      {children ? <div className="px-4 pb-3 pt-1">{children}</div> : null}
    </header>
  );
}
