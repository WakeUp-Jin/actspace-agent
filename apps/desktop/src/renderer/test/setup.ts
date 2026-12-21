import { afterEach, beforeEach } from "vitest";
import { createConsoleErrorGuard } from "./helpers/console-error-guard";
import { cancelPendingTimeoutsWhenDone } from "./helpers/pending-timeouts";

// 这里只放有没有 DOM 都要的；和 DOM 有关的都在 setup-dom.ts，有 DOM 时才加载。

// 没预期到的 console.error 算用例失败。要最先注册：afterEach 按注册的倒序执行，
// 这样检查排在 RTL 的卸载和 setup-dom.ts 的清理之后，卸载时打的报错也算进来。
const consoleErrorGuard = createConsoleErrorGuard();
beforeEach(() => { consoleErrorGuard.start(); });
afterEach(() => { consoleErrorGuard.finish(); });

if (typeof document !== "undefined") await import("./setup-dom");

// 测试文件跑完时取消还没触发的计时器，原因见 helpers/pending-timeouts.ts。
cancelPendingTimeoutsWhenDone();
