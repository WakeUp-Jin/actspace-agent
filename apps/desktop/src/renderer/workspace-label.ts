/** 工作区可能来自其他系统。只提取显示名，保留 POSIX 目录名中合法的反斜杠。 */
export function workspaceLabelFromRoot(root: string | undefined | null, fallback = "工作区"): string {
  if (!root) return fallback;
  const windows = /^[A-Za-z]:[\\/]/.test(root) || root.startsWith("\\\\");
  return root.split(windows ? /[\\/]+/ : /\/+/).filter(Boolean).at(-1) ?? fallback;
}
