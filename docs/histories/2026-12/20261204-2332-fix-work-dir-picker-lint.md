## [2026-12-04 23:32] | Task: 修复 WorkDirPicker 的 Hook 命名 lint 错误

### Execution Context

- Agent ID: `fix-lint`
- Base Model: GPT-6（Codex）
- Runtime: Codex CLI

### User Query

修复提交 4785e083 引入的 WorkDirPicker 两条 Hook 命名诊断，不改行为、不加忽略注释；验证全仓 lint、相关桌面端测试与类型检查，不提交，不操作验收中的 Electron。

### Changes Overview

- Scope: `apps/desktop`
- 将普通事件处理函数 `useExisting` 改名为 `selectExistingFolder`，同步菜单调用处；函数体、IPC、UI 均不变。
- 修改前先写临时 Biome 回归断言并复现失败，改名后通过。既有全仓 lint 持续提供 CI 防护，无需重复添加产品测试。

### Design Intent

`useExisting` 的 `use` 前缀使 Biome 将普通回调识别成 Hook，引发嵌套定义与嵌套调用诊断。按 lint 规范更正语义命名，保留 Space 界面规范的已有文件夹选择行为。

### Validation

- `pnpm lint`：3590 个文件，零错误。
- `pnpm --filter @actspace/desktop exec vitest run src/renderer/test/work-dir-picker.test.tsx`：4/4 通过。
- `pnpm --filter @actspace/desktop typecheck`：renderer / Electron main 均通过（noEmit）。
- `pnpm check:frontend-tokens`、`pnpm check:frontend-theme`、`pnpm check:renderer-bridge`：通过。

### Unverified & Leftovers

- Electron 交互未执行，留给正在运行的主会话验收；新建 Space 与设置「基本」中选择已有文件夹的定向复验步骤见本任务临时报告。
- 首次测试命令的额外 `--` 未正确筛选，已中止自己启动的测试，并以明确文件路径重跑通过；不声称全桌面测试通过。
- 无遗留代码问题；无构建、清理、开发进程操作和提交。

### Files Modified

- `apps/desktop/src/renderer/components/space/dialogs/WorkDirPicker.tsx`
