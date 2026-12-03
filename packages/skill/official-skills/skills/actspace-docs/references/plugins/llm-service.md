# 模型服务（`llm-service`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

连接模型提供商并转发请求

| 项 | 值 |
| --- | --- |
| 条目 id | `llm-service`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | host + harness |
| 插件 id | `actspace.llm.service` |
| 版本 | 0.1.0 |
| 源码 | `packages/llm/llm-service`（包 `@actspace/llm-service`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `llm.service`
- `llm.routes`

## 依赖的服务

- `actspace.host.llm`（必需）

## 需要的 Host 能力

- `network.provider`（可选）

## 注册的工具

没有。

## 谁依赖它

- [`desktop-app`](desktop-app.md)：`llm.service`（必需）
- [`harness-evaluation`](harness-evaluation.md)：`llm.service`（必需）
- [`auto-review`](auto-review.md)：`llm.service`（必需）
- [`compaction-runtime`](compaction-runtime.md)：`llm.service`（必需）
- [`image-inspection`](image-inspection.md)：`llm.service`（必需）
- [`agent-factory`](agent-factory.md)：`llm.service`（必需）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
