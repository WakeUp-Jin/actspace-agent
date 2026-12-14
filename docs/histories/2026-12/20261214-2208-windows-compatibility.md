## [2026-12-14 22:08] | Task: 验证 Windows 桌面端并准备三端候选发布

### 🤖 Execution Context

- **Agent ID**: `Codex /root`
- **Base Model**: `GPT-6`
- **Runtime**: `Codex Windows 10 x64 / Node 22 / pnpm 10.33.0`

### 📥 User Query

> 从 main 开一个 Windows 修复分支，集中完成首次 Windows 验证、缺陷修复、独立 PowerShell 和 Windows 沙箱插件、两层回归测试、三端 CI 和发布准备，确保 Mac 和 Linux 继续可用。

### 🛠 Changes Overview

**Scope**　桌面与 CLI Host、命令工具、运行时、会话存储、脚本和工作流。

- 修复 Windows 开发日志与子进程、包路径判定、目录同步、Host 管理目录和文件占用。浏览器助手在 Windows 使用可执行文件扩展名并处理退出后的短暂锁定。
- 新增独立的 PowerShell 工具及 Windows 沙箱后端，由执行端选择解释器，沿用共享任务、输出和审批机制。旧会话仍可回读。远程 PowerShell 预览与 Bash 采用相同的长度和脱敏约束。
- 使包边界和应用类型检查在 Windows 实际运行。CI 增加三端原生检查，候选发布验证解压制品，生成双语变更说明及校验文件。

### 🧠 Design Intent (Why)

解释器由执行命令的机器决定。把系统特有操作收在 Host、插件与少量文件系统适配处，保留 Unix 的同步、进程和沙箱语义。跨平台单测验证规则，原生用例验证真实文件系统、子进程和 Electron 行为。

Windows 本地构建、类型检查、lint、包边界、契约矩阵、受影响套件和源码 6 项原生测试通过。本地预览 ZIP 解压后 7 项原生回归通过，包括浏览器助手的实际安装和运行。模拟对话在中文路径验证持久化和恢复。

追加 Windows 10 22H2 家庭版复测。验收脚本原来直接调用 `pwsh.exe`，在系统只有 PowerShell 5.1 时误报失败。改为复用 Host 探测并验证 5.1 与默认审批。Windows CI 仍要求两个版本都可运行。MXC 强制测试在当前设备上因缺少 PSEC 能力而失败。追加独立 AppContainer 插件后，系统 5.1 和便携版 7 均已在受限进程中执行成功。验证临时副本回写、父子进程、禁止网络、取消与超时。修复 PowerShell 临时目录授权冲突，补测实际打包的 Harness。最新解压包 9 项原生验收全部通过，详见[执行摘要](../../exec-runs/20261214-windows-v020/execution-summary.md)。

### Unverified & Leftovers（未验证与遗留）

- Windows 10 已验证 AppContainer 离线执行与无后端时的审批，未验证支持 ProcessContainer 的环境。禁止写入规则在 Windows 收紧为读写禁令，需检查 Git 兼容性，已登记到[技术债追踪](../../exec-plans/tech-debt-tracker.md)。
- 未实测 macOS、Linux、真实模型、跨机交互和实际 Chrome 连接。当前 GitHub 推送没有可用认证，远端 CI、必需检查设置和发布仍待处理。本地未签名 ZIP 不含正式打包要求的 Linux 评测 CLI。

### 📁 Files Modified

- `packages/shell/tool-pwsh/`、`packages/sandbox/sandbox-windows/`、`packages/sandbox/sandbox-appcontainer/`、`packages/core/runtime/`
- `packages/host/agent-host/`、`packages/browser/tool-browser/`、`packages/session/`、`packages/composition/cordis-adapter/`
- `apps/desktop/`、`apps/cli/`、`apps/site/`、`apps/web/`
- `scripts/test/platform.test.mjs`、`scripts/desktop-release.mjs`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`
