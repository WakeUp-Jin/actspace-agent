// 快捷键取决于操作窗口的设备，和会话连接的 Host 无关。
export function usesCommandKey(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

export function usesWindowsKey(): boolean {
  return typeof navigator !== "undefined" && /^Win/i.test(navigator.platform);
}

/** 只格式化键帽文字，持久化和传给 Electron 的仍是原始 accelerator。 */
export function formatAccelerator(accelerator: string): string {
  if (!usesCommandKey()) {
    const formatted = accelerator.replace("CommandOrControl+", "Ctrl+").replace("Control+", "Ctrl+");
    return usesWindowsKey() ? formatted.replace("Super+", "Win+") : formatted;
  }
  return accelerator
    .replace("CommandOrControl+", "⌘")
    .replace("Command+", "⌘")
    .replace("Control+", "⌃")
    .replace("Alt+", "⌥")
    .replace("Shift+", "⇧")
    .replace(/Enter$/, "↵");
}
