import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// renderer 里要 DOM 的 `.test.ts`：文件里写了 `// @vitest-environment jsdom` 的那些（和 Vitest 自己认这行注释用的是同一个正则）。
// 下面把它们和 `.test.tsx` 放进同一个 project。每个 project 有自己的转译缓存，留在 renderer-logic 里的话，
// mock bridge 和它们引到的界面模块要再转译一遍，而且落在用例自己的时间里。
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
