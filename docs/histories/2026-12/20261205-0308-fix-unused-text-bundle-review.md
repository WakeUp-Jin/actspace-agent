## [2026-12-05 03:08] | Task: 未启用文本包不再误列删除

### 🤖 Execution Context

- **Agent ID**: `fix-unused-bundle`（复用 fix-inspect 执行会话）
- **Base Model**: GPT-6 / Codex
- **Runtime**: Codex CLI

### 📥 User Query

> 新增但未启用的文本包审批摘要误列删除。核实根因，覆盖底座和长成提议，检查启用列表、Agent 私有文本与包并存的同类场景，先红后绿；不重启开发版、不提交。

### 🛠 Changes Overview

**Scope:** `harness-repo`，`plugin-manager` 审批回归测试。

- 文本摘要只在本次涉及的包前后至少有一份登记贡献时显示条目；未启用的新文件仍保留文件 diff 和未启用提醒。
- 按每个条目的所属包选择贡献方式，不再从其他路径涉及的包借用方式；真实私有文本删除仍显示删除。
- 启用列表增删和改变最终文本的追加顺序调整也进入审阅；保留仍启用的共享或私有贡献。
- 使用真实登记表补贡献归属与配置边界测试，使用真实 Git 审批流程覆盖普通会话长成提议、底座和已有 Agent。
- 同步 V3-03 审阅契约和包 README。

### 🧠 Design Intent (Why)

路径映射只能说明文件指向哪个条目，不能说明该文件曾经参与文本合并。删除必须有对应包的旧贡献；其他包仍在的贡献不能改变这次移除的含义。文本检查和合并继续复用登记表。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：Electron 界面、原生 Computer Use 和真实模型未运行，主会话按报告步骤定向复验。
- **遗留**：无本次修复遗留；未触碰并行的 prompt/F7 修改，未启动、重启或终止验收进程，未提交。

### 📁 Files Modified

- `packages/harness-evolution/harness-repo/src/context-review.ts`
- `packages/harness-evolution/harness-repo/src/test/context-review.test.ts`
- `packages/harness-evolution/plugin-manager/src/test/review-context.test.ts`
- `packages/harness-evolution/harness-repo/README.md`
- `docs/design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md`
