## [2026-12-09 23:30] | Task: Agent 服务器添加流程改成两步

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话（编排，Codex / Opus / Sonnet 分工）`
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI，macOS 本机`

### 📥 User Query

> 第一次用「Agent 服务器」页的人看不懂连接码从哪来，也分不清三个入口（连接码 / 手动填写地址 / 通过 SSH 隧道）有什么区别。把添加流程理顺。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（main、renderer）、`packages/util/shared`、`docs`

**Key Actions:**

- **两步添加**：添加服务器改成带编号的两步。① 在本机仓库目录运行：「服务器」下拉列本机 SSH 配置里的主机，下面是深色命令块 `pnpm deploy:dev:agent <别名>` 和复制按钮；② 粘贴连接码。
- **连接方式在桌面端选**：粘完码就显示「直连 / 走 SSH」。直连码也能走 SSH（`hosts.addByCode` 新增 `sshAlias`）；直连停在第一步失败时自动切到走 SSH，用同一个码重试。
- **新 IPC `hosts.sshHosts`**：只读 `~/.ssh/config`（含 Include），返回别名和主机地址，不执行 ssh。
- **连接码失效**：给出 `actspace-agent pair` 命令块和「重新粘贴」。
- **连上之后的结果块**：手显示开关、工具清单、配置模型；Agent 显示模型名、新建会话。
- **服务器行**：加连接方式标签，移除改成行下确认条；去掉工具清单下面的脚注。
- **去掉两张手填表单**：删除「手动填写地址」「通过 SSH 隧道」和 IPC `hosts.add`，主进程内部的 `registry.add` 保留。
- **文档**：设置页规范 §9；`agent-seed-deploy-and-remote-model.md` 新增 4a 节和决定 13–15；`agent-core-seed-and-hand.md` §9、§12 两处指向；`ORCHESTRATION_GUIDE.md`、`PLANS_GUIDE.md` 加「任务说明的详细程度要和模型对上」（详细的交给 Sonnet / Codex，交给 Opus 的写短）。

### 🧠 Design Intent (Why)

连接码是服务器部署完才有的东西，新用户不知道从哪来；三个入口把「怎么拿到码」和「怎么连」混在一起。改成先在本机跑一条命令拿码、再粘码，连接方式在粘码后再选，一条路走到底。手填表单没有了独立的入口价值，直连失败自动回退走 SSH 也省掉了用户判断网络的一步。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：主进程相关 5 个测试文件 227 条通过；renderer 测试 2966 条通过、4 条跳过；类型检查、`pnpm check:frontend-tokens`、`pnpm lint`、`./scripts/ci.sh` 通过；浏览器 mock 模式 16 项验收，报出的两处（空状态下「服务器」下拉没有默认选中、空状态多一个空的「服务器」组标题）已修并补了测试。
- **未验证**：Electron 里没实测，包括真实的 `hosts.sshHosts`、用真实服务器走一遍直连和走 SSH；修完那两处之后没有重新截图。mock 里没有直接连出 Agent 角色的路径，Agent 的结果块是验收时临时改数据看的。
- **遗留**：
  - 服务器只返回一种配对码失效错误，界面一律写「这个连接码已经用掉了，请在服务器上重新生成。」，没有分开写「已过期」「已用过」。
  - 等待超过 8 秒的提示里还写着「通过 SSH 隧道连接时……」，没有统一成「走 SSH」。已登记到 `docs/exec-plans/tech-debt-tracker.md`。
  - 步骤 ① 现在是开发阶段的本机命令；安装包发布到 npm 后要换成在服务器上运行的一行安装命令，标题改成「在服务器上运行」。已登记。
  - `wss://` 域名的服务器暂时没有添加入口。已登记。
  - Space 里怎么用服务器上的 Agent 还没设计。
  - demo `docs/design-docs/frontend/agent-server-page-demo.html` 等用户在 Electron 里看过后删除。

### 📁 Files Modified

- `apps/desktop/src/main/ipc/guards.ts`、`src/main/remote-hosts/{ipc,registry}.ts`、`src/main/remote-hosts/ssh/`（新增）及对应测试
- `apps/desktop/src/renderer/components/settings/{HostConnectionsSettings,SettingsPage}.tsx`、`settings/hosts/{AddServerPanel,HostServerRow}.tsx`、`host-copy.ts`、`use-host-model-change.ts`
- `apps/desktop/src/renderer/components/{WorkbenchLayout.tsx,space/roster/NewSessionAgentPicker.tsx}`、`styles/{tailwind,tokens}.css`、`mock/hands-fixture.ts` 及 renderer 测试
- `packages/util/shared/src/{desktop-bridge/contract,host-protocol/connections,ipc/hands,runtime-v2/fixed-renderer}.ts`
- `docs/design-docs/frontend/front-设置页规范.md`、`docs/design-docs/agent-plugin-runtime/{agent-seed-deploy-and-remote-model,agent-core-seed-and-hand}.md`、`docs/ORCHESTRATION_GUIDE.md`、`docs/PLANS_GUIDE.md`
