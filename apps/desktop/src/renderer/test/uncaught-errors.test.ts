// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { reportUncaughtErrors } from "../uncaught-errors";

let errors: MockInstance<typeof console.error>;
let dispose: () => void;
// window 上没有别的 error 监听时，vitest 把派发的 error 事件算作用例里没接住的异常。
const otherListener = () => {};

beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  window.addEventListener("error", otherListener);
  dispose = reportUncaughtErrors();
});
afterEach(() => {
  dispose();
  window.removeEventListener("error", otherListener);
  errors.mockRestore();
});

function rejection(reason: unknown): Event {
  // jsdom 没有 PromiseRejectionEvent。
  return Object.assign(new Event("unhandledrejection"), { reason });
}

describe("reportUncaughtErrors", () => {
  it("prints the stack of an uncaught exception", () => {
    const error = new TypeError("kaput");
    window.dispatchEvent(new ErrorEvent("error", { error, message: error.message }));
    expect(errors.mock.calls).toEqual([["[uncaught]", error.stack]]);
  });

  it("prints the stack of an unhandled rejection", () => {
    const error = new Error("lost promise");
    window.dispatchEvent(rejection(error));
    expect(errors.mock.calls).toEqual([["[unhandled rejection]", error.stack]]);
  });

  it("stays quiet when there is no stack to add", () => {
    // 浏览器自己报的那一条已经有消息：ResizeObserver 这类没有错误对象的事件、拒绝原因不是 Error 的情况。
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    window.dispatchEvent(rejection("plain reason"));
    expect(errors).not.toHaveBeenCalled();
  });

  it("stops after dispose", () => {
    dispose();
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("late") }));
    window.dispatchEvent(rejection(new Error("late")));
    expect(errors).not.toHaveBeenCalled();
  });
});
