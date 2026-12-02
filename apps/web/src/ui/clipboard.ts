/**
 * 剪贴板 API（`navigator.clipboard`）只在安全上下文提供，而网页用 http 打开（规范 3.1）。
 * 复制：有 API 用 API；没有时用选中隐藏文本框 + `execCommand("copy")`，http 下也能复制。
 * 读取：http 下没有任何办法，只能让用户长按粘贴，所以只报告能不能读。
 */
export function canReadClipboard(): boolean {
  return window.isSecureContext && typeof navigator.clipboard?.readText === "function";
}

export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  try { return document.execCommand("copy"); } catch { return false; } finally { area.remove(); }
}
