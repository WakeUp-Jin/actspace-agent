/** 系统文件管理器由桌面客户端决定，主进程传 process.platform，界面传 navigator.platform。 */
export function fileManagerName(platform: string): string {
  if (platform === "darwin" || platform.startsWith("Mac")) return "Finder";
  return /^win/i.test(platform) ? "文件资源管理器" : "文件管理器";
}

export function revealFileLabel(platform: string): string {
  const name = fileManagerName(platform);
  return name === "Finder" ? "在 Finder 中显示" : `在${name}中显示`;
}
