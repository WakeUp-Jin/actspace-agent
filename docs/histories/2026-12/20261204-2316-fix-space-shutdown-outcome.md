## [2026-12-04 23:16] | Task: 修正应用退出时 Space 轮次被误记为用户停止

### 🤖 Execution Context

- **Agent ID**: `/root`（A11 修复执行会话）
- **Base Model**: GPT-6
- **Runtime**: Codex API，本地 workspace

### 📥 User Query

> A11：Space 的 Agent 正在运行或等待 Bash 审批时，应用正常退出，重启后被误记成「被用户停下」。先补失败测试，修复根因，检查相关消费方和恢复行为；不启动 Electron、不提交。

### 🛠 Changes Overview

**Scope:** `agent-service`；Runtime + Space 集成回归测试。

- RunManager 原本已区分 `host-stop` 和 `host-shutdown`，但两条 Run 收尾路径都强制写成 `cancelled`。现在仅将 `host-shutdown` 写成已有的 `interrupted`；保留其他取消分类和真实失败的行为。
- 补执行中、工厂创建中关机的账本与恢复测试，扩展执行收尾错误测试以覆盖关机；补真实 Headless Host 的 Space/Bash 审批中退出、重启、新来信测试，并以显式停止作对照。
- 同步 Task/Run 生命周期设计。Space 自身的状态映射、通知文案和恢复逻辑无需修改。

### 🧠 Design Intent (Why)

退出取消的原因由调度器持有，应在持久化 Run 终态时保留。让 Space 根据既有 interrupted 事实产生「被打断」通知，避免把系统中断解释为用户意图。

### Verification

- 修复前已观察到新增单测 2 项失败、集成测试关机项失败；显式停止对照通过。
- 修复后：AgentService 104 项、Runtime 273 项、Space 四包 124 项全部通过；六包类型检查通过。
- Client 155 项通过 / 1 项跳过；桌面队列、会话状态和时间线相关 70 项通过；统计相关 16 项通过。
- 修改文件 lint、高频读写检查、规模测试覆盖检查、`git diff --check` 通过。
- 全仓 lint 失败于未修改的 `WorkDirPicker.tsx` 两条既有 hook 命名诊断，未顺手修复。
- 消费方检查：队列只展示 pending，所有非 running 终态均释放 live 状态；统计不按这两类 Run 结局计数；两类终态均暂停队列，重启不重跑已领取轮次。旧 Bash 在重启及新信叫醒后均未执行。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：遵守任务约束，没有启动/重启 Electron 或发送 SIGTERM；自动化直接调用同一 Runtime shutdown 路径。真实桌面复验由验收会话执行。
- **边界**：不迁移旧版已错误写入的 stopped 历史。普通会话仍使用既有通用 aborted/Stopped 时间线，不在本修复中新增中断文案契约。
- **遗留**：无本任务实现遗留。

### 📁 Files Modified

- `packages/core/agent-service/src/run-manager.ts`
- `packages/core/agent-service/src/test/run-manager.test.ts`
- `packages/core/runtime/src/space-acceptance.test.ts`
- `docs/design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md`
