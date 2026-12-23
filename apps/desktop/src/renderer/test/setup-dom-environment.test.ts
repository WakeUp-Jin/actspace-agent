// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { hasPreloadBridge } from "../api/bridge";

// 第一行的注释让这一个 `.test.ts` 跑在 jsdom 里。这两条守的是 vitest.config.ts 和 setup.ts 对这类文件的接线。
describe("第一行写了 @vitest-environment jsdom 的 .test.ts", () => {
  it("有 DOM，setup-dom.ts 那一套也加载了", () => {
    const button = document.body.appendChild(document.createElement("button"));
    expect(button).toBeInTheDocument();
    button.remove();
    expect(hasPreloadBridge()).toBe(true);
  });

  // 留在 renderer-logic 里也能跑，但那边有自己的转译缓存：这类文件引到的界面模块要再转译一遍，算在用例的时间里。
  it("和 .test.tsx 在同一个 project 里", ({ task }) => {
    expect(task.file.projectName).toBe("renderer");
  });
});

// setup-dom.ts 给 URL.createObjectURL 垫的那一层：Vitest 5.1 读不了 jsdom 31 的 Blob，原因见那里的注释。
describe("URL.createObjectURL", () => {
  it("给 jsdom 的 File 和 Blob 各发一个不重复的 blob: 地址", () => {
    const first = URL.createObjectURL(new File(["image"], "photo.png", { type: "image/png" }));
    const second = URL.createObjectURL(new Blob(["image"]));
    expect(first).toMatch(/^blob:/);
    expect(second).toMatch(/^blob:/);
    expect(second).not.toBe(first);
    expect(() => URL.revokeObjectURL(first)).not.toThrow();
  });

  it("参数不是 Blob 时照旧报错，不当成读不了的 Blob 处理", () => {
    expect(() => URL.createObjectURL("photo.png" as unknown as Blob)).toThrow();
  });
});
