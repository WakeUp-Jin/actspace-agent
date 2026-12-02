# P1 统计搬到后端，加查询工具（分工计划，Codex high）

设计：[V2-01](../../../design-docs/自进化的方案设计/V2-01-Harness工程师-被动自进化.md) 7.2；统计本身的设计见 [11-Harness统计设计](../../../design-docs/自进化的方案设计/11-Harness统计设计.md)。

## 做什么

把桌面主进程里的统计读取（用量、Harness 统计、上下文历史、Bash 程序统计）整体搬进 P0 建好的 `packages/stats/stats-read-model/`，做成 Host 插件，提供 P0 定义的统计读取服务。再加一个 Agent 查询工具。统计页的界面和返回的数字都不变。

1. **搬代码。** 把 `apps/desktop/src/main/runtime-v2/` 下这些文件搬进新包：`usage-*.ts`、`harness-stats-*.ts`、`context-history-*.ts`、`read-model-*.ts`、`bash-programs*.ts`，以及只被它们用的辅助文件和测试。是"搬"，不是重写：逻辑和 SQL 保持原样。只改两处：
   - **读会话日志**：现在依赖 `DesktopRuntimeRegistry`（`usage-read-model.ts` 第 19–21 行的 `readSessionEventBatch`、`inspectSessionEvents`）。改成新包里定义的一个读取接口，插件在 Host 里用会话存储实现它。
   - **Worker 的路径**：现在是 `join(__dirname, "usage-read-model-worker.js")`（`usage-read-model.ts` 第 588 行）。改成在开发环境和打包后都能找到，照包里现有资源文件的解析方式做。
2. **会话类型多一种。** P0 在 `HarnessStatsSessionKind` 里加了 Harness 工程师的会话。在 `harness-stats-archive.ts` 第 28 行的映射和 `harness_session_meta` 里，把带 Harness 工程师标记的会话归到这一类。标记在会话头 `harnessEngineer` 上；会话摘要（`RuntimeGlobalSessionSummary`）、快照（`RuntimeSessionSnapshot`）和列表项（`RuntimeSessionListItem`）上的同名可选字段 `harnessEngineer` 由 P3 同批填上值，你只读它，读会话头也行。
3. **桌面端改为调用服务。** 在 `apps/desktop/src/main/runtime-v2/fixed-renderer-ipc.ts` 里：
   - `usage.*` 和 `harnessStats.*` 的处理函数（第 663–672、836–844 行附近）改为通过 runtimeRegistry 拿到统计读取服务再调用。拿服务的方式照 `plugins.getBundles` 拿 `pluginEdits()` 的写法（`apps/desktop/src/main/index.ts` 第 271–276 行，`runtime-v2/runtime-registry.ts` 第 160–168 行）。
   - 失效通知（第 321 行，收到 runtime-live 和 journal-update 时）照旧转给服务。
   - IPC 的 channel 和返回结构不变，渲染层一行不改。
4. **Agent 查询工具。** 在新包里加一个只读工具，参数和统计页的查询一样（时间范围、会话类型、分组），返回同一份数字。工具名、说明照 `packages/harness-evolution/plugin-manager/src/tools.ts` 里 `harness_inspect` 的写法。
5. **独立 Host 也能用。** 插件不能依赖 Electron。`packages/host/agent-host` 启动后也要能提供这个服务；能不能跑起来，用它的进程测试证明。

## 能改

- `packages/stats/stats-read-model/` 整个目录。
- `apps/desktop/src/main/runtime-v2/` 下第 1 步列出的那些文件（删除），以及 `fixed-renderer-ipc.ts`、`runtime-registry.ts`。
- `apps/desktop/src/main/index.ts` 里和统计服务创建、销毁有关的几行。
- 搬过去的测试所在的目录。
- `packages/core/runtime/src/plugin-catalog.ts` 里统计插件那一项。本批只有你能改这个文件。

不能改：P0 的契约文件（要改就报告）、`packages/util/shared/src/session-list-page.ts`（P3 的）、`packages/harness-evolution/`（P2、P4 的）。

## 不做

- 改统计页的界面。
- 改统计的口径、表结构、SQL。
- 远程 Host 的统计。

## 验证

```sh
pnpm --filter @actspace/stats-read-model test
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm test:agent-host:process
pnpm check:hot-path-reads && pnpm check:service-access
```

预期全部通过。另外要证明数字没变：用同一个测试数据目录（准备一份带几个会话日志和 `harness/stats/*.jsonl` 的假数据），在搬家前后各跑一次统计页用的全部查询，结果逐字段相同。把这个对比写成新包里的一个测试。
