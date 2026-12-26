## [2026-12-26 21:38] | Task: 恢复临时签名更新后失效的操控电脑系统权限

### 🤖 Execution Context

- **Agent ID** Codex
- **Base Model** GPT-6
- **Runtime** macOS，Electron

### 📥 User Query

> 更新后系统开关已经打开，操控电脑却仍显示去授权。希望保留有效授权，已失效的能清掉重新申请。

### 🛠 Changes Overview

- 临时签名安装包按项记录上次获准时的签名摘要。若签名变化且当前检测失败，扩展页提示重新授权。无历史记录的旧安装包也能手动恢复。
- 确认后，桌面主进程复核安装包身份和每一项当前状态，仅定向重置本应用尚未生效的事件投递或屏幕录制权限。逐项申请、回焦复查，部分失败时只重试失败项。
- 新增本机 IPC、输入范围和服务边界断言、主进程及组件测试、模拟场景和验收清单 A09。

### 🧠 Design Intent (Why)

macOS 可能保留旧临时签名的开关，同时拒绝当前进程。系统的实时检查决定是否可用。恢复提示不能代替授权或触发自动清理。正式签名、开发环境和无法识别的安装包不开放重置。

### Unverified & Leftovers（未验证与遗留）

- 桌面端和共享包测试、类型检查及构建通过。Playwright 验证 Chromium 深浅色及窄窗和隔离 Electron 模拟页。另验证实际 preload 与主进程对非法范围和开发环境的拒绝。隔离测试应用的两条定向重置命令执行成功。
- 原生 Computer Use 浏览器连接不可用。未改动真实用户授权。两版安装包之间实际的授权失效、本人再授权及正式签名保留仍需隔离账号验证，已登记在技术债表。
- 新面板与弹窗的 axe 检查通过。全局检查中窄窗长会话代码块可聚焦性未通过，未改动的主分支复现相同结果。

### 📁 Files Modified

- `apps/desktop/src/main/computer-use-recovery.ts`
- `apps/desktop/src/main/ipc/direct.ts`
- `apps/desktop/src/renderer/components/extensions/ComputerUsePermissions.tsx`
- `packages/util/shared/src/desktop-bridge/contract.ts`
- `scripts/acceptance/computer-use/verification.md`
