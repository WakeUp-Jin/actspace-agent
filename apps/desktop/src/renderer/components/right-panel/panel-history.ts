/** 只记仍打开的面板，每项最多一条。切换时记下离开的面板，关闭时由调用方移除。 */
export function rememberPanel<T extends string>(recent: readonly T[], current: T | null): readonly T[] {
  if (current === null || recent[0] === current) return recent;
  return [current, ...recent.filter((id) => id !== current)];
}
