# 审批（`tools-approval`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

危险操作前先征求你的同意

| 项 | 值 |
| --- | --- |
| 条目 id | `tools-approval`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.tools.approval` |
| 版本 | 0.1.0 |
| 源码 | `packages/approval/approval`（包 `@actspace/approval`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.approval`

## 依赖的服务

没有。

## 需要的 Host 能力

- `approval`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`tools-runtime`](tools-runtime.md)：`tools.approval`（必需）

## 改动何时生效

替换或停用这个插件：下一条消息生效（换一份 Harness）。原因：内核插件。
