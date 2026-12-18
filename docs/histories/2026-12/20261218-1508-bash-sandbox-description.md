## 2026-12-18 | 按执行端修正 Bash 权限说明

### 用户诉求与改动

PR #158 对 Windows Git Bash 的旧说明影响了 Unix。Windows 现只注册 PowerShell。Bash 注册时按执行端平台和工具沙箱状态生成说明，区分 macOS nono、备用 Seatbelt、Linux keyring 文件、无后端的一次性审批与继承模式。保持现有审批和执行策略。

### 验证与遗留

工具测试对照平台模板和实际发给后端的网络策略。未在 Linux 真机或真实账户上验证凭据访问。

### 关键文件

- `packages/shell/tool-shell/src/plugin.ts`、`src/test/lifecycle.test.ts`、`src/test/node-ports.test.ts`
- `docs/design-docs/execution-safety/agent-沙箱设计.md`
