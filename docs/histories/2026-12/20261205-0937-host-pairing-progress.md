## [2026-12-05 09:37] | Task: 添加服务器配对进度、超时与真实取消

### 🤖 Execution Context

- **Agent ID**: `ui-4`
- **Base Model**: `GPT-6`
- **Runtime**: `Codex`

### 📥 User Query

> 修复设置中添加服务器一直「正在连接…」没有反馈；按真实配对步骤显示状态与耗时，8 秒解释等待原因，60 秒失败可重试，取消必须中止主进程配对且不留下本机半成品配置。

### 🛠 Changes Overview

**Scope:** desktop、shared IPC 契约、设置页规范 §9。

- 连接码和手动地址 / SSH 共用四阶段进度，保留输入供重试；系统授权等待提供中文指引。
- 主进程拥有 60 秒截止与取消，关闭临时连接 / SSH，丢弃迟到系统加密结果；验证后再提交凭据及连接，取消提交时回滚。
- 保持 Electron 异步 safeStorage，不引入同步系统授权调用；新增阶段事件、取消 IPC 及输入守卫。
- 已消费码明确提示重新生成；补充主进程与 renderer 回归测试，先红后绿。

验证：Desktop 定向 Vitest 282 通过 / 1 跳过（真实 sshd 集成未启用）；shared Vitest 391 通过；desktop / shared typecheck、pnpm lint、IPC / bridge / token / theme / current-docs 检查通过。

### 🧠 Design Intent (Why)

界面必须说明真实等待点，且取消必须影响主进程。系统异步钥匙串授权无法直接取消，因此分离可取消的加密准备与最终本机持久化，避免迟到授权保存用户已取消的连接。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：遵照任务边界未构建、未重启开发版、未操作真实 Electron 和系统钥匙串授权窗；交主会话定向复验浅深主题、窄窗、两种输入和 SSH、系统授权、60 秒截止及取消后的文件 / 连接列表。
- **遗留**：取消发生在服务器配对完成后，服务器已发放设备可能保留，配对码已消费；界面明确要求重新生成。本次不增加服务器端撤销协议。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/settings/hosts/AddServerPanel.tsx`
- `apps/desktop/src/renderer/components/settings/hosts/use-host-pairing.ts`
- `apps/desktop/src/renderer/components/settings/hosts/HostPairingProgress.tsx`
- `apps/desktop/src/main/remote-hosts/{registry,pairing,credentials,ssh,ipc}.ts`
- `packages/util/shared/src/host-protocol/connections.ts`
- `packages/util/shared/src/desktop-bridge/contract.ts`
- `docs/design-docs/frontend/front-设置页规范.md`
