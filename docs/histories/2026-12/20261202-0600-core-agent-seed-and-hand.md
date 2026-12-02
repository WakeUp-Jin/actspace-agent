## [2026-12-02 06:00] | Task: 种子 Agent 与「手」V1

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话（编排）`
- **Base Model**: `claude-opus-5-5`（编排、A/C 包）；Codex `gpt-6.1-sol`（B/D 包）；`claude-sonnet-5-5`（验收）
- **Runtime**: `Claude Code CLI + herdr-core`

### 📥 User Query

> 后端做成可以装到 Linux 服务器上的小 Agent：不配模型时当「手」，把工具交给桌面端的 Agent；配了模型就是完整 Agent，桌面端连上去用。按定稿的设计规范和执行计划全部做完，Docker 里模拟服务器验收。

### 🛠 Changes Overview

**Scope:** `packages/util/shared`、`packages/core/runtime`、`packages/core/agent`、`packages/host/agent-host`、`packages/hand/{hand-service,tool-remote-hand}`、`packages/sandbox/{sandbox,sandbox-nono}`、`packages/shell/tool-shell`、`packages/subagent/subagent`、`packages/client/client`、`packages/llm/llm-service`、`packages/context/context-compaction`、`packages/web/tool-web`、`apps/cli`、`apps/desktop`、`scripts/`

**Key Actions:**

- **不配模型也能启动**：种子清单按实际启用的插件裁剪主 Agent；压缩插件到真要压缩时才找模型；没有搜索 key 不注册 `web_search`。
- **手协议**：`hand.tools/evaluate/call/cancel/result` 和 `hand-tools-changed` 事件；`host.describe` 加 `role`、`platform`、`capabilities.hand`、`panels`；权限上限在服务器侧压到「默认」；同一 `callId` 只执行一次；断线 30 秒后结果为 `outcome-unknown`。
- **连接与命令行**：明文 `ws://`，默认监听 `0.0.0.0:4317`；8 位配对码，输错 5 次作废；连接码 `actspace://IP:端口/码`；`pair`、`model add`、`status`、`devices`、`revoke`、`upgrade`、`uninstall`。默认工作区 `~/workspace`，工作区和沙箱禁读路径重叠时 Host 启动报错。
- **Linux 沙箱**：nono 后端的工具模板把 `.git/hooks`、`.git/config` 改成守护路径，命令前后快照、对比、还原（前台和后台都做）；还原失败时结果标为失败。
- **桌面端**：远端工具注册成 `<前缀>__<工具>` 代理工具，离线 60 秒移除、重连加回；审批卡和工具行显示服务器名；`explore` 预设带远端只读工具；设置里的服务器列表可收起工具清单；远端会话有子 Agent、后台任务、上下文三个面板。
- **安装发布**：`pnpm release:agent-cli` 打出主包和 linux-x64、linux-arm64 平台子包（带 nono 0.80.0、ripgrep 14.1.1）；安装脚本从 npmmirror 下载 Node 22 并校验，root 装系统级 systemd 服务，普通用户装用户级服务（先检查 linger）。
- **PR #132 CI 修复**：shell 测试按平台检查 Linux Git 守护路径与其他平台禁写路径；远端工具前缀用线性下标裁剪横线，加入 5 万横线性能回归用例；本地 registry 将异常写入控制台，HTTP 仅返回固定错误文案。shell 206 条、remote-hand 34 条、policy 13 条测试、lint 和带代理发布包测试通过；Docker Node 22 的 Linux policy 解析检查通过，目标 Vitest 单测因挂载的依赖缺少 Linux Rolldown 原生绑定未运行。

### 🧠 Design Intent (Why)

服务器上的 Agent 要能先作为「手」被桌面端 Agent 使用，之后配上模型再独立运行和自进化。所以两种模式共用同一个安装包，权限和审批始终在桌面端做。Linux 沙箱做不到在可写目录里再禁写或禁读子路径，所以 `.git` 用事后还原守护，工作区也不放在家目录。

### Unverified & Leftovers（未验证与遗留）

- **已验证环境**：Docker arm64 systemd 容器（root 和普通用户）；一台真实 x64 云服务器（Ubuntu 24.04、内核 6.8，普通用户安装），沙箱还原、硬断、完整 Agent、配对撤销、upgrade 都通过。真实服务器验收发现发布包混入 macOS `._*` 文件，已修。
- **未验证**：
  - 公网 IP 直连：那台服务器安全组没放行 4317，走的 SSH 转发。
  - 真实服务器上的 root 安装、arm64 真机。
  - npm 真正发布：只在本地 verdaccio 演练过。
  - 第二轮复验没有重复断线两项（5.6、5.7），以第一轮结果为准。
- **遗留**（已登记 `docs/exec-plans/tech-debt-tracker.md`）：
  - 桌面端「移除」服务器没有确认，也不在服务器上撤销设备。
  - 「完全权限」确认框说命令不在沙箱中运行，对远端调用不成立。
  - 配对码作废后没有单独的提示文案。
  - 远端会话的上下文面板缺少轮次、步数、压缩的统计。
  - `upgrade` 版本没变时也重新下载 Node。
  - `uninstall` 后再 `--purge` 要用完整路径。
  - 远端面板里的停止、后台输出全文、子 Agent 实时动态没有接（Host 没有入口），按钮已隐藏。

### 📁 Files Modified

- `docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md`
- `docs/design-docs/agent-plugin-runtime/agent-host-guide.md`
- `packages/hand/hand-service/`、`packages/hand/tool-remote-hand/`
- `packages/util/shared/src/host-protocol/{hand,pairing,panels}.ts`
- `packages/host/agent-host/src/{hand-port.ts,node-ports/workspace-sandbox.ts,node-ports/ripgrep-path.ts}`
- `packages/sandbox/sandbox/src/guard.ts`、`packages/shell/tool-shell/src/node-ports.ts`
- `apps/cli/src/runtime-v2/{seed-command,seed-home,upgrade-command,uninstall-command}.ts`
- `apps/desktop/src/main/remote-hosts/{registry,hand-directory,panels}.ts`
- `scripts/{package-agent-cli.mjs,release-agent-cli.mjs,agent-cli/install.sh,test-agent-cli-release.mjs}`
