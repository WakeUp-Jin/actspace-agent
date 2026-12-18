# 沙箱（`sandbox`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

限制命令能访问的文件和网络

| 项 | 值 |
| --- | --- |
| 条目 id | `sandbox`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.sandbox` |
| 版本 | 0.1.0 |
| 源码 | `packages/sandbox/sandbox`（包 `@actspace/sandbox`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `sandbox`

## 依赖的服务

- `actspace.host.sandbox`（必需）

## 需要的 Host 能力

- `process`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`sandbox-nono`](sandbox-nono.md)：`sandbox`（必需）
- [`sandbox-seatbelt`](sandbox-seatbelt.md)：`sandbox`（必需）
- [`sandbox-windows`](sandbox-windows.md)：`sandbox`（必需）
- [`sandbox-appcontainer`](sandbox-appcontainer.md)：`sandbox`（必需）
- [`shell-tools`](shell-tools.md)：`sandbox`（可选）
- [`pwsh-tools`](pwsh-tools.md)：`sandbox`（可选）

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
