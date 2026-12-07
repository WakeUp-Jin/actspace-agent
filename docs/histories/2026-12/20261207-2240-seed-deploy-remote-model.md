## [2026-12-07 22:40] | Task: 部署后直接可连、在桌面端配服务器的模型

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话（编排）+ opus-worker / sonnet-worker 子智能体`
- **Base Model**: `claude-opus-5-5（主会话、A、C）、Sonnet（B、D、验收）`
- **Runtime**: `Claude Code CLI，macOS 本机；EV2 测试服务器实机验收`

### 📥 User Query

> 选服务器部署 ActSpace Agent 太麻烦。讨论后收窄为：桌面端不替用户 SSH 部署；部署仍是一条命令（本机打包上传，暂不公开发布），命令打印直接能用的连接码；连上之后在桌面端给服务器配模型（复制一个本机连接或手动填）、更换、移除。验收中发现旧 `host.json` 缺 key 时服务反复崩溃，用户选「缺 key 时当手起来」。

### 🛠 Changes Overview

**Scope:** `scripts/`、`apps/cli`、`packages/host/agent-host`、`packages/util/shared`、`apps/desktop`、`apps/web`、`docs/design-docs`

**Key Actions:**

- **部署输出**：`dev-deploy.mjs` 用 `ssh -G` 取 HostName，传 `ACTSPACE_PAIR_ADDRESS`、`ACTSPACE_SSH_ALIAS`；`install.sh` 打印公网直连码和新的 `actspace+ssh://别名:端口/码`（共用一个配对码），linger 先自动开、再 `sudo -n`、都不行打印命令退出；`Mode:` 按 key 是否在 env 计算。
- **连接码两种形式**：`parseConnectionCode` 返回 `kind: "direct" | "ssh"`；桌面端粘贴 SSH 码建隧道，内网地址提示并可填「公网地址」；手机端粘贴 SSH 码报错。
- **`host.setModel`**：空闲才接受（忙返回可重试 `CONFLICT`，消息 `HOST_BUSY: …`），按启动时同一套校验，替换语义，key 只进 `~/.actspace/env`，参数不进 RPC 日志，systemd 下回复后正常停机自动拉起，否则 `restart: "manual"`；`capabilities.setModel`；provider `authScheme`；`model add --auth-scheme`、`pair --ssh-alias`。
- **桌面端**：服务器行「配置模型 / 更换模型」，行下编辑区（用本机的 / 手动填）、三步进度、失败文字、移除确认；`hosts.setModel` IPC，key 只在主进程（本机复制经 `getConnectionRuntimeConfig`）；`host.setModel` 进 `MAIN_ONLY_HOST_METHODS`。
- **缺 key 当手起来**：`readHostConfig` 加 `skipMissingCredentials`，只给 `host serve` 用；缺 key 的 provider 跳过并在 stderr 警告，不剩就是「手」；`host check`、`model add`、`host.setModel` 仍严格。
- **验收修复**：测试假 key 被密钥扫描拦（改 `sk-test-…`）；格式不对的连接码点「连接」时提示；`SettingsInput` 聚焦时标红不被聚焦色盖住；「重新连接」失败时不再出现两个按钮；删掉 SSH 手动表单里的解释性小字。

### 🧠 Design Intent (Why)

用户要的是「部署完就能连、模型不用登录服务器改」，而不是在桌面端填 SSH 密码。部署留给用户自己有权限的终端，桌面端只做连上之后的事；模型配置走 Host 协议加方法（协议号不变、靠 `capabilities` 兼容），服务器自己重启、桌面端自己重连。缺 key 时降级成「手」，是为了让桌面端的「配置模型」能接住这种状态，而不是让服务卡在崩溃循环里。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 实机上没换到另一个模型（本机 DeepSeek 只有一个模型）；同模型的完整「写入 → 重启 → 重连」已在 EV2 走通。
  - 「缺 key 当手起来」只有单测和安装器测试，没在 EV2 上复现旧 `host.json` 再部署。
  - 实机验收用 CDP 驱动开发版（agent-desktop 缺系统权限），没有系统级窗口截图；打包版没验。
- **遗留**：
  - EV2 上留有 `~/.actspace/host.json.stale-20261207`（不含 key），服务已停并禁用。
  - 开发数据里留有一个测试会话（工作区「VM-4-4-ubuntu · workspace」下 `sleep 90` 那轮），由用户自行删除。

### 📁 Files Modified

- `docs/design-docs/agent-plugin-runtime/agent-seed-deploy-and-remote-model.md`（新）
- `scripts/dev-deploy.mjs`、`scripts/agent-cli/install.sh`
- `apps/cli/src/runtime-v2/seed-model.ts`（新）、`seed-command.ts`、`host-command.ts`
- `packages/host/agent-host/src/rpc.ts`、`bootstrap.ts`、`config.ts`、`node-ports/llm-adapter.ts`
- `packages/util/shared/src/host-protocol/pairing.ts`、`host-protocol/model.ts`（新）、`host-address.ts`（新）、`ipc/host-model.ts`（新）
- `apps/desktop/src/main/remote-hosts/model-sources.ts`（新）、`model-change.ts`（新）、`registry.ts`
- `apps/desktop/src/renderer/components/settings/hosts/HostModelEditor.tsx`（新）、`AddServerPanel.tsx`、`HostServerRow.tsx`
- `apps/web/src/connection/hosts-store.ts`
