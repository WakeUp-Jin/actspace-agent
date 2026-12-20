---
description: "Agent 身份与注册表、Agent 循环、任务调度、工具运行时，以及把所有插件装配起来的 runtime。"
kind: "package-group"
---

# core

core 是 Agent 的主干。`agent`、`scope`、`agent-loop` 定义 Agent 是什么、怎么跑一轮；`tool-runtime` 注册并执行工具；`agent-service` 负责 Session 任务的接纳与调度；`runtime` 是总装配点，持有插件清单，把会话、Agent 和 Harness 接起来。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `agent` | 接口 | 全局 | 开 | Agent 与子 Agent 的身份、描述、收件箱、事件分发和注册表；提供 `agent.registry` |
| `agent-loop` | 实现 | 不在默认组合 | — | 默认的 Agent 循环（`AgentLoop`）；`runtime` 的 `agent-factory` 直接引用它，只在 CLI 装配（`apps/cli/cordis.yml`）里作为插件加载 |
| `agent-service` | 库 | 不在默认组合 | — | Session 任务的接纳、队列和 Run 调度；Codec 由基础 Bundle 准入，行为由应用直接调用 |
| `runtime` | 装配 | 全局+会话 | 开 | 插件清单 `PLUGIN_CATALOG`、Host 启动与退出、会话接线、默认 Harness、Host 读模型；一个包里有四个插件（见下） |
| `scope` | 库 | 不在默认组合 | — | Agent 作用域（`AgentScope`）和分层注册表，由 Agent 注册表等包直接引用 |
| `tool-runtime` | 接口 | 会话 | 开 | 工具注册、参数校验、调度执行、权限评估和结果记录；提供 `tools.runtime` |

`runtime` 里的四个插件：`actspace-runtime`（运行时底座）、`session-runtime`（会话运行时）、`agent-runtime`（Agent 运行时）三个是全局插件，`agent-factory`（Agent 循环）是会话插件。它们的 manifest 在 `runtime/src/manifests.ts`。

服务启动在全局插件装配完成后先等待 Space 启动，再执行 `agentRuntime.recoverSessions()`，两步都完成才接单。一次性命令不会触发服务的全会话恢复。

读会话页和工具详情时，`RuntimeSessionController` 保留取得快照时的会话句柄或冷读结果，确保事件与快照来自同一段历史。`SessionReadModel` 从日志头取得 `historyGeneration`，同一会话的所有分页和观察初始快照都携带这个值。

来自其他服务的成员会话通过文件头 `space.binding` 找到执行端连接策略。提交和恢复时检查成员绑定，开跑前重新核对调用及权限上限。`session.runtime.memberCall(sessionId, runId)` 只返回正在运行的任务的 `callId`、`binding`、`sender`、`permissionMode` 和可选 `context`。续跑从被中断的任务继承原调用，后面排队的消息不会改变回程。已结束、会话未打开或轮次不匹配时返回 `undefined`。

## 包之间怎么连

连接关系来自各插件 manifest（`pnpm gen:contract-matrix` 生成的[矩阵](../../docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md)可对照）。

- **全局，启动时加载：** `actspace-runtime`（inject `actspace.host`）；`session-runtime`（provides `session.runtime`，inject `session.journal`、`session.store`、`session.projection`）；`core-agent`（`agent` 包，provides `agent.registry`）；`agent-runtime`（provides `agent.runtime`、`agent.service`、`harness.control`；inject `agent.registry`、`session.runtime`、`session.checkpoint` 和一批 `actspace.host.*` 端口；Harness 树可见的共享服务列表是 `harness/default-harness.ts` 的 `DEFAULT_HARNESS_SHARED_SERVICES`，其中 `OPTIONAL_HOST_SHARED_SERVICES`——浏览器端口、文件 / 进程能力授予，以及 DeepSeek 深度搜索、文档解析两个工具端口——Host 可以不给）。
- **会话，每个 Harness 一份：** `tools-runtime`（provides `tools.runtime`，inject `tools.approval`）；所有 `tool-*` 工具插件都 inject `tools.runtime`；`agent-factory`（provides `agent.run-factory`）inject `agent.registry`、`session.runtime`、`session.checkpoint`、`llm.service`、`tools.runtime`、`prompt.runtime`、`context.engine`、`context.assembly`。
- `agent-factory` 用 `agent-loop` 的 `AgentLoop` 建循环，Context 来源和工具结果观察者由 `context.assembly` 按 Agent 角色搭好交给它，它不认识任何来源种类；`agent-runtime` 为每个会话挂载 Harness、租用组合并运行。
- 主 Agent 形态 `actspace.main` 的成员由 `runtime/src/main-agent-form.ts` 从 `PLUGIN_CATALOG` 推导（Harness 加载且 manifest 声明了 `contributions.tools` 的条目），`agent` 包只提供 `defineMainAgentForm` / `activateAgentFormTools` 契约；Host 在 `startup/boot.ts` 经 `actspace.host.agent.agentForm` 交给 `agent-factory`。工具在哪些模式可见由各自 `ToolDefinition.modes` 声明，`agent` 包的 `allowedAgentModeTools` 只按定义过滤，不列工具名。
- `agent-service` 不导入默认循环和 runtime，只依赖结构化的 `RunFactory` 和 `RunLease`。

