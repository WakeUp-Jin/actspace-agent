/** 部分输入法在候选上屏的最后一次按键上只报告 229。 */
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Radix 在 document 捕获阶段处理 Esc，等输入框的 React 事件已来不及。 */
export function keepOpenDuringComposition(event: KeyboardEvent): void {
  if (isImeKey(event)) event.preventDefault();
}
