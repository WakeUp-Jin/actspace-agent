import type { ReactNode } from "react";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import type { Part, SpaceModel } from "../model/space-store";

/**
 * 面板的统一入口（规范第 1 节）：Space 没读到、或任何一块数据读取失败 / 加载中时，显示一行说明，不显示空状态；
 * 全部就绪返回 null，由面板自己画内容。失败的优先于加载中。
 */
export function gatePanel(model: SpaceModel, parts: readonly Part<unknown>[], retry: () => void): ReactNode {
  if (model.phase === "missing") return <div />;
  if (model.phase === "error") return <LoadFailure message={model.message ?? "请稍后重试。"} onRetry={retry} className="px-2 py-3" />;
  if (model.phase === "loading" || !model.detail) return <LoadingNote className="px-2 py-3" />;
  for (const part of parts) {
    if (part.status === "error") return <LoadFailure message={part.message} onRetry={retry} className="px-2 py-3" />;
  }
  if (parts.some((part) => part.status === "loading")) return <LoadingNote className="px-2 py-3" />;
  return null;
}

export function PanelEmptyText({ children }: { children: ReactNode }) {
  return <div className="px-3 py-9 text-center text-act-xs leading-relaxed text-text-faint">{children}</div>;
}
