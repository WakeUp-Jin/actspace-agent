# Lint 与格式化约定

仓库用 [Biome](https://biomejs.dev) 做通用 lint；配置在根目录 `biome.jsonc`，每条偏离默认值的规则旁边都写了原因。仓库特有的约束（包边界、IPC 通道、设计 token、热路径读取等）仍由 `scripts/check-*.mjs` 负责，Biome 不替代它们。

## 命令

| 命令 | 做什么 | 什么时候跑 |
| --- | --- | --- |
| `pnpm lint` | 只报告 error，出现错误时失败 | 提交前。CI 的 `lint-typecheck` 任务运行 |
| `pnpm lint:report` | 按规则汇总所有 error / warning / info 的数量 | 想看存量债务，或清零某条规则准备升级为 error 时 |
| `pnpm exec biome lint --write <path>` | 应用安全自动修复；加 `--unsafe` 才会删未使用 import 之类 | 修自己改动的文件 |
| `pnpm format` | 只格式化相对 `main` 改过的文件 | 可选；格式化不进 CI |

Biome 读取 `.gitignore`。扫描 `apps/`、`packages/`、`scripts/`、`browser-bridge/`，排除 `test-fixtures/`、`generated/`、HTML 和 Astro 模板。完整配置见 [biome.jsonc](../../biome.jsonc)。

## 规则分层

- **error 会阻塞 CI**。React 的 `useHookAtTopLevel` 和 `useExhaustiveDependencies` 都是 error。普通 API 避免用 `use` 开头，防止被误判为 Hook。依赖检查允许额外的刷新键，确实要读最新回调时可用 ref，只依赖单个字段时先取出该字段。
- **其他常见错误**。清理未用导入和变量，产品代码用 `unknown` 再收窄，测试里的 mock 可用 `any`。`forEach` 的回调用块语句，避免与 `map`、`filter` 遗漏返回值混淆。`noFloatingPromises` 要求处理 Promise，明确不等待时用 `void` 并考虑异步错误。
- **warn 仍需排查**。例如点击响应缺少键盘支持、可聚焦元素被隐藏或 ARIA 角色缺少属性。用 `pnpm lint:report` 看当前分布，新增代码避免增加告警。
- **off 需了解原因**。例如对话框和行内编辑的自动聚焦、无稳定身份的派生列表索引等。各条理由与测试豁免写在配置对应项旁。
- **非空断言 `!` 的写法约束**（规则关了，靠约定守）：仓库没开 `noUncheckedIndexedAccess`，`arr[i]!`、`obj[key]!`、`match[1]!` 这类索引访问不需要 `!`，不要写；`!` 只用于 tsc 看不见的不变量，并且该不变量要在同一个函数里能看出来（前面的 `has()` / `length` 判断、同一闭包里的赋值）。看不出来的，用收窄或抛错代替。
- CSS 不由 Biome 检查，由 `check:frontend-tokens` / `check:frontend-theme` 负责。

## 抑制单处告警

确有理由时用带原因的行内注释，不要为单个位置改配置：

```ts
// biome-ignore lint/security/noDangerouslySetInnerHtml: html 来自 highlight.js，自带转义
dangerouslySetInnerHTML={{ __html: html }}
```

## 格式化

`biome.jsonc` 里格式化已配置（双引号、分号、2 空格、行宽 120），但**不强制**：存量代码大量单行超 200 字符，全库格式化会制造巨大 diff。`pnpm format` 只处理相对 `main` 改过的文件；对一个只改了几行的大文件运行它会重排整个文件，是否这么做自行判断。不要为了格式化单独提交全库改动。
