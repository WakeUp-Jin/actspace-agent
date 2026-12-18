---
description: "命令沙箱的策略合并、后端选择和执行生命周期。支持 nono、Seatbelt、Microsoft ProcessContainer 和 AppContainer。"
kind: "package-group"
---

# sandbox

`sandbox` 根据策略限制命令的文件和网络访问。`tool-shell` 和 `tool-pwsh` 在审批时分别确定隔离状态。沙箱服务按必需能力选择已注册的后端，通过 Host 端口 `actspace.host.sandbox` 启动进程。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `sandbox` | 接口 | 会话 | 开 | 沙箱服务：策略合并、后端注册表与选择、执行生命周期、状态；提供 `sandbox`，不接受任何配置 |
| `sandbox-nono` | 实现 | 会话 | 开 | 跨平台的 nono 后端（优先级 100） |
| `sandbox-windows` | 实现 | 会话 | 开 | Windows x64 首选的 Microsoft ProcessContainer 后端（`windows`，优先级 100） |
| `sandbox-appcontainer` | 实现 | 会话 | 开 | Windows x64 的离线 PowerShell 后端（`appcontainer`，优先级 50），使用临时工作区副本 |
| `sandbox-seatbelt` | 实现 | 会话 | 开 | macOS Seatbelt 后端（优先级 50） |

## 包之间怎么连

```
actspace.host.sandbox（Host 端口：spawn / run）
        ↓ inject
     sandbox ──provides──→ `sandbox` 服务 ←── register(backend) ── sandbox-nono
        ↑                                                        ├─ sandbox-seatbelt
   tool-shell / tool-pwsh（可选 inject）                          ├─ sandbox-windows
                                                                 └─ sandbox-appcontainer
```

- `sandbox` inject `actspace.host.sandbox`，提供 `sandbox` 服务。后端按优先级排序，选择时要求所需能力全部是 `full`；没有任何可用后端就返回原因。
- 各后端都 inject `sandbox` 和 `actspace.host.sandbox`，在 `apply` 里 `sandbox.register(createXBackend(host))`，卸载时自动取消注册。后端实现 `SandboxBackend`（`id`、`priority`、`probe()`、`prepare(policy)`，定义在 `sandbox/src/types.ts`）。
- 两个 Shell 工具只依赖接口包。未加载沙箱或没有满足策略的后端时，按沙箱外执行的权限规则评估。批准隔离执行后准备失败，直接返回失败。
- 后端清单的 `admitOnHost: true` 允许 Host 准入 manifest，具体行为在会话的 Harness 中加载。

## Windows x64 的选择顺序

Windows 10 和 11 都先探测 [Microsoft ProcessContainer](sandbox-windows/README.md)。当它无法满足所需能力时，选择器再评估 [AppContainer](sandbox-appcontainer/README.md)。AppContainer 仅支持 `pwsh` 的 PowerShell 7 和 Windows PowerShell 5.1。它禁用网络，只允许在临时副本里工作，成功退出后有限回写。它不支持 Git Bash。能力探测通过后，启动、命令或回写失败也不会自动换后端重试。

## 入口与测试

- 沙箱服务的入口在 `sandbox/src/service.ts`，选择与策略见 `select.ts` 和 `policy.ts`。每个后端在自己的 `src/backend.ts` 实现启动准备。
- 测试在各包 `src/test/`：`pnpm --filter @actspace/sandbox test`，其他包同理。
- 设计见[沙箱设计](../../docs/design-docs/execution-safety/agent-沙箱设计.md)和[Windows 命令执行与 PowerShell 插件](../../docs/design-docs/tool-system/agent-windows-shell.md)。

## 怎么扩展

**新增一个沙箱后端**（例如 Linux 的 bwrap）要改的地方：

1. 新建 `sandbox/sandbox-<名>`：`src/manifest.ts`（含 `display`，inject `sandbox`、`actspace.host.sandbox`，Host 能力 `process`）、`src/plugin.ts`（照 `sandbox-nono` 的 `apply` 注册后端）、`src/backend.ts`（实现 `SandboxBackend`，设定 `priority`）、生命周期测试。
2. 在 `core/runtime/src/plugin-catalog.ts` 加 import 和一行（`loaders: harness`，`directory: "sandbox"`，`admitOnHost: true`，放在其他沙箱行之后）。
3. 把包加到 `core/runtime/package.json` 的依赖、`core/runtime/tsconfig.build.json` 的 `references`，把 manifest 和 package.json 路径加进 `scripts/contract-matrix/source-registry.mjs`。
4. 运行 `pnpm --filter @actspace/runtime build && pnpm generate:plugin-loader && pnpm gen:contract-matrix`。
5. 在上面的包表里加一行，跑 `pnpm check:packages && pnpm check:docs`。

`sandbox` 和 `tool-shell` 不用改。通用步骤见[总地图](../README.md)。
