import { describe, expect, it } from "vitest";

// `.test.ts` 默认跑在 node 里（vitest.config.ts 的 renderer-logic）。这两条守的是那份配置和 setup.ts 在 node 里的接线。
describe("没写 @vitest-environment 的 .test.ts", () => {
  // 环境被改回 jsdom 时别的用例照样全过，只是每个纯逻辑的测试文件多花半秒多，没有这一条不会有人发现。
  it("跑在 node 里，没有 DOM", () => {
    expect(typeof document).toBe("undefined");
    expect(typeof window).toBe("undefined");
  });

  // 标了 fails：守卫让它失败才算通过，接线掉了它就变红。
  it.fails("没预期到的 console.error 让用例失败", () => {
    console.error("unexpected（setup-node-environment.test 故意打的，用来确认 node 里也接了报错守卫）");
  });
});
