## [2026-12-22 23:17] | Task: 修复 Space 成员添加失败并明确协调 Agent 的派活分工

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex，macOS

### 📥 User Query

> 排查协调 Agent 反复新建成员、从名册拉入成员失败的问题。保留临时子智能体做检索，需要交付的任务派给 Space 成员。

### 🛠 Changes Overview

- `add_member` 按非空值区分拉入和新建。新建需要名字和工作指引，专长可选。空白占位字段可以省略，非空的工作指引保留排版。混填两组有效参数或类型错误仍会被拒绝。
- 更新协调 Agent 的系统提示和工具说明。临时子智能体只做派活前的只读检索，需要交付的工作通过 `assign_task` 派给 Space 成员。用户明确要求新建时直接新建，加成员失败时避免照原样重试或转派给临时子智能体。
- 同步 Space 设计文档、插件说明和更新日志。保留工具权限、成员服务和默认模型继承规则。

### 🧠 Design Intent (Why)

历史会话里两种调用都带了所有字段，未使用的字段值为空字符串。原校验只判断 `agentId` 和 `name` 是否出现，导致两种合法请求都被判成冲突。修复限定在工具参数解析处。协调 Agent 同时拥有两套委派工具，系统提示需要明确哪些工作应进入 Space 看板。

### 验证

- 修复前复现了空字段导致的失败，也复现了只附带专长或工作指引时误接受混填的问题。修复后，工具、Space 服务和 Runtime 定向测试共 223 项通过。
- 在本机逐一回放历史会话中 8 组失败参数。先用测试替身核对工具交给成员服务的参数，再用真实名册、成员服务和模拟会话在隔离目录复验。4 次新建和 4 次拉入均成功，重复拉入复用成员和会话。回放结束后清理了临时目录，未修改原 Space。
- 在隔离的 Runtime 中用脚本控制模型调用，实际执行只读检索、新建局部成员、拉入全局成员和看板派单。检查新成员继承模型、收到检索结果和审核要求，以及协调 Agent 收到成员回执。

### Unverified & Leftovers（未验证与遗留）

- 未使用真实模型或 Electron 界面验收。检索与派活的分工由系统提示引导，模型仍有自行选择工具的能力。
- 无待修复项。

### 📁 Files Modified

- `packages/space/tool-space/src/tools.ts`、`texts.ts`、`test/lifecycle.test.ts`
- `packages/core/runtime/src/space-e2e.test.ts`
- `packages/README.md`、`packages/space/README.md`、`packages/space/tool-space/README.md`
- `docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md`
- `docs/releases/feature-release-notes.md`
