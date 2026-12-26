import type { MouseEvent } from "react";
import { dialogsApi } from "../../api/dialogs";

/**
 * 链接、路径、工具行的右键：本机工作区内的文件弹 main 的文件菜单（含「打开方式」）。
 * 没有本机工作区（远端会话）时返回 undefined，保留默认行为。
 */
export function fileMenuHandler(workspaceRoot: string | null | undefined, path: string) {
  if (!workspaceRoot) return undefined;
  const normalized = path.trim().replace(/^file:\/\//i, "").replace(/\\/g, "/");
  const root = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const relativePath = normalized.startsWith(`${root}/`) ? normalized.slice(root.length + 1) : normalized;
  return (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void dialogsApi.showArtifactContextMenu({ kind: "workspace_file", workspaceRoot, relativePath }).catch(() => {});
  };
}
