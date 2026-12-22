---
description: "独立服务和一次性命令行运行，以及数据目录锁的持有者核对。"
kind: "package-group"
---

# host

运行时由独立服务或一次性命令行进程装配。桌面应用、手机和网页都连接独立服务。两个宿主按各自的标记发布应用服务，调度交给 `agent-service`。桌面主进程不加载宿主，它核对数据目录由谁持有时只用 `host-lock`。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `agent-host` | 实现 | 全局 | 开 | 独立服务的传输层、认证、设置、恢复、订阅、文件与上传，供桌面、手机和网页连接；提供 `host.application` |
| `headless` | 实现 | 全局 | 开 | 命令行运行：一次提交、等待完成，输出结果；提供 `headless.runner` |
| `host-lock` | 库 | 库 | — | 读数据目录锁上的持有者记录、核对持有它的进程还在，取桌面启动器的锁；桌面主进程启动时加载，只引 JSONL 的写入租约和共享契约 |

## 包之间怎么连

- `agent-host` 和 `headless` 都 inject `session.runtime` 和 `agent.runtime`。`headless` 还使用 Host 端口 `actspace.host.headless`。
- `headless` 在 Host 端口未启用时直接返回；`agent-host` 只在远程 Host 标记存在时发布 `host.application`。
- 业务操作转给 `agent-service`（在 [`core/`](../core/README.md)）；`agent-host` 的传输层只持有连接、认证和订阅，断开连接不会取消 Agent Run。
- `agent-host` 的 `node-ports` 放 CLI 和远程 Host 共用的模型、工具、产物适配器；Host 引导代码在 CLI 启动器里，避免 `agent-host` 反向依赖 `core/runtime`。
- `agent-host` 和 `headless` 是 `core/runtime` 在装配层依赖的仅有的宿主包，没有能力包依赖它们。
- `host-lock` 只被 `agent-host` 和桌面端（`apps/desktop`）依赖。桌面端的生产依赖里没有 `agent-host`：主进程启动时不加载它，安装包里桌面端自己的 `node_modules` 也不装它带的模型 SDK。

## 入口与测试

- `agent-host/src/server.ts`、`auth.ts`、`rpc.ts`、`node-ports/`；`headless/src/runner.ts`；`host-lock/src/index.ts`。包 README 见 [agent-host](agent-host/README.md)、[host-lock](host-lock/README.md)。
- 测试在各包 `src/test/`：`pnpm --filter @actspace/agent-host test`、`pnpm --filter @actspace/host-lock test`；真实隔离进程测试 `node --test scripts/test/host-process.test.mjs`（先构建 runtime 和 CLI）。

## 怎么扩展

新增一种宿主形态：新建 `host/<名>`，inject `session.runtime` 和 `agent.runtime`，只在自己的 Host 标记存在时发布服务；在 `core/runtime/src/plugin-catalog.ts` 加一行（`loaders: host`），再在对应应用的装配里提供标记。业务操作走 `agent-service`，不要新建调度器。通用步骤见[总地图](../README.md)。