## 入口与测试

- 服务的设置、连接和工作区在全局组合登记。模型插件共用执行路由，只有全局实例能取得模型设置写入口。默认 Harness 只把 `DEFAULT_HARNESS_HOST_MODULES` 列出的完整模块名留给 Host 解析，其余依赖打进产物。插件副本的共享模块按 ESM 的 `import` 条件解析，先从 Runtime 查找，插件独有的依赖从该插件的清单位置查找。
- `runtime/src/plugin-catalog.ts`：唯一插件清单；`runtime/src/manifests.ts`：runtime 自带四个插件的 manifest；`runtime/cordis.yml`：由清单生成，勿手改。
- `runtime/src/startup/`、`session/`、`harness/`、`profiles/`、`projection/`：分别是启动退出、会话接线、执行组合与默认 Harness、默认声明、Host 读模型。`runtime/scripts/build-default-harness.mjs` 把清单里的会话插件打成固定 ESM：内核条目一份代码分割闭包（发布为 `actspace.default-harness`），每个贡献工具的插件（`isHarnessToolPlugin`）单独一份 `plugins/<entry>/plugin.js`，按自己的 pluginId 发布，可被 Harness 补丁单独替换。脚本还把每个模块的导入表写进 `files.json`，Host 启动时发布这些产物不用再解析模块，也不加载 TypeScript。
- 测试在各包 `src/test/` 或 `src/**/*.test.ts`：`pnpm --filter @actspace/runtime test`，其他包同理。`agent-service` 另见[包 README](agent-service/README.md)。

## 怎么扩展

- 新增一个插件：见[总地图](../README.md)“新增一个插件”，登记到 `runtime/src/plugin-catalog.ts`。
- 工具返回结果时，`tool-runtime` 在写日志和回传前遮盖 JSON 键和值、详情及附件标签、错误字段路径中的敏感格式。遮盖后重名的键加序号，保留原有普通键。敏感参数路径按原键匹配。改动公共执行代码后要重建 `@actspace/runtime`，让默认 Harness 使用新代码。
- 新增一个工具：在 `ToolDefinition` 里声明 `modes`（漏声明会被 `normalizeToolDefinition` 拒绝），所属插件 manifest 的 `contributions.tools` 列出工具名即可进入主 Agent 形态；不用改 `agent` 包。可能返回大量文本的工具自己设上限（用 `tool-runtime` 导出的 `TOOL_OUTPUT_TEXT_CHARS`、`TOOL_OUTPUT_LINE_CHARS`），并写明怎么取剩下的部分；`tool-runtime/src/output-limits.ts` 的字节上限和 `agent-loop/src/tool-output-budget.ts` 按窗口给的额度只是兜底，见[工具输出与引用](../../docs/design-docs/tool-system/agent-tool-output-references.md)。
- 改 Agent 循环：主体在 `agent-loop/src/loop.ts`，会话里的调用边界在 `runtime/src/harness/agent-factory-plugin.ts`。
- 取用或注册一个服务：按服务所属的包导出的定义来，不按字符串 id 取出再断言类型。写法和三种定义见 [cordis-adapter 的「按定义取用服务」](../composition/cordis-adapter/README.md#按定义取用服务)；下层包取上层包的服务用视图，视图要在 `runtime/src/startup/service-views.ts` 补一行对照。应用从 Host 的 profile 上取服务时，id 和类型的对应在 `runtime` 导出的 `ProfileServices` 里。`pnpm check:service-access` 检查。
- 监听一个干预点（`agent/request`、`tools/pre-execute` 这些）：用 `onHook(ctx, 名字, 监听器)`，类型按名字从契约来。契约在分发它的包里：`agent-loop/src/hooks.ts` 五个，`tool-runtime/src/hooks.ts` 三个；改 payload 或结果的形状改这两个文件，并同步 [Cordis 事件 ABI](../../docs/design-docs/agent-plugin-runtime/agent-spec-cordis-event-abi-and-eventhub-retirement.md#干预点的类型契约) 里的表。写法见 [cordis-adapter 的「干预点的注册与分发」](../composition/cordis-adapter/README.md#干预点的注册与分发)。
- 写 core 名下的 Session 事件：用 `coreEvent(type, data)`，见 [util 的 README](../util/README.md)。
