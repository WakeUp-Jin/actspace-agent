## [2026-12-26 12:29] | Task: 移除内置浏览器控制

### 🤖 Execution Context

- Agent ID 为 Codex
- Base Model 为 GPT-6
- Runtime 为本地 Codex CLI

### 📥 User Query

> 从主分支创建独立 worktree。先请子智能体检查依赖，确认后移除 Browser Use，保留 Computer Use。

### 🛠 Changes Overview

- 三个子智能体分别核对 Runtime 与共享契约、桌面交互、打包和发布。随后移除浏览器插件、Chrome 扩展、Native Host、诊断 CLI 及其构建和发布步骤。
- 清理 Host 和 CLI 的能力声明、IPC、插件配置入口、连接面板、工具开关及浏览器专用审批。同步锁文件、生成清单、现行文档和官网。
- 旧开关无法重新注册工具。兼容旧版配置中的 `disable: browser-tools`，忽略旧版自动安装的诊断 Skill。保留历史工具记录和截图展示，不操作用户安装的扩展和本地文件。

### 🧠 Design Intent (Why)

已有 Computer Use 可以按授权操作 Mac 窗口，联网搜索和网页读取也有各自的工具。移除重复的浏览器连接、权限和发布流程，同时放弃内置 DOM 定位和标签页管理接口。

### 验证

- 依赖构建、桌面和 Web 类型检查、lint、官网测试和构建通过。包边界、桌面依赖图、IPC、渲染桥、性能守卫、契约矩阵、文档、CI 和发布脚本检查通过。
- 桌面定向测试 475 项、Runtime 381 项通过。构建产物更新期间出现过缺文件和超时。待构建结束后降低并发复跑，Runtime 与 Harness 仓库测试均无失败。未调整用例超时或放宽基线。
- 共享协议、客户端、工作区、工具运行时、Skill、网页工具、Computer Use 、Agent Service 和 CLI 的相关测试无失败。真实 Host 接入模拟模型，验证旧配置开启时，插件清单和模型工具均不包含浏览器控制。
- 使用明暗主题的 Chromium 模拟场景检查扩展和设置。在隔离数据的 macOS Electron 上用 Playwright 验证 A1 搜索无旧插件，A2 操控电脑权限与重启提示正常且开关恢复关闭，A3 设置保留代码库、终端和应用授权，A4 返回新会话可输入和清空，无浏览器连接提示。

### Unverified & Leftovers（未验证与遗留）

- 原生 Computer Use 验收未覆盖 A1 至 A4。验收工具能列出应用，但无法连接原生窗口。上述 Electron 操作由 Playwright 完成。
- 未调用真实模型操作外部应用，未执行跨平台签名发布。未新增需要跟踪的产品缺陷。

### 📁 Files Modified

- `packages/browser/`、`browser-bridge/`（删除）
- `packages/core/runtime/src/plugin-catalog.ts`
- `packages/workspace/workspace/src/local-services.ts`
- `packages/harness-evolution/harness-repo/src/composition.ts`
- `packages/skill/skill/src/skill-file.ts`
- `apps/desktop/src/renderer/components/extensions/PluginsSection.tsx`
- `apps/desktop/src/renderer/components/settings/sections/ToolsSection.tsx`
- `scripts/release-package.sh`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`
