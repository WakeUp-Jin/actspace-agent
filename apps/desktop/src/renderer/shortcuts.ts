// 快捷键取决于操作窗口的设备，和会话连接的 Host 无关。
export function usesCommandKey(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

/** 只格式化键帽文字，持久化和传给 Electron 的仍是原始 accelerator。 */
export function formatAccelerator(accelerator: string): string {
  if (!usesCommandKey()) return accelerator.replace("CommandOrControl+", "Ctrl+").replace("Control+", "Ctrl+");
  return accelerator
    .replace("CommandOrControl+", "⌘")
    .replace("Command+", "⌘")
    .replace("Control+", "⌃")
    .replace("Alt+", "⌥")
    .replace("Shift+", "⇧")
    .replace(/Enter$/, "↵");
}
