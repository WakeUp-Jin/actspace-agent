## [2026-12-30 22:01] | 协调 Agent 配置局部成员与子智能体选模

### 🤖 Execution Context

Codex 主会话，GPT-6，使用本地工作区与隔离的无界面 Host。

### 📥 User Query

> 复用主会话已有的模型列表。让协调 Agent 创建和修改成员时可以选模型、推理档位和工作目录，也能改名字、描述和工作指引。修复子智能体丢失指定模型的问题。

### 🛠 Changes Overview

- 协调 Agent 保留 `list_subagent_models`，继续阻止直接委派子智能体。修复 `agent` 和 `agent_fork` 漏传模型键。
- 扩展 `add_member`，增加 `update_member`。名册写入时复核局部归属，限制目录范围并保留工作树隔离。模型或档位更新清除旧会话模型覆盖，协调者名单显示局部成员名册配置。
- 工作指引通过 Harness 仓库写锁按文件提交。局部成员按需读取已提交的指引，缓存随提交失效，避免加载旧版本时重复拼入提示词。
- 同步多智能体协作、子智能体规范和插件参考。

### 🧠 Design Intent (Why)

只新增一个工具，复用现有模型来源。已保存的会话模型优先于名册，基础 Harness 也可能没有加载局部成员指引，因此验证落到下一次实际发给模型适配器的请求。

### 验证

先复现两处子智能体参数丢失、权限过滤和成员工具缺失。相关包及运行时定向测试合计 688 项通过，覆盖角色隔离、档位校验、目录越界、忙碌与工作树冲突、指引保护、失败恢复和下一次模型请求。并跑超时的 Harness 仓库及 Space 包分别按原配置独立重跑通过。

PR 检查发现服务器联合加载测试仍要求 10 个工具。在干净副本复现后，改为精确比对包含 `update_member` 的 11 个工具名，保留远端成员可见范围的断言。`@actspace/tool-space-remote` 的 19 项测试全部通过。

### Unverified & Leftovers（未验证与遗留）

使用隔离数据和脚本模型适配器，未连接真实模型服务、未做 Electron 界面验收，未运行全仓测试。当前在 macOS 上，Harness 仓库两项 Windows 专用测试未运行。

当前工作区的 `pnpm check:docs` 因原先删除的 `scripts/test/platform.test.mjs` 仍被两处文档引用而失败。仅在临时副本中从 HEAD 补回该文件后，文档检查通过。

### 📁 Files Modified

- `packages/core/runtime/src/harness/agent-factory-plugin.ts`、`packages/core/runtime/src/space-acceptance.test.ts`
- `packages/subagent/subagent/src/tools.ts`、`packages/subagent/subagent/src/manager.ts`
- `packages/server-agent/tool-space-remote/src/test/seed-coexistence.test.ts`
- `packages/space/tool-space/src/tools.ts`、`packages/space/space/src/member-edit.ts`、`packages/space/roster/src/service.ts`
- `packages/harness-evolution/harness-repo/src/agent-config.ts`、`packages/context/context-engine/src/apply-texts.ts`
