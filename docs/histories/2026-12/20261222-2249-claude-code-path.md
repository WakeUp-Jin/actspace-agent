## [2026-12-22 22:49] | Task: 修复桌面端找不到 Claude Code 的问题

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex，macOS

### 📥 User Query

> 本机已安装 Claude Code，ActSpace 却显示不可用。确认是否和路径有关，修复后提交 PR。

### 🛠 Changes Overview

- 外部引擎驱动保留登录 shell 和进程 PATH 的优先级。macOS 和 Linux 上查不到可用的 Claude Code 时，依次尝试 `~/.local/bin/claude` 和 NVM。Windows 和显式传入环境的检测沿用原有范围。
- Claude Code 和 Codex 共用 NVM 查找和子进程环境逻辑。保留 NVM 的 bin 入口，让版本检测、登录检查、列模型及启动使用同目录的 Node。保留原有 `codexCommandEnv` 导出。
- 更新驱动说明、外部引擎设计文档和更新日志。

### 🧠 Design Intent (Why)

桌面启动时，进程和登录 shell 的 PATH 都可能漏掉用户安装目录。NVM 的入口还可能是依赖同目录 Node 的脚本。仅对匹配的子进程补充 PATH，避免改变其他命令的查找顺序。

### 验证

- 新增的三个回归用例在修复前失败，修复后通过。覆盖原生安装与 PATH 的优先级、显式环境隔离、坏安装回退、NVM 登录检查、模型列表和启动。
- 在 macOS 上沿用桌面进程的 PATH，修复后的驱动命中本机原生安装，Host 探测返回可用且已登录。以临时主目录隔离原生安装后，也能定位本机 NVM 安装，并在原登录环境下通过状态检查。两次均未改变宿主 PATH。
- 在空的临时工作目录调用 `listModels`，用桌面进程的 PATH 启动本机 Claude Code，初始化握手返回 4 个可选模型。对两种安装分别执行 `startEngine`，均完成初始化并正常关闭，全程未发送对话内容。

### Unverified & Leftovers（未验证与遗留）

- 未重启已安装的 Electron 应用。未向真实模型发送请求。未在 Linux 和 Windows 上本地实测。
- 无待修复项。

### 📁 Files Modified

- `packages/external-engine/engine-driver/src/detect.ts`
- `packages/external-engine/engine-driver/src/engine-nvm.ts`
- `packages/external-engine/engine-driver/src/claude.ts`、`codex.ts`、`index.ts`
- `packages/external-engine/engine-driver/src/test/codex-nvm.test.ts`
- `packages/core/runtime/src/harness/engine-probe.ts`、`engine-probe.test.ts`
