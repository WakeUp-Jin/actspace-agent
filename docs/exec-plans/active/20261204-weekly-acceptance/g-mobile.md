# G 手机网页（Chromium 手机视口）

调查：[r6](../../../../tmp/acceptance/research/r6-mobile.md)（下称 r6；第 7 节是完整清单 A–K，下表只列要做的和怎么证明）。

## 前提

- 服务器道。EV2 已装好 Agent 并配 DeepSeek（见 [e-server.md](e-server.md) E4、E6）。联网先 export 代理。
- `pnpm deploy:dev:web EV2`（可加 `--skip-build`），再 `ssh EV2 'systemctl --user enable --now actspace-agent actspace-web-dev'`；网页 `http://43.142.183.224:4318/`，Agent 4317。每次测试前 `ssh EV2 '~/.local/bin/actspace-agent pair --address 43.142.183.224'` 取新码（一次性）。
- 本机写新 Playwright 脚本放 `tmp/acceptance/mobile/`（旧脚本不存在，可参考 `tmp/s6-shots`；playwright-core 用 `tmp/deepseek-harness` 下那份，装不上就 `pnpm dlx`）。上下文：390×844、`isMobile`、`hasTouch`；每项浅色深色各跑，竖屏（390×844）与横屏（844×390）各跑。截图放 `tmp/acceptance/mobile/shots`。
- 备用「手」和 mock Host（B、F、G 组需要多台服务器）：本机 `node apps/cli/dist/cli.js host serve --mock --config <cfg>`（`allowedOrigins:["*"]`，`export DEEPSEEK_API_KEY=sk-test-mock`），连本机 127.0.0.1 时 Chromium 要加 `--disable-features=LocalNetworkAccessChecks`；「手」模式服务器用另一端口。
- 不含 iPhone 专有项：添加到主屏幕、Safari 软键盘遮挡、真机触感。

## 清单

| 编号 | 操作 | 预期 | 证据 | 已知遗留 |
|---|---|---|---|---|
| G-A | 配对 A1–A5：首开连接页；`actspace://abc`；错配对码；手填 `127.0.0.1:4999`；正确连接码 | 有「连接未加密」提示；报「这不是连接码」；报无效/过期；报连不上且不含 HTTPS/allowedOrigins；进列表，胶囊=EV2 主机名+绿点 | 每步截图 | 无「粘贴」按钮（http） |
| G-B | 多服务器 B1–B4：加 mock、加「手」、胶囊切换面板、切回 EV2 | 「手」说明「还没配置模型」且无新建输入框；面板三台、当前打勾、「没配模型」、「添加服务器」 | 截图 | 无 |
| G-C | 会话 C1–C3：发「列出 ~/workspace 下的文件，并说明每个是什么」 | 思考/工具/回复实时，顶栏「运行中」；完成后折叠「工作了 N 秒 ›」可展开；列表状态正确 | 截图 | 无 |
| G-D | 输入 D1–D4：多行输入；每隔 2 秒打印时间共 30 次再停止；运行中再发；切模型与权限刷新后保持 | 回车只换行；停止后变回发送；排队托盘「撤回」；刷新后权限、模型保持，再改回「自动」 | 截图 | 无 |
| G-E | 审批 E1–E3：自动权限下 `touch /tmp/mobile-approval-test` | 卡片有服务器名、命令块、「拒绝」「允许一次」；允许后「已允许一次」；拒绝后「已拒绝」，输入框占位「告诉 Agent 应该怎么做…」并聚焦 | 截图 | 无 |
| G-F | 跨会话审批 F1–F5 | 底部面板含服务器标签和会话标题；下滑或点遮罩关闭，列表该行琥珀底「等你审批」；另一台触发时胶囊「另 1 台等你」；「去会话」可切；两个同时显示「还有 1 个审批在排队」 | 截图 | 无 |
| G-G | 断线 G1–G3：杀 mock、重启、`host revoke --device` | 重连中/连不上，其他服务器不受影响；重启后自动恢复；被撤销显示「已被移除」 | 截图 | 无 |
| G-H | 设置 H1–H3：改名、移除「手」、外观浅/深/跟随系统 | 改名后列表/胶囊/审批标签同步；移除先取消再确认，文案提 `actspace-agent revoke`；外观刷新保持 | 截图 | 移除不在服务器撤销设备 |
| G-I | 技术 I1–I3 | `serviceWorker.getRegistrations()` 空或不可用（http 预期）；index.html 有 CSP meta 且 connect-src 含 `ws:`；各页 `scrollWidth<=innerWidth`（竖横），无 backdrop-filter 玻璃 | 脚本输出 | 无 SW |
| G-J | 主题与朝向：深色下截连接、列表、会话、审批卡、审批面板、切换面板、设置七屏；1440×900 列表+会话两栏；横屏重走 A5/C1/E1 | 无横向滚动、输入框可见；发丝边框、墨色主按钮、拒绝非红色 | 截图 | 无 |
| G-K | 第二客户端：与 [f-stability.md](f-stability.md) F6 合并，本包只记录网页侧 | 如实记录，不预设期望 | F6 的结论 | 新增验证 |

## 收尾

按主会话指示：`ssh EV2 'systemctl --user disable --now actspace-agent actspace-web-dev'`，删 `~/.actspace/env` 中的 key 行，停本机 mock 与「手」进程。

## 报告要求

写到 `tmp/acceptance/reports/g-mobile.md`。

- 每项（含子编号 A1–K）结果：通过 / 失败 / 已知 / 未覆盖（写原因）。
- 失败写复现、证据、怀疑的代码位置；单独一节「UI 待用户审」（发丝边框、配色、间距等样式）。
- 不改源码、不提交、不贴密钥和连接码；已知缺口见 r6 第 6 节与 tech-debt-tracker「手机端 V2 遗留」。
