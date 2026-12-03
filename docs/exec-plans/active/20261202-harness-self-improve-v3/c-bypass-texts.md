# C 绕过引擎的文本（分工计划，Codex high，批 1）

设计：[V3-02](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 第 2.2、2.3、8.1 节。调查：**research/q4 全文**，它就是这个包的清单，每处的位置、变量、所属插件、建议 id 都在里面。依赖：A。

## 做什么

对清单里的每一处做同样的三件事：

1. 把默认文本写成一个条目：id、模板、变量名、不常驻。放在所属插件里一个新文件 `texts.ts`，导出这个插件的全部条目。
2. 插件 `apply` 时向 `context.texts` 登记这些条目（A 已经加好 inject）。
3. 原来写死常量的地方改成向登记表取文本，传入变量。库函数和库类通过 A 加好的选项拿到取文本的函数；没传时用 `texts.ts` 里的默认文本（只给单元测试和离线工具用，见共同规则第 9 条）。

清单（编号同 research/q4）：

| 组 | 编号 | 要点 |
|---|---|---|
| 辅助提示词 | 1a–1c、2、3、4、5 | 压缩的外壳标签（1d）留在代码里。4、5 要改 Host 端口工厂的签名，把取文本的函数传进去（`host/agent-host/src/node-ports/tool-host-services.ts`） |
| 工具结果截断 | 6a–6c | 热路径：每次工具调用都走，取文本只能是同步查表，照 `docs/coding-standards/perf-memory-conventions.md`。6d（15 个字符的后缀）不登记 |
| 记录转成对话 | 7a–7c、7e、7f，加 `util/shared` 的 `FILE_REFERENCE_MODEL_NOTE` | 7d 的结构标签不登记。`convertMessages` 从 A 加的参数拿取文本的函数。`FILE_REFERENCE_MODEL_NOTE` 前端也在用，常量保留给前端，模型侧改成登记表 |
| 工具批次 | 8a、8b、8c（S4） | 通过 `AgentLoopOptions` 的函数取 |
| 子智能体 | 9 | 先把 `messages.ts` 拆开：工具说明和参数说明（`AGENT_TOOL_DESCRIPTION` 等）不动，它们由工具登记自动成为 `tool/` 条目；其余改成一个工厂函数产出，三个调用方（`actspace.subagent`、`tool-subagent`、`agent-factory`）都从工厂取。`agent-factory` 里的调用只改取法，接线已由 A 做好 |
| 后台任务通知 | 10 | 通过 `BackgroundTaskRegistry` 的选项取。结构标签不登记，登记的是各个字段里的固定句子和整段模板 |
| 补充 | S1、S2、S3 | 各自来源的工厂函数加参数 |
| Harness 工程师首条任务 | 12 | `harness-engineer/src/service.ts` |
| 工具结果里的固定提示 | research/q4 第 5 节「遗漏清单」的前四行（tool-shell、tool-background-tasks、tool-fs-read、tool-document） | id 用 `message/tool-result/<名字>`；`NO_POLLING` 如果是工具说明的一部分就不登记 |

**不在这个包里：** 11a、11b、11c（插件修改的结果和通知，归 D）；所有报错文字（设计定了不登记）；工具说明和参数说明（B 的自动登记）。

## 新写的句子

清单里的都是现有文本，原文照搬，一个字不改。只有遇到必须新写的句子时，写一个能用的草稿，在报告里列出来（条目 id 和草稿），批 2 由 F 统一改。

## 先做一处，交主会话看

先做第 3 项（自动审批的策略），这是最简单的一处。做完停下，用 `hc send` 交给主会话审 diff，确认写法以后再做其余的。

## 能改

- research/q4 表里列出的文件，以及它们所在包里新加的 `texts.ts` 和测试
- `packages/host/agent-host/src/node-ports/tool-host-services.ts`
- `packages/context/context-engine/src/conversion.ts`
- `packages/core/agent-loop/src/loop.ts`
- `packages/core/tool-runtime/src/output-limits.ts`、`prepared-execution.ts`
- `packages/subagent/*/src/`
- `packages/background-tasks/*/src/`
- `packages/util/shared/src/composer-content.ts`
- `packages/harness-evolution/harness-engineer/src/service.ts`

不能改：任何 `manifest.ts`、`agent-factory-plugin.ts` 的接线部分、`agent-runtime-plugin.ts`（A 已做）；`plugin-manager`（D）。需要改时停下报告。

## 验证

```sh
pnpm --filter <每个改过的包> test
pnpm check:hot-path-reads
pnpm typecheck
```

预期全部通过。另外：
- 每个改过的包加一个测试：给登记表放一个覆盖，发出去的文本变成覆盖的内容；不放时和改动前逐字相同。
- 现有的快照和文案测试不改预期（行为不变的证据）。必须改预期的，在报告里逐条说明原因。
- 报告里附一张表：每个条目的 id、所在文件、变量。主会话用它核对 V3-02 第 2.2 节的清单。
