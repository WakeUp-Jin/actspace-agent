import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { TooltipProvider } from "../components/ui/Tooltip";
import { resetBridge, setupBridge } from "./helpers/bridge";
import { createConsoleErrorGuard } from "./helpers/console-error-guard";
import { resetDocumentParsingAvailableForTests } from "../components/composer/attachment-entry";

vi.mock("@testing-library/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@testing-library/react")>();

  return {
    ...actual,
    render: (ui: React.ReactElement, options?: Parameters<typeof actual.render>[1]) => {
      const UserWrapper = options?.wrapper;

      function Wrapper({ children }: { children: React.ReactNode }) {
        const wrappedChildren = UserWrapper
          ? React.createElement(UserWrapper, null, children)
          : children;

        return React.createElement(
          TooltipProvider,
          // biome-ignore lint/correctness/noChildrenProp: TooltipProviderProps 把 children 声明为必填，走第三个参数过不了 tsc
          { delayDuration: 0, skipDelayDuration: 0, children: wrappedChildren },
        );
      }

      return actual.render(ui, { ...options, wrapper: Wrapper });
    },
  };
});

// 没预期到的 console.error 算用例失败。要最先注册：afterEach 按注册的倒序执行，
// 这样检查排在 RTL 的卸载和下面的清理之后，卸载时打的报错也算进来。
const consoleErrorGuard = createConsoleErrorGuard();
beforeEach(() => { consoleErrorGuard.start(); });
afterEach(() => { consoleErrorGuard.finish(); });

// 每个 renderer 用例默认装一个完整的 mock bridge，用例里用 `setupBridge(overrides)` 替换。
beforeEach(() => { setupBridge(); });
afterEach(() => {
  resetBridge();
  // 「文档解析」可用状态是模块级共享值。
  resetDocumentParsingAvailableForTests();
  // 14 T20：所有会话的未确认提交都存 localStorage，用例之间不能互相影响。
  for (const key of Object.keys(localStorage)) if (key.startsWith("actspace:pending-submission:")) localStorage.removeItem(key);
  // 侧栏视图选项和折叠状态也存 localStorage。
  localStorage.removeItem("actspace.sidebar.view.v1");
});

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver = ResizeObserverMock as typeof ResizeObserver;

// jsdom 不实现布局，所以没有 scrollIntoView。凡是「把命中滚进可见区」这类代码
// 在测试里都会抛 TypeError，补一个空实现即可（滚动本身不属于单测的验收范围）。
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// Radix 的 Select、DropdownMenu、ContextMenu 在 pointerdown 时调用 hasPointerCapture / releasePointerCapture，
// 并用 PointerEvent 区分鼠标与触摸。jsdom 没有这些，缺了会在打开时抛 TypeError。
if (typeof window.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}
const proto = window.HTMLElement.prototype;
if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
