## [2026-12-04 23:37] | Task: 合并成功后再发布 Agent 长成

### 🤖 Execution Context

- **Agent ID**: `fix-b4`
- **Base Model**: GPT-6 / Codex
- **Runtime**: 本地 Codex CLI

### 📥 User Query

> B4：普通会话自进化合并失败后仍显示长成与「留下」，操作时报英文内部编号。要求只有合并成功、Agent 存在才显示成功，不产生幽灵会话归属，并先写模拟 sync 失败的测试。

### 🛠 Changes Overview

**Scope:** `plugin-manager`、`roster`、Desktop 长成事件消费。

- 合并并保存批准状态之后才创建 Agent、推送名册新增事件；失败沿用现有自进化失败结果，不写会话归属。
- 长成 hook 收到删除事件时清除记录，移除卡片和「留下」横幅。
- 名册缺失 Agent 的操作错误统一为中文，不暴露内部编号。
- 补主动和被动进化的可控 sync 失败、重试成功与事件顺序测试，以及 renderer 删除撤回测试；更新名册缺失提示断言。
- 同步 Agent 名册设计和界面规范，明确批准与实际成功的边界。
- 验证：plugin-manager 全包 111 项、roster 全包 15 项、Desktop 定向 47 项通过；三包类型检查、改动文件 Biome、文档检查、热路径与规模覆盖检查通过。回归测试已先跑红再跑绿。

### 🧠 Design Intent (Why)

名册 `added` 是界面的长成信号。先创建再合并会让失败路径发布虚假成功，即使删除身份也无法撤销用户已经看到的状态。将事件放在实际落地后，同时保留删除事件的清理行为。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：真实 Electron 复验交主会话执行；本执行者不启动、重启或停止验收环境。自动化覆盖模拟 sync 失败和正常成功，不代替 Computer Use。
- **遗留**：B3 的合并脏目录问题由 fix-b3 负责，本次不修改其逻辑。

### 📁 Files Modified

- `packages/harness-evolution/plugin-manager/src/edits.ts`
- `packages/harness-evolution/plugin-manager/src/test/growth-commit.test.ts`
- `packages/space/roster/src/service.ts`（仅缺失 Agent 的提示）
- `packages/space/roster/src/test/service.test.ts`（仅对应提示测试与断言）
- `apps/desktop/src/renderer/components/space/roster/use-grown-agent.ts`
- `apps/desktop/src/renderer/test/space-agent-session.test.tsx`
- `docs/design-docs/多智能体协作/agent-space-V1-02-Agent与名册.md`
- `docs/design-docs/多智能体协作/front-space-V1-界面规范.md`
