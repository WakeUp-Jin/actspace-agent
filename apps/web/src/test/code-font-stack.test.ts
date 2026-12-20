import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// 浏览器里通用的 monospace 由浏览器和系统语言决定，中文 Windows 上可能是新宋体。
// 栈里点名的字体一个都没装时，要先落到系统自带的等宽字体上：iOS 和 macOS 的 ui-monospace / Menlo、Windows 的 Consolas。
it("the code font stack names a built-in Apple and Windows font before generic monospace", () => {
  const css = readFileSync(join(__dirname, "..", "styles", "tokens.css"), "utf8");
  const stack = /--act-font-mono:\s*([^;]+);/.exec(css)?.[1] ?? "";
  const families = stack.split(",").map(family => family.trim().replace(/^"(.*)"$/, "$1"));
  expect(families.at(-1)).toBe("monospace");
  expect(families).toEqual(expect.arrayContaining(["ui-monospace", "Menlo", "Consolas"]));
});
