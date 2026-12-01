---
description: "统计读取：用量、Harness 统计和上下文历史的可丢弃读取模型，做成 Host 插件。"
kind: "package-group"
---

# stats

会话日志和运行时统计文件是事实源；这里的读取模型是从它们派生出来的 SQLite 数据，可以整个删掉重建。读取模型原来在桌面主进程里，现在做成 Host 插件，桌面端和独立 Host 都能用，Harness 工程师也能通过它读指标。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `stats-read-model` | 实现 | 全局+会话 | 开 | 全局：用量活动、「Harness 统计」、上下文历史和会话列表分页的读取服务，提供 `stats.read-model`（从桌面主进程搬来）。会话：`harness_stats` 只读查询工具，和统计页用同一份数字 |

## 包之间怎么连

- 服务接口和类型在 `stats-read-model/src/types.ts`：`StatsReadModelService` 的方法照搬桌面端 `UsageReadModelService` 对外的那几个，读会话日志用的 `StatsSessionReader` 替换原来对桌面运行时注册表的依赖。
- 没有 Host 能力要求。全局入口提供读取服务；会话入口 `stats-query` 注册 `harness_stats` 工具。
- 使用方：`core/runtime`（装配）、`apps/desktop`（IPC 处理函数改为经服务调用）、`host/agent-host`（独立 Host）。

## 入口与测试

- `stats-read-model/src/plugin.ts`（读取服务）、`tools.ts`（查询工具）、`types.ts`（接口和服务键）。
- 测试在 `stats-read-model/src/test/`：`pnpm --filter @actspace/stats-read-model test`。

## 怎么扩展

新增一类统计查询：在 `StatsReadModelService` 加方法，并在 `@actspace/shared` 里定义入参和返回类型。通用步骤见[总地图](../README.md)。
