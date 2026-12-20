import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { RendererErrorLog, type RendererErrorLogLimits } from "../renderer-error-log";

const LIMITS: RendererErrorLogLimits = { windowMs: 1000, perWindow: 3, perRun: 100, maxChars: 60 };
const SOURCE = "file:///app/dist/assets/index.js";

function setup(limits?: RendererErrorLogLimits) {
  const log = vi.fn();
  const clock = { at: 0 };
  const errorLog = new RendererErrorLog(log, limits, () => clock.at);
  /** 一个窗口的 webContents，和从它的页面打一条 error 输出的函数。 */
  const openWindow = () => {
    const contents = new EventEmitter();
    errorLog.attach(contents);
    const emit = (message: string, extra: Record<string, unknown> = {}) => {
      contents.emit("console-message", { level: "error", message, lineNumber: 7, sourceId: SOURCE, frame: { parent: null }, ...extra });
    };
    return { contents, emit };
  };
  const texts = () => log.mock.calls.filter(([message]) => message === "renderer console error").map(([, details]) => details.text);
  return { log, clock, openWindow, texts, ...openWindow() };
}

describe("renderer error log", () => {
  it("logs error output from the page with where it came from, and nothing below error level", () => {
    const { log, emit } = setup(LIMITS);
    emit("[main] render failed TypeError: kaput");
    emit("from an eval", { sourceId: "", lineNumber: 3 });
    for (const level of ["warning", "info", "debug"]) emit(`a ${level}`, { level });
    expect(log.mock.calls).toEqual([
      ["renderer console error", { text: "[main] render failed TypeError: kaput", source: SOURCE, line: 7 }],
      ["renderer console error", { text: "from an eval" }],
    ]);
  });

  it("skips output from an embedded page, and keeps it when the frame cannot be read", () => {
    const { emit, texts } = setup(LIMITS);
    emit("embedded", { frame: { parent: {} } });
    emit("no frame", { frame: null });
    const disposed = { get parent(): unknown { throw new Error("Render frame was disposed"); } };
    expect(() => emit("disposed frame", { frame: disposed })).not.toThrow();
    expect(texts()).toEqual(["no frame", "disposed frame"]);
  });

  it("removes keys, bearer tokens and credentials in URLs from the text and the source", () => {
    const { log, emit } = setup({ ...LIMITS, maxChars: 400 });
    emit("key sk-test-abcdefgh sent Authorization: Bearer abc.def-ghi to https://alice:hunter2@example.com/v1", {
      sourceId: "http://bob:swordfish@localhost:5173/src/main.tsx",
    });
    expect(log.mock.calls).toEqual([["renderer console error", {
      text: "key [REDACTED] sent Authorization: Bearer [REDACTED] to https://[REDACTED]@example.com/v1",
      source: "http://[REDACTED]@localhost:5173/src/main.tsx",
      line: 7,
    }]]);
  });

  it("cuts long text after redacting, so the start of a key is never left at the cut", () => {
    const { emit, texts } = setup(LIMITS);
    // 截断处落在密钥中间：先截断的话，密钥只剩开头几个字符，认不出来。
    emit(`${"x".repeat(41)} sk-test-abcdefgh ${"y".repeat(40)}`);
    const [text] = texts();
    expect(text).toBe(`${"x".repeat(41)} [REDAC…[truncated]`);
    expect(text).toHaveLength(LIMITS.maxChars);
  });

  it("writes the same text once per window and caps how many different ones it writes", () => {
    const { log, clock, emit, texts } = setup(LIMITS);
    for (const message of ["a", "a", "b", "a", "c", "d", "e", "a"]) emit(message);
    expect(log.mock.calls.map(([message, details]) => [message, details.text ?? details])).toEqual([
      ["renderer console error", "a"],
      ["renderer console error", "b"],
      ["renderer console error", "c"],
      // 第一次丢弃时留一条，之后这个时间窗里不再写。
      ["renderer console errors over limit", { limit: 3, windowSeconds: 1 }],
    ]);

    clock.at = 999;
    emit("still the same window");
    expect(log).toHaveBeenCalledTimes(4);

    // 下一个时间窗的第一条输出到来时，先补上一个时间窗没写的条数。
    clock.at = 1000;
    emit("a");
    expect(log.mock.calls.slice(4)).toEqual([
      ["renderer console errors skipped", { repeated: 2, dropped: 4 }],
      ["renderer console error", { text: "a", source: SOURCE, line: 7 }],
    ]);

    // 上一个时间窗没有漏掉的，就不写这一条。
    clock.at = 2000;
    emit("f");
    expect(texts()).toEqual(["a", "b", "c", "a", "f"]);
    expect(log).toHaveBeenCalledTimes(7);
  });

  it("stops for the rest of the run once it has written perRun entries", () => {
    const { log, clock, contents, emit, texts } = setup({ ...LIMITS, perRun: 5 });
    for (const message of ["1", "2", "3"]) emit(message);
    clock.at = 1000;
    for (const message of ["4", "5", "6"]) emit(message);
    clock.at = 60_000;
    emit("7");
    expect(texts()).toEqual(["1", "2", "3", "4", "5"]);
    expect(log.mock.calls.at(-1)).toEqual(["renderer console errors stopped", { limit: 5 }]);

    // 渲染进程退出不受条数限制。
    contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 139 });
    expect(log.mock.calls.at(-1)).toEqual(["renderer process gone", { reason: "crashed", exitCode: 139 }]);
  });

  it("counts every window it is attached to against the same limits", () => {
    const { log, emit, openWindow, texts } = setup(LIMITS);
    const reopened = openWindow();
    emit("1");
    reopened.emit("2");
    emit("3");
    reopened.emit("4");
    expect(texts()).toEqual(["1", "2", "3"]);
    expect(log.mock.calls.at(-1)).toEqual(["renderer console errors over limit", { limit: 3, windowSeconds: 1 }]);
  });

  it("allows 20 different entries a minute by default", () => {
    const { clock, emit, texts } = setup();
    for (let index = 0; index < 25; index += 1) emit(`error ${index}`);
    expect(texts()).toHaveLength(20);
    clock.at = 59_999;
    emit("too early");
    expect(texts()).toHaveLength(20);
    clock.at = 60_000;
    emit("next minute");
    expect(texts().at(-1)).toBe("next minute");
  });
});
