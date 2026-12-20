import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { TooltipProvider } from "../components/ui/Tooltip";
import { resetBridge, setupBridge } from "./helpers/bridge";
import { createConsoleErrorGuard } from "./helpers/console-error-guard";
import { resetDocumentParsingAvailableForTests } from "../components/composer/attachment-entry";
import { cancelPendingTimeoutsWhenDone } from "./helpers/pending-timeouts";

// 只让出微任务，不让出宏任务：由 Promise 串起来的更新（mock bridge 的读取、Radix 弹层异步算出的位置）会落地，
// 计时器和 requestAnimationFrame 不会到期，所以结果不随机器快慢变化。
// 实测 Radix 弹层的定位要一百多次让出才落地，取 1000 留足余量；一千次让出不到 0.1 毫秒。
const PROMISE_HOPS = 1000;
async function letPromiseChainsLand(): Promise<void> {
  for (let hop = 0; hop < PROMISE_HOPS; hop += 1) await null;
}

vi.mock("@testing-library/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@testing-library/react")>();
  // RTL 在上面那一行加载时注册了卸载界面的 afterEach。紧跟着注册这一个，按倒序它排在卸载之前：
  // 用例结束时还在路上的更新落在界面还挂着的时候，由下面的报错守卫按「not wrapped in act」判失败。
  // 不这样做的话它们落在卸载之后，什么也不报，只要卸载的时机一变（升级 React、Radix、Vitest）就会成片翻红。
  afterEach(letPromiseChainsLand);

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

// 测试文件跑完时取消还没触发的计时器，原因见 helpers/pending-timeouts.ts。
cancelPendingTimeoutsWhenDone();
