## [2026-12-26 21:02] | 操控电脑支持打开目标应用并识别更新

### Execution Context

Codex 主会话使用 GPT-6 在本机独立工作树开发。GPT-6.1 Sol 尝试 Computer Use 界面复验。

### User Query

排查真实会话中 Chrome 和 Mole 首次截图失败的问题，修复应用识别、打开与恢复，并用实际应用验证。

### Changes Overview

- Swift helper 分辨运行版本与磁盘不一致、应用无法定位及无可见窗口。按名称或 Bundle ID 查找应用，校验签名和可执行文件。只在本机单独同意后打开一次，再次验证身份并等待普通窗口出现。
- 复用操控电脑审批卡，打开与操控使用两个请求。应用可能自行激活，用户回到桌面端确认后再后台绑定。此前已授权或完全权限也须交接。首帧可能仍在过渡，工具提示允许等待新帧，不重放输入。
- 补充 Host、Swift、插件、IPC、renderer 测试与模拟场景。更新[验收清单](../../../scripts/acceptance/computer-use/verification.md#系统权限和应用审批)。

### Design Intent

旧版只查询已显示的窗口。进程仍在但主窗关闭时，在审批前就返回目标丢失。Chrome 更新后原生身份校验又把版本差异合并到不支持。两条路径均能直接用安装版 helper 复现，修复保留现有的签名和后台窗口隔离条件。

### 验证

- 旧实现无法处理待打开候选、审批和请求参数。修复后定向 Vitest 共 451 项通过，Swift Testing 65 项通过。依赖构建、桌面类型检查、lint、IPC、主题、token、热路径和规模检查通过。
- 原生 Provider 请求打开运行中的 Mole，窗口从零变为一个，应用自行置前时阻止后台投递。回到其他应用后，隔离 Host 和真实 helper 获取单窗图，后台从「状态」切到「清理」并返回。未触发清理。首次探针断言错误，修正后重复整条点击路线，逐步等待并读图确认。Chrome 实测返回版本变化。
- Playwright 模拟页验证拒绝、二次授权、浅色与深色窄窗。真实 Host 测试通过隔离配置和测试 ToolRuntime 调用驱动，未向外部模型发送图片。

### Unverified & Leftovers

Computer Use 连接浏览器超时，模拟页改用 Playwright。未在新版签名安装包上用真实模型测试整个对话，未重启用户 Chrome，未穷举应用冷启动、最小化或跨桌面场景。系统未恢复窗口时仍需用户手动恢复。

### Files Modified

- `packages/computer-use/`、`packages/host/agent-host/src/computer-use*.ts`、`packages/util/shared/src/`
- `apps/desktop/src/renderer/components/messages/ComputerUseApproval.tsx`、模拟页与相关测试
- 操控电脑设计、前端审批、包说明及验收清单
