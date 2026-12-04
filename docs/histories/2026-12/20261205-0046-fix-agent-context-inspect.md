## [2026-12-05 00:46] | Task: 按 Agent 查询 Harness 上下文文本

### 🤖 Execution Context

- **Agent ID**: `fix-inspect`（原 `fix-b4`）
- **Base Model**: GPT-6 / Codex
- **Runtime**: Codex CLI

### 📥 User Query

> Agent 私有文本批准合并后，实际下一轮工具说明已有新文本，但 `harness_inspect(query: context)` 和概览仍返回底座默认值。按会话归属读取 Agent 的 Harness；未加载时明确说明，不能返回底座内容冒充。先写红测试，不提交，不干扰正在验收的 Electron。

### 🛠 Changes Overview

**Scope:** `context-texts`、`plugin-manager`、`runtime`。

- 文本表中心增加指定 Harness 的一次性只读视图，不持有登记或订阅。
- Runtime 为检查路径提供按 Agent 取值的视图解析器，先判断 Harness 已加载；编辑校验继续使用既有 Host 登记表。
- `context` 详情、前缀列表和概览共用该解析器。未加载的 Agent 返回中文说明，概览用 `contextUnavailable` 说明原因，省略文本计数。
- 新增单元和真实 headless Runtime 回归：全局 Agent 与普通会话长出的局部 Worker，私有文本真实合并后，检查文本与下一轮模型请求中的工具说明一致；覆盖来源、常驻用量、底座和 Agent 隔离、未加载时不触发加载。
- 同步 V3-03 查询契约和文本表端口说明。
- 后续 D3a 同根问题：标题通过会话能力租约读取所属 Harness 的提示词；加载失败沿用首条消息标题，不发底座提示请求。子 Agent 激活、后台任务/重启结果通知和 Space 收件消息外层文本按会话解析，异步路径只保留不可变文本快照。
- 后续 D2：工程师上下文输入源、运行卡常驻用量和覆盖提醒按目标 Agent 读取；未加载不显示底座用量。新增用户源改动后覆盖停用提醒的回归。
- 全仓核对文本读取：压缩、auto-review、侧边对话、AgentLoop 和工具截断/Host 工具端口已使用 Harness 内的登记表；共享 Space/订阅/board 记录、工程师首任务、修改校验和独立回放裁判按设计使用 `main`。
- 兼容性复核：通用 `inspectCapability` 保留缺失会话回退 `main` 的行为，上下文面板返回空投影；只有标题策略和会话文本解析显式要求会话存在。真实 Runtime 回归覆盖面板空值、条目读取既有版本错误，以及缺失会话不能借底座文本执行工作。

### 🧠 Design Intent (Why)

名册 V1-02 规定每套 Harness 只读自己的默认文本和上下文文件，Host 无会话时只读 `main`。旧检查路径始终读 Host 表，因此不能反映 Agent 实际请求。新路径从同一个文本表中心按归属取快照，与实际请求使用同一套合并规则，也避免为查询改变 Harness 生命周期。

### Unverified & Leftovers（未验证与遗留）

- 自动化使用真实 headless Runtime、Cordis、名册、Harness 和合并流程，模型由测试适配器替换；未执行真实 Electron 或真实模型交互。定向复验应在全局 Agent 和局部 Worker 会话比较 `harness_inspect` 与实际工具说明，并对照底座。
- 未启动、重启或终止验收进程，未提交。无待处理代码遗留。

### 📁 Files Modified

- `packages/context/context-texts/src/hub.ts`、`src/test/hub.test.ts`、`README.md`
- `packages/harness-evolution/plugin-manager/src/edits.ts`、`src/inspect-types.ts`、`src/test/inspect.test.ts`
- `packages/core/runtime/src/harness/agent-runtime-plugin.ts`、`plugin-edits-host.ts`、`inspect-context.test.ts`
- `docs/design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md`
- `packages/host/desktop-app/src/session-title.ts`、`src/test/session-title.test.ts`
- `packages/subagent/subagent/src/manager.ts`、`packages/background-tasks/background-tasks/src/registry.ts`
- `packages/core/runtime/src/harness/managed-runs.ts`、`managed-runs.test.ts`
- `packages/harness-evolution/harness-engineer/src/{plugin,service,sources}.ts` 及对应 service/sources 测试、`README.md`
- `packages/space/space/src/{messages,service,plugin}.ts`、`src/test/message-context.test.ts`
- `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md`
