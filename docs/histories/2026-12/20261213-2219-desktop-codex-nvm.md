## [2026-12-13 22:19] | 修复桌面启动后名册找不到 NVM 安装的 Codex

### 🤖 Execution Context

- **Agent ID** Codex
- **Base Model** GPT-6
- **Runtime** 本地 macOS 工作区

### 📥 User Query

> 本机已有可用的 Codex，正式版 Agent 名册却显示不可用。单独建分支修复并提交 PR，合并后再更新正式版。

### 🛠 Changes Overview

- 外部引擎驱动保留原有 PATH 优先级。非 Windows 平台默认查找失败后，检查 NVM 的已安装版本，优先尝试与数字默认别名匹配的版本。显式传入环境时仍只查指定 PATH。
- 保留 NVM 的命令入口，版本探测、Runtime 登录检查和 app-server 子进程共用同目录的 Node。检测缓存区分 NVM 根目录。
- 补充驱动、Runtime 回归测试，更新包说明、外部引擎设计文档和发布记录。

### 🧠 Design Intent (Why)

桌面启动时，登录 shell 和进程的 PATH 都可能只包含损坏的 Codex 入口。可用的安装在交互式 shell 加载 NVM 后才可见。直接检查已安装目录可以避免执行交互式启动脚本，也无需修改用户配置或全局 PATH。

### Unverified & Leftovers（未验证与遗留）

- 用正式版 Host 的 PATH 对照旧版和修复后的检测器，复现了旧版失败，修复后真实 CLI 的版本和本地登录检查均成功。模型列表和启动握手使用测试 CLI 验证。
- 未替换正式应用，未在打包后的 Electron 界面复验或向真实模型发起对话。合并更新后可直接从桌面启动并复查 Agent 名册。

### 📁 Files Modified

- `packages/external-engine/engine-driver/src/{codex-nvm,detect,codex,index}.ts`
- `packages/external-engine/engine-driver/src/test/codex-nvm.test.ts`
- `packages/core/runtime/src/harness/engine-probe.ts` 和 `engine-probe.test.ts`
- `packages/external-engine/engine-driver/README.md`
- `docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md`
- `docs/releases/feature-release-notes.md`
