/** 两个对象逐个字段比：字段是对象时比内容。`skip` 那个字段不比。 */
export function sameShallow(a: object, b: object, skip?: string): boolean {
  if (a === b) return true;
  const keys = Object.keys(a).filter((key) => key !== skip);
  if (keys.length !== Object.keys(b).filter((key) => key !== skip).length) return false;
  return keys.every((key) => {
    const x = (a as Record<string, unknown>)[key];
    const y = (b as Record<string, unknown>)[key];
    return Object.is(x, y) || (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y));
  });
}
