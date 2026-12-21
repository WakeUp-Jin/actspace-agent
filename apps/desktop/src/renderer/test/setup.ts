import { afterEach, beforeEach } from "vitest";
import { createConsoleErrorGuard } from "./helpers/console-error-guard";
import { cancelPendingTimeoutsWhenDone } from "./helpers/pending-timeouts";

// renderer 的两个 project 共用这一份（见 vitest.config.ts）：`.test.tsx` 跑在 jsdom 里；
// `.test.ts` 默认跑在 node 里，文件第一行写了 `// @vitest-environment jsdom` 的跑在 jsdom 里。
// 这里只放两种环境都要的，和 DOM 有关的都在 setup-dom.ts。

// 没预期到的 console.error 算用例失败。要最先注册：afterEach 按注册的倒序执行，
// 这样检查排在 RTL 的卸载和 setup-dom.ts 的清理之后，卸载时打的报错也算进来。
const consoleErrorGuard = createConsoleErrorGuard();
beforeEach(() => { consoleErrorGuard.start(); });
afterEach(() => { consoleErrorGuard.finish(); });

if (typeof document !== "undefined") await import("./setup-dom");

// 测试文件跑完时取消还没触发的计时器，原因见 helpers/pending-timeouts.ts。
cancelPendingTimeoutsWhenDone();
