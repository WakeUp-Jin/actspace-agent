export type WorkspaceFileOpenKind = "markdown" | "image" | "external";

export function classifyWorkspaceFile(relativePath: string): WorkspaceFileOpenKind {
  if (/\.(?:md|markdown)$/i.test(relativePath)) return "markdown";
  if (/\.(?:png|jpe?g|gif|webp|svg)$/i.test(relativePath)) return "image";
  return "external";
}

/** 本机与打开路由共用分类。远端文件走应用内预览，不交给本机的默认应用。 */
export function workspaceFileTitle(path: string, line?: number, local = true, appName?: string): string {
  const kind = classifyWorkspaceFile(path);
  if (local && kind === "external") return appName ? `用 ${appName} 打开` : "用系统默认应用打开";
  return local && kind === "markdown" && line ? `在 ActSpace 中打开（第 ${line} 行）` : "在 ActSpace 中打开";
}
