// 由 scripts/check-startup-budget.mjs 用 `--import` 注入 Host 进程：记下 Host 报告启动结果之前加载过的每个模块文件。
// 只在量启动预算时用，不进产品。
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

const loaded = new Set();
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) loaded.add(url);
    return nextLoad(url, context);
  },
});

const send = process.send?.bind(process);
if (send) {
  process.send = (message, ...rest) => {
    if (message?.kind === "listening" || message?.kind === "failed") {
      writeFileSync(process.env.ACTSPACE_STARTUP_TRACE, JSON.stringify({ modules: [...loaded], rss: process.memoryUsage().rss }));
    }
    return send(message, ...rest);
  };
}
