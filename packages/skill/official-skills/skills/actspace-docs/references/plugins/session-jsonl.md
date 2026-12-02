# 会话文件存储（`session-jsonl`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

把会话保存为本机的 JSONL 文件

| 项 | 值 |
| --- | --- |
| 条目 id | `session-jsonl`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.session.jsonl` |
| 版本 | 0.1.0 |
| 源码 | `packages/session/session-persistence-jsonl`（包 `@actspace/session-persistence-jsonl`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `session.storage`

## 依赖的服务

- `actspace.host.session`（必需）
- `session.journal`（必需）

## 需要的 Host 能力

- `filesystem.session`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`session-persistence`](session-persistence.md)：`session.storage`（必需）
- [`session-transcript`](session-transcript.md)：`session.storage`（必需）
- [`harness-evaluation`](harness-evaluation.md)：`session.storage`（可选）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
