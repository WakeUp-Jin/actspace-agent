# 手机端（V2） — 执行摘要

## 基本信息

- **关联计划**：`docs/exec-plans/active/20261202-mobile-web-client/README.md`
- **执行过程**：`docs/exec-runs/20261202-mobile-web-client/execution-process.md`
- **执行模式**：夜间（主会话编排；A、B、D 由 Codex 执行，C 由 Opus 子智能体执行）
- **执行结果**：完成。A–D 全部做完，验收通过 33 / 不通过 0 / 没覆盖 1，只剩 iPhone 真机检查。计划、三份 demo 和本目录按夜间模式的规定，等你看过本摘要后再删。

## 核心变更清单

| 变更 | 影响文件 | 说明 |
|------|----------|------|
| 允许任意网页来源 | `packages/host/agent-host/src/{config,server,seed-home}.ts`、`apps/cli/src/host-command.ts` | `allowedOrigins` 接受 `"*"`，种子默认写 `["*"]`；靠配对码和设备凭证挡人（46dd2c72） |
| 安装脚本本地包模式 | `scripts/agent-cli/install.sh` | `ACTSPACE_PACKAGE_DIR` 指向本机打好的 tgz，不走 npm 仓库 |
| 开发部署脚本 | `scripts/dev-deploy.mjs`、`scripts/web-static-server.py`、根 `package.json` | `pnpm deploy:dev:agent <ssh别名>`：本机打包、scp、远端安装；`pnpm deploy:dev:web <ssh别名>`：构建网页、scp，用带 SPA 回退的静态服务（systemd 用户服务）提供 |
| 多服务器连接与数据层 | `apps/web/src/connection/`、`apps/web/src/sessions/` | `HostsStore` 同时连多台服务器，各自重连、审批订阅；会话 hooks 都带 `hostId`；删掉旧的单连接 store 和下载、用量等不做的功能（d7c32167） |
| 界面改成「甲」 | `apps/web/src/{app,pages,ui,styles,pwa}/`、`index.html` | 连接页、会话列表（服务器胶囊、汇总行、底部新建）、会话页、甲-3 审批卡（对话里和底部面板）、服务器切换面板、设置与服务器详情；CSP meta；Service Worker 只在安全上下文注册（d651ec86） |
| http 页面能用 | `sessions/random-id.ts`、`ui/clipboard.ts`、`ConnectPage` | 公网 http 不是安全上下文：随机 ID 改用 `getRandomValues`，复制有回退，读不了剪贴板时不显示「粘贴」（83dd81ee） |
| 点击区 44×44 | `styles/web.css` 的 `.hit` 和各小按钮 | 不改外观，伪元素向外补点击区（c3471687、d60593f6） |
| 文档 | 规范 `front-web-pwa客户端规范.md`、`apps/web/README.md`、`docs/SECURITY.md`、Deep Search 文档 | 规范补 http 限制和 SPA 回退要求，权限文案和桌面端一致；状态改「V2 已实现」 |

## 人工验证指引

### 必须验证

先在本机把 EV2 上的服务重新部署并打开（验收结束时为了安全都停了）：

```sh
pnpm deploy:dev:agent EV2
pnpm deploy:dev:web EV2
ssh EV2 'systemctl --user enable --now actspace-agent actspace-web-dev'
ssh EV2 '~/.local/bin/actspace-agent pair --address 43.142.183.224'   # 拿连接码
```

EV2 上目前没有配模型（验收后删了 key），想发指令要先 `actspace-agent model add ... --key-stdin --restart` 配一个。用完记得 `systemctl --user disable --now actspace-agent actspace-web-dev`：这是公网明文 ws。

然后用 iPhone Safari 打开 `http://43.142.183.224:4318/`：

1. **配对与列表**
   - 验证方式：长按「连接码」输入框粘贴连接码（http 下没有「粘贴」按钮），点连接。
   - 预期结果：进会话列表，顶上服务器胶囊是绿点。
2. **流式回复**
   - 验证方式：底部输入框发一条指令。
   - 预期结果：进会话页，回复逐步出现，结束后状态变「空闲」，过程折叠成「工作了 N 秒」。
3. **两种审批**
   - 验证方式：权限「自动」下让它 `touch` 一个文件，在对话里的卡片上点「允许一次」；再发一次，回到列表，从底部面板处理。
   - 预期结果：两处都能处理，卡片变成「已允许一次」/「已拒绝」，按钮好点、不误触。
4. **添加到主屏幕**
   - 验证方式：Safari 分享 → 添加到主屏幕，从主屏幕打开。
   - 预期结果：仍记得服务器，自动连上并显示列表。http 下没有 Service Worker，离线打不开是预期内的。
5. **横竖屏和键盘**
   - 验证方式：横竖屏各看一眼；点输入框弹出键盘。
   - 预期结果：没有横向滚动；键盘不挡输入框。

### 建议验证

1. **深色模式**
   - 验证方式：设置 → 外观 → 深色，走一遍列表、会话、审批面板。
   - 预期结果：发丝边框和灰阶清楚，拒绝按钮不是红色。

## Agent 已完成的验证

- 命令检查 11/11：build:web、web typecheck、web test（167）、agent-host test（125）、agent-cli test（34）、test:agent-cli:release（10）、dev-deploy（6）、check:frontend-tokens、check:frontend-theme、check:docs、lint。最后两次修复后重跑了其中 6 条相关检查。
- 浏览器验收 34 点（Codex + Playwright，Chromium 390×844 触屏和 1440×900，真实 EV2 部署 + DeepSeek 模型 + 本机 mock、手两台 Host）：首次连接与错误分支、三台服务器配对和切换、发送 / 停止 / 排队撤回、切模型和权限、内联审批、跨会话和跨服务器审批面板、断线重连、设备被撤销、服务器详情改名和移除、主题、CSP、无横向滚动、深色七屏、点击区。通过 33，没覆盖 1（9.1：http 下没有 Service Worker，规范本来就这样定）。报告和截图在 `tmp/mobile-web/acceptance/`。
- 清理：EV2 上没有 key，两个服务停用，端口无监听；本机 Host 已停；所有 Codex 终端已关。

## 已知风险和遗留事项

- **新建会话发送失败会留下空会话**：先建会话再发消息，第二步失败时空会话留在列表里。协议没有删除会话的方法。
- **权限冲突重试走不到**：网页处理了 `CONFLICT` 重试，但 Host 不检查 `expectedRevision`，实际不会触发。
- **时间线工具行没有补 44px 点击区**：行密集且整行可点，故意不加。
- **Deep Search 在手机上只显示一行**「深度搜索 <问题>」，没有专门的展开视图。
- **验收用的 Chromium 关了 Local Network Access 检查**：为了让公网页面连本机 127.0.0.1 的测试 Host。真实使用时服务器在公网或同一局域网，不受影响；但从公网 http 页面连局域网 Host，新版 Chrome 会弹本地网络权限。
- **C 的执行报告文件不存在**：子智能体写文件被拒，要点在执行过程步骤 3。

以上前四条和 iPhone 真机检查已登记到 `docs/exec-plans/tech-debt-tracker.md` 的「手机端 V2 遗留」。

## 后续建议

- 你看过本摘要、做完 iPhone 检查后，我来收尾：删掉计划、三份 demo（`docs/design-docs/frontend/mobile-*-demo.html`）和 `docs/exec-runs/20261202-mobile-web-client/`，去掉索引行。
- 想去掉公网明文的限制，下一步是 https 部署（不在本次范围）：有了安全上下文，Service Worker、剪贴板粘贴也就都有了。
