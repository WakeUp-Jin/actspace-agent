# B Host 侧解耦（分工计划，Opus，批 2）

设计：[V1-02](../../../design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md) 第 5 节、第 8.2 节（Q2：共用的插件也复制一份，只对这个 Agent 生效；Host 侧只有一份的条目第一版就要解耦）。调查：research/r4（全篇，第 F 节是做法）、r3（全篇）。

## 做什么

让每个 Agent 的 harness 能带上自己的那一份，原来只在 Host 装一次的东西不再挡路。按 r4 第 F 节的三种做法，不按条目各想各的。

1. **文本登记表按 harness 分开**（最先做，D2 要用）：`context-texts` 从「全局一张表、最后一个批次生效」改成每套 harness 一张（Host 里按 harness id 存）。默认文本仍然全局登记一次；各 harness 只放自己的上下文文件批次。取文本时按会话所属的 harness 取；Host 代码（会话标题、后台任务、`harness_inspect` 等，r3 第 6 条列的调用方）没有会话归属时取 `main` 那一张。`context-files` 的配置带上 harness id。
2. **共享登记表加 harness 维度**：`session-projection` 的投影注册、`agent.registry`（只加记录「是哪套 harness 注册的」，实例登记保持一份，名册不往这里塞）。
3. **行为类 Host 行搬进 harness**（r4 第 F 节第 1 类）：`session-checkpoint-policy`、`todo-projection`、`english-learning`、`side-chat`、`harness-engineer-prompt`。能力部分（语音端口等）留在 Host，行为部分改成 `loaders: harness`（或像 `llm-service` 那样两边都有）。每搬一个，跑它自己的测试和装载测试。
4. **资源类加按 Agent 的适配层**（第 3 类）：审批请求带上 `ownerAgentId`（桌面 `approval-registry.ts`、`approval-broker.ts`、`prepared-execution.ts` 的请求结构），界面以后能显示是哪个 Agent；按 Agent 记「本会话已批准」。模型路由、浏览器、提示词端口、文件和进程授权：资源保持一份，适配层按 harness 给。主 Agent 的工具表单（`agentForm`）按每套 harness 启用的包算（`boot.ts`、`main-agent-form.ts`）。
5. **引擎类按 Agent 路由**（第 4 类）：`session-journal` 的编解码保持全局、只追加；`session-persistence`、`session-runtime`、`stats-read-model` 保持一份。只在需要时加「按 `ownerAgentId` 过滤」的读取（统计查询的过滤交给 D1 用）。这一类基本不改代码，在 V1-02 写清楚为什么不复制。
6. **`hostPatch` 收窄**：Host 行里能搬的都搬进 harness 后，`profiles/composition.ts`、`host-selection.ts` 的 `hostPatch` 只留给「追加事件编解码」这一种，其余写法报错并写明「改成在 harness 里装副本」。插件目录的条目加一个字段，说明它是「每个 harness 一份」还是「全局一份」，`plugins-ipc.ts` 第 65 行不再把 Host 行一律显示成全局。
7. **同步设计文档**：V1-02 第 5、8.2、9 节补上本包的做法和理由（r4 第 F 节）。

写法照现有代码：「全局资源 + 每 harness 一份」照 `llm-service`（目录里唯一两边都装的行）；登记表按 id 分照 `HarnessGenerations` 的 `#current` Map。

## 能改的文件

- `packages/context/context-texts/**`、`packages/context/context-files/**`，以及 r3 第 6 条列的取文本调用方（`agent-factory-plugin.ts`、`context-engine`、`tool-runtime/src/runtime.ts`、subagent 的文本取法）。
- `packages/session/session-projection/**`、`packages/core/agent/**`。
- 第 3 条五个包的 manifest 和 `plugin.ts`。
- 审批：`apps/desktop/src/main/approval-registry.ts`、`apps/desktop/src/main/runtime-v2/approval-broker.ts`、`packages/core/tool-runtime/src/prepared-execution.ts`、`packages/host/agent-host/src/approval.ts`。
- `packages/core/runtime/src/startup/boot.ts`、`main-agent-form.ts`、`profiles/composition.ts`、`profiles/host-selection.ts`、`packages/core/runtime/src/plugin-catalog.ts`、`packages/core/runtime/src/harness/default-harness.ts`、`packages/core/runtime/src/manifests.ts`。
- `apps/desktop/src/main/plugins/plugins-ipc.ts`。
- `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md`。
- 上面这些文件的测试。

不能改：`packages/space/**`、`packages/im/**`（D1、G、H）；`session-transcript`（D1）；`harness-repo`、`plugin-manager`、`harness-control`、`agent-runtime-plugin.ts`、`plugin-edits-host.ts`（D2，批 3）。

## 不做

- 自写插件仓库按 Agent 分目录、批准状态（D2）。
- Agent 读自己记录的权限（D1）。

## 验证

```sh
pnpm --filter @actspace/context-texts test
pnpm --filter @actspace/context-files test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/desktop test
pnpm check:packages
pnpm check:plugin-catalog
pnpm check:hot-path-reads
```

要新加的测试：
- 只有底座时，发给模型的请求和改动前逐字节相同（照 V3 的同类测试）。
- 两套 harness 各放不同的上下文文件，同一个文本 id 各取到自己的；Host 代码取到 `main` 的。
- 搬进 harness 的五个包：装两套 harness 时各有一个实例，互不影响。
- 审批请求带 `ownerAgentId`；底座会话的请求和现在一样（字段为空）。
- 用 `hostPatch` 替换一个已搬走的行时报错，错误写明改法。
