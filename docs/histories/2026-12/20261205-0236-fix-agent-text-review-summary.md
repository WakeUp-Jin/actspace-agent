## [2026-12-05 02:36] | Task: Agent 文本审批摘要只列本次改动

### 🤖 Execution Context

- **Agent ID**: `fix-review-summary`（复用 `fix-inspect` 执行会话）
- **Base Model**: GPT-6 / Codex
- **Runtime**: Codex CLI

### 📥 User Query

> 某个 Agent 只追加一份工具说明，审批摘要却误列其他文本的删除。查清原因，检查同类基线问题，先红后绿；底座行为不变，不重启开发版、不提交。

### 🛠 Changes Overview

- Agent 文本摘要与文件清单统一使用同步后分支相对 main 的路径，不再包含其他 Agent 在共享池新增的文件。
- 从目标 Agent 已批准的启用列表和私有文本重建审批前视图；新 Agent 使用空的私有配置。登记表仍负责默认文本和预览合并，不复制文本合并逻辑，不加载 Harness。
- 提交检查、常驻长度差、上下文包识别都使用目标基线；候选上限来自目标配置，未配置则为默认值，不能继承 Host 的上限。
- 未启用包提醒只列本次涉及的包，仍保留新包漏启用的提醒。
- 使用真实文本登记表和真实临时 Git 仓库，新增现有 Agent、长成提议、底座、删除四条集成回归；覆盖其他 Agent/底座已有 replace 和 Skill、批准后共享池新增、长度差和 Host 上限隔离。
- 同步 V3-03 审批设计和 harness-repo 的检查契约说明。

### 🧠 Design Intent (Why)

一个仓库共享 main，但每个 Agent 有自己的批准提交。旧摘要路径基准与文件清单不同，且文本“之前”读 Host/main，分别导致无关删除和错误用量。新的审批基线按批准状态重建，展示范围按本次 diff 界定，两者各自保持含义一致。

### Unverified & Leftovers（未验证与遗留）

- 未执行 Electron、原生 Computer Use 或真实模型请求；主会话按定向步骤复验。未启动、重启或终止验收进程，未提交。
- 无本次修复遗留；共享 checkout 中已有的 C2、inspect、D7 修改保持原样。

### 📁 Files Modified

- `packages/harness-evolution/plugin-manager/src/edits.ts`、`src/test/review-context.test.ts`、`package.json`、`pnpm-lock.yaml`
- `packages/harness-evolution/harness-repo/src/context-review.ts`、`src/review.ts`、`src/test/review.test.ts`、`README.md`
- `docs/design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md`
