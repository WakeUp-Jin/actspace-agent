## [2026-12-03 01:20] | Task: 手机端 V2（多服务器网页客户端 + 开发部署）

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话编排（夜间无人值守）。A、B、D 由 Codex 经 herdr-core 执行（gpt-6.1-sol；A、D 推理 high，B xhigh）；C 由 Opus 子智能体（opus-worker）执行；验收发现的问题由主会话修复`
- **Base Model**: `claude-opus-5-5（主会话、C）、Codex gpt-6.1-sol（A、B、D）`
- **Runtime**: `Claude Code CLI，macOS（Apple Silicon）。验收在测试服务器 EV2（Ubuntu，公网 http）上真实部署，Playwright 驱动 Chromium 手机视口，模型用 DeepSeek`

### 📥 User Query

> 按《Web / PWA 客户端规范（手机端）》和执行计划做手机端 V2：夜间全部执行完成，验收用 Codex 在测试服务器上做，过程中按包提交。

### 🛠 Changes Overview

**Scope:** `@actspace/agent-host`、`apps/cli`、`apps/web`、`scripts/`（安装、部署、测试）、设计文档

**Key Actions:**

- **A 服务器与部署**：`allowedOrigins` 接受 `"*"`，种子默认 `["*"]`，由配对码和设备凭证挡人。安装脚本加 `ACTSPACE_PACKAGE_DIR` 本地包模式。新增 `pnpm deploy:dev:agent|web <ssh别名>`：本机打包 scp 到服务器安装；网页构建后 scp，用 systemd 用户服务跑带 SPA 回退的静态服务（`scripts/web-static-server.py`）。
- **B 连接与数据层**：`HostsStore` / `HostLink` 同时连多台服务器，各自退避重连、`auth.resume` 校验 `hostId`、`host.observe` 订阅审批；会话 hooks 全部带 `hostId`；新增 `createSessionWithMessage`。删掉旧单连接 store 和下载、用量、模型选项等不做的部分。
- **C 界面**：照 demo「甲 延续桌面端」重做连接页、会话列表（服务器胶囊、汇总行、底部新建）、会话页与输入框菜单、甲-3 审批卡（对话里和底部面板共用）、服务器切换面板、设置与服务器详情。加 CSP meta（`vite dev` 时去掉）；Service Worker 只在安全上下文注册。权限文案和桌面端一致（自动 / 替我审批 / 完全权限）。
- **D 验收与修复**：Codex 在 EV2 上真实部署，逐项点 34 个验收点：通过 33 / 不通过 0 / 没覆盖 1（http 下没有 Service Worker）。初测发现的问题由主会话修复：
  - http 页面不是安全上下文，`crypto.randomUUID` 不存在，发不出消息 → `sessions/random-id.ts` 用 `getRandomValues`，测试禁止源码再用 `randomUUID(`；复制改走 `ui/clipboard.ts` 带回退；读不了剪贴板时不显示「粘贴」。
  - 会话地址刷新 404 → 静态服务加 SPA 回退。
  - 小按钮点击区不足 44×44 → `.hit` 伪元素外扩，底部面板留出外扩空间。
  - Deep Search 文档指向已删组件 → 改指 `timeline-model.ts`。

### 🧠 Design Intent (Why)

V1 的「手」让 Agent 跑在自己的服务器上，V2 让人在手机上看它、指挥它、给它审批。几个关键决定：

- **来源放开，身份收紧。** 手机网页可能从任何地址打开（自己的服务器、局域网、开发机），白名单挡不住真正的问题；配对码一次性、设备凭证可撤销，安全靠这两样。
- **一个网页连多台服务器。** 审批可能来自任何一台，所以每台都常连、各自订阅；列表顶上的胶囊提示「另 N 台等你」，审批面板跨服务器排队。
- **先支持 http。** 开发部署不配证书，所以 http 下缺的浏览器能力（随机 UUID、剪贴板、Service Worker）都要有替代或降级，规范 §3.1 写明了这些限制。https 部署不在这一版。
- **夜间编排按包提交。** 每个包审过、检查通过由主会话提交一次，修复各自单独提交，方便回看和回退。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - iPhone Safari 真机没验：配对、流式回复、两种审批、添加到主屏幕后重开、横竖屏和软键盘。只在 Chromium 移动模拟里验过。
  - 验收的 Chromium 关了 Local / Private Network Access 检查，好让公网页面连本机测试 Host；从公网 http 页面连局域网 Host 时，真实浏览器会弹本地网络权限，没有验过。
  - Service Worker 和更新提示：http 下不注册，https 部署后才能验。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md` 的「手机端 V2 遗留」）：
  - 新建会话发送失败留下空会话（协议没有删除会话）。
  - 权限 `CONFLICT` 重试走不到（Host 不检查 `expectedRevision`）。
  - 时间线工具行没补 44px 点击区。
  - Deep Search 在手机上只有一行。
  - 计划、三份 demo 和执行记录还没删：夜间模式要求用户先看执行摘要。

### 📁 Files Modified

- `packages/host/agent-host/src/{config,server}.ts` 和测试
- `apps/cli/src/runtime-v2/{seed-home,host-command}.ts` 和测试
- `scripts/agent-cli/install.sh`、`scripts/dev-deploy.mjs`、`scripts/web-static-server.py`、`scripts/test/dev-deploy.test.mjs`、`scripts/test/agent-cli-release.test.mjs`、`scripts/spacing-literal-baseline.json`、根 `package.json`
- `apps/web/src/connection/`、`apps/web/src/sessions/`（含 `random-id.ts`）
- `apps/web/src/{app,pages,ui,styles,pwa,test}/`（含 `ui/clipboard.ts`、`styles/web.css`）、`apps/web/index.html`、`apps/web/vite.config.mts`
- `apps/web/README.md`、`apps/web/dev-host.config.example.json`、`docs/SECURITY.md`
- `docs/design-docs/frontend/front-web-pwa客户端规范.md`、`docs/design-docs/tool-system/agent-deep-search-and-document-parsing.md`
- `docs/exec-plans/active/20261202-mobile-web-client/`、`docs/exec-runs/20261202-mobile-web-client/`、`docs/exec-plans/tech-debt-tracker.md`
