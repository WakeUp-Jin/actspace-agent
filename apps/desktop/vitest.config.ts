import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// renderer 里要 DOM 的 `.test.ts`：文件里写了 `// @vitest-environment jsdom` 的那些（和 Vitest 自己认这行注释用的是同一个正则）。
// 下面把它们和 `.test.tsx` 放进同一个 project：要 DOM 的都在 renderer 里，跑在同一个池里。
const ENVIRONMENT_COMMENT = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;
const domLogicTests = readdirSync(resolve(__dirname, "src/renderer"), { recursive: true, encoding: "utf8" })
  .map((file) => `src/renderer/${file.replaceAll("\\", "/")}`)
  .filter((file) => /\/test\/.*\.test\.ts$/.test(file))
  .filter((file) => ENVIRONMENT_COMMENT.exec(readFileSync(resolve(__dirname, file), "utf8"))?.[1] === "jsdom")
  .sort();

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ["@actspace/stats-read-model", "@actspace/python-runtime", "@actspace/session-storage", "@actspace/session-journal"],
    alias: {
      "@actspace/shared/model-catalog-data": resolve(__dirname, "../../packages/util/shared/src/generated/model-catalog.generated.ts"),
      "@actspace/shared/desktop-bridge": resolve(__dirname, "../../packages/util/shared/src/desktop-bridge/index.ts"),
      "@actspace/shared/host-protocol": resolve(__dirname, "../../packages/util/shared/src/host-protocol/index.ts"),
      "@actspace/shared/runtime-v2": resolve(__dirname, "../../packages/util/shared/src/runtime-v2/index.ts"),
      "@actspace/shared/composer-reference-validation": resolve(__dirname, "../../packages/util/shared/src/composer-reference-validation.ts"),
      "@actspace/shared/session-list-page": resolve(__dirname, "../../packages/util/shared/src/session-list-page.ts"),
      "@actspace/shared/session-locator": resolve(__dirname, "../../packages/util/shared/src/session-locator.ts"),
      "@actspace/shared": resolve(__dirname, "../../packages/util/shared/src/index.ts"),
      "@actspace/shared/session-selectors": resolve(__dirname, "../../packages/util/shared/src/session-selectors.ts"),
    },
  },
  test: {
    globals: true,
    // 按「要不要 DOM」分成三个 project，不要 DOM 的不起 jsdom：
    // - main：主进程测试，node。
    // - renderer：要 DOM 的，jsdom。`.test.tsx`，加上第一行写了 `// @vitest-environment jsdom` 的 `.test.ts`。
    // - renderer-logic：其余的 `.test.ts`，当纯逻辑跑在 node 里。
    //   新写的 `.test.ts` 用到 DOM（renderHook、document、localStorage、mock bridge）会报 `document is not defined`、
    //   `window is not defined` 这一类错，在文件第一行加 `// @vitest-environment jsdom`。
    // setup 文件 main 用自己的；renderer 的两个 project 共用一份，它只在有 DOM 时加载 jest-dom、React、Radix 和 mock bridge。
    // setupFiles 不要提回配置的根上：main 的测试文件每个都加载一遍 renderer 的 setup，比跑用例本身还慢。
    //
    // renderer 用 vmForks 池：一个 worker 进程接着跑多个测试文件，每个文件一个新的 vm 上下文，
    // 不用每个文件都重新起进程、重新加载 React 和 jsdom。和默认的 forks 池不一样的地方
    // （写用例时怎么办见 docs/design-docs/frontend/front-preload-bridge与mock规范.md §8）：
    // - 全局对象就是 jsdom 的 window，`setTimeout` 这些是 jsdom 的，不是 Node 的；
    // - `structuredClone` 的结果、Node 内置模块给的对象来自上下文外面，`instanceof`、`toStrictEqual` 对不上；
    // - 同一个 worker 里的文件共用 `process` 和 Node 的内置模块对象（环境变量、`process.on` 的监听、当前目录），改了要在用例里还原；
    // - 加载过的模块留在 worker 里不释放，所以要设 vmMemoryLimit：一个文件跑完时 worker 的堆超过它就换一个新的。
    //   这一项 Vitest 只读配置根上的，写在 project 里不生效。不设的话默认是总内存除以 worker 数
    //   （16 GB 内存、4 核机器默认 3 个 worker 时约 5.3 GB），比 Node 默认的堆上限还高，worker 可能先内存溢出。
    // 要回到每个文件一个进程（排查是不是文件之间互相影响时），命令行加 `--pool=forks`。
    vmMemoryLimit: "800MB",
    projects: [
      {
        extends: true,
        test: {
          name: "main",
          environment: "node",
          include: ["src/main/**/test/**/*.test.{ts,tsx}", "../../scripts/test/desktop-service/**/*.test.ts"],
          setupFiles: ["./src/main/test/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "renderer",
          environment: "jsdom",
          pool: "vmForks",
          include: ["src/renderer/**/test/**/*.test.tsx", ...domLogicTests],
          setupFiles: ["./src/renderer/test/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "renderer-logic",
          environment: "node",
          include: ["src/renderer/**/test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...domLogicTests],
          setupFiles: ["./src/renderer/test/setup.ts"],
        },
      },
    ],
  },
});
