import { render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { createConsoleErrorGuard } from "./helpers/console-error-guard";

function setup() {
  const print = vi.fn();
  const target: Pick<Console, "error"> = { error: print };
  return { print, target, guard: createConsoleErrorGuard(target) };
}

describe("createConsoleErrorGuard", () => {
  it("用例里没有 console.error：结束时不抛", () => {
    const { guard } = setup();
    guard.start();
    expect(() => guard.finish()).not.toThrow();
  });

  it("没接住的 console.error 照常打印，结束时抛错：按第一行归并，写出次数，不带组件栈", () => {
    const { guard, target, print } = setup();
    const warning = "Warning: An update to %s inside a test was not wrapped in act(...).\n    at %s";
    const failure = new Error("boom");
    guard.start();
    target.error(warning, "Sidebar", "Sidebar (Sidebar.tsx:1:1)");
    target.error(warning, "Sidebar", "SidebarSessions (Sidebar.tsx:2:2)");
    target.error("Failed to list Host connections", failure);

    expect(print.mock.calls).toEqual([
      [warning, "Sidebar", "Sidebar (Sidebar.tsx:1:1)"],
      [warning, "Sidebar", "SidebarSessions (Sidebar.tsx:2:2)"],
      ["Failed to list Host connections", failure],
    ]);
    let message = "";
    try { guard.finish(); } catch (error) { message = (error as Error).message; }
    expect(message).toContain("这个用例里有 3 次没预期到的 console.error");
    expect(message).toContain("  2 次  Warning: An update to Sidebar inside a test was not wrapped in act(...).\n");
    expect(message).toContain("  1 次  Failed to list Host connections Error: boom\n");
    expect(message).not.toContain("Sidebar.tsx");
    expect(message).toContain("front-preload-bridge与mock规范.md §8");
  });

  it("报错多于 8 种时只列前 8 种，其余合成一行", () => {
    const { guard, target } = setup();
    guard.start();
    for (let index = 1; index <= 10; index += 1) target.error(`problem ${index}`);

    let message = "";
    try { guard.finish(); } catch (error) { message = (error as Error).message; }
    expect(message).toContain("这个用例里有 10 次没预期到的 console.error");
    expect(message).toContain("  1 次  problem 8\n  ……另有 2 种\n");
    expect(message).not.toContain("problem 9");
    // act 的修法只在有 act 警告时才提。
    expect(message).not.toContain("not wrapped in act");
  });

  it("用例自己 spy 接住的不记；spy 还原以后接着记", () => {
    const { guard, target, print } = setup();
    guard.start();
    const caught = vi.spyOn(target, "error").mockImplementation(() => {});
    target.error("expected");
    expect(caught).toHaveBeenCalledExactlyOnceWith("expected");
    expect(print).not.toHaveBeenCalled();

    caught.mockRestore();
    target.error("unexpected");
    expect(() => guard.finish()).toThrow(/有 1 次没预期到的 console\.error：\n {2}1 次 {2}unexpected\n/);
  });

  it("上一个用例没还原的 spy，下一个用例开始时换掉", () => {
    const { guard, target } = setup();
    guard.start();
    vi.spyOn(target, "error").mockImplementation(() => {});
    guard.finish();

    guard.start();
    target.error("unexpected");
    expect(() => guard.finish()).toThrow(/unexpected/);
  });

  it("记录不带到下一个用例；两个用例之间的报错只打印不记", () => {
    const { guard, target, print } = setup();
    guard.start();
    target.error("first");
    expect(() => guard.finish()).toThrow(/first/);

    target.error("between tests");
    expect(print).toHaveBeenLastCalledWith("between tests");
    guard.start();
    expect(() => guard.finish()).not.toThrow();
  });
});

// 下面几条走 setup.ts 里真正接上的那个守卫。标了 fails 的用例：守卫让它失败才算通过，接线掉了它就变红。
describe("setup.ts 接上的守卫", () => {
  const ON_PURPOSE = "（console-error-guard.test 故意打的，用来确认守卫会让用例失败）";

  it.fails("没预期到的 console.error 让用例失败", () => {
    console.error(`unexpected ${ON_PURPOSE}`);
  });

  it.fails("卸载时打的报错也算：检查排在 RTL 的自动卸载之后", () => {
    function LogsOnUnmount() {
      useEffect(() => () => console.error(`logged on unmount ${ON_PURPOSE}`), []);
      return null;
    }
    render(<LogsOnUnmount />);
  });

  it.fails("用例结束时还在 Promise 链上的更新也算：卸载界面之前先等它们落地", () => {
    // React 的警告里只带得上组件名，所以名字里写明是故意的。
    function LateUpdateOnPurpose() {
      const [label, setLabel] = useState("loading");
      useEffect(() => {
        // 链要够长：短的在 Vitest 自己从用例走到 afterEach 的那几次让出里就落地了，测不出 setup-dom.ts 有没有等。
        let chain = Promise.resolve();
        for (let link = 0; link < 200; link += 1) chain = chain.then(() => {});
        void chain.then(() => setLabel("loaded"));
      }, []);
      return <span>{label}</span>;
    }
    render(<LateUpdateOnPurpose />);
  });

  it("用例自己接住并断言的 console.error 不算", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    console.error("expected");
    expect(logged).toHaveBeenCalledExactlyOnceWith("expected");
    logged.mockRestore();
  });
});
