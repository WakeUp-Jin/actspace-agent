import { expect, it, vi } from "vitest";
import { fileClick } from "../components/files/file-click";

it("文件链接保留行号，只有双击的第二下请求保留，键盘打开沿用单击行为", () => {
  const open = vi.fn();
  const click = fileClick(open, "a.txt", 42);
  click();
  click({ detail: 1 });
  click({ detail: 2 });
  expect(open.mock.calls).toEqual([["a.txt", 42], ["a.txt", 42], ["a.txt", 42, true]]);
});
