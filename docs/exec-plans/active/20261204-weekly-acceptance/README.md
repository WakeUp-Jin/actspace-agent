# 本周功能整体验收（2026-12-04 夜）

## 目标

对本周合进 main 的功能做一次完整的功能验收，以多智能体协作（Space V1）为主线，发现问题就修：一个 bug 一个 commit，都提交在 `fix/multe-self-imporve-harness` 上。用户只亲手看多智能体的交互和 UI 样式，功能是否完整由这份计划把关。

## 范围

- 包含：Space V1（#137）、名册与按 Agent 自进化、订阅（webhook、定时）、Harness 自进化 V2（#130）和 V3（#135/#136）、自写插件底座（#129）、种子 Agent 与「手」（#132）、手机端 V2（#133）、持久化运行的稳定性、普通会话回归、真实数据副本的兼容。
- 不包含：飞书（用户亲手测，步骤写在 [g-user-manual.md](g-user-manual.md)）、GitHub 和邮件订阅（记「未覆盖」）、iPhone 真机、npm 正式发布、打包版「构建并更新」（会替换用户日常用的应用，留给用户决定）。
- 不修：tech-debt-tracker 里已经登记的遗留（各清单里列出了，碰到只记「已知」）；UI 样式问题只记录，用户审过再改。

## 背景

- 调查报告（本机 `tmp/acceptance/research/`，不进仓库）：r1 Space 主线、r2 名册与自进化、r3 订阅、r4 自进化 V2/V3、r5 服务器与稳定性、r6 手机端、r7 开发版环境。
- 设计：`docs/design-docs/多智能体协作/`、`docs/design-docs/自进化的方案设计/`、`docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md`、`docs/design-docs/frontend/front-web-pwa客户端规范.md`。
- 已有清单：`docs/exec-plans/active/20261201-harness-self-improve-v2/p7-acceptance.md`、`20261202-harness-self-improve-v3/h-acceptance.md`、`20261201-core-agent-seed-and-hand/acceptance.md`、`20261202-mobile-web-client/acceptance.md`。
- 模型：全部用 DeepSeek。服务器：EV2 做破坏性测试（安装、kill、重启、公网直连、手机网页），EV 跑不重启的长跑。

## 工作包（都是步骤计划，执行者照清单跑）

| 包 | 内容 | 清单 | 环境 | 执行者 |
|---|---|---|---|---|
| 0 | 基线：类型检查、`pnpm test`、`./scripts/ci.sh`；准备隔离目录和 DeepSeek 连接 | [00-setup.md](00-setup.md) | 本机 | Codex high |
| A | Space 主线 A1–A12 | [a-space.md](a-space.md) | 桌面道 | Codex high |
| B | 名册与各 Agent 分开进化 B1–B7 | [b-roster.md](b-roster.md) | 桌面道 | Codex high |
| C | 订阅 C1–C5、C7 | [c-subscriptions.md](c-subscriptions.md) | 桌面道 | Codex high |
| D | 自进化 V2/V3 + 自写插件 D1–D7（含 Docker 真实回放） | [d-self-evolution.md](d-self-evolution.md) | 桌面道 | Codex high |
| E | 服务器种子 Agent E1–E6 | [e-server.md](e-server.md) | 服务器道 + 桌面道 | Codex high |
| F | 持久化稳定性 F1–F7 | [f-stability.md](f-stability.md) | 服务器道 + 桌面道 | Codex high |
| G | 手机网页（Chromium 手机视口） | [g-mobile.md](g-mobile.md) | 服务器道 | Codex high |
| H | 回归与兼容 H1–H2 | [h-regression.md](h-regression.md) | 桌面道 | Codex high |

两条道并行：

- **桌面道**：同一时间只有一个开发版 Electron（隔离目录，CDP 9229/9230）。顺序 0 → A → B → C → D → E/F 里要桌面端的部分 → H。
- **服务器道**：只用 ssh 和本机 Playwright，不碰本机 Electron。顺序 E 的服务器部分 → G → F 的服务器部分（长跑一直开着）。

## 验收与修复的流程

1. 每个包派一个新的 Codex（`hc run --bg`，`gpt-6.1-sol`，验收用 high），读 `AGENTS.md`、本 README、自己的清单和对应调查报告，逐项跑，报告写到 `tmp/acceptance/reports/<包>.md`，截图放 `tmp/acceptance/shots/<包>/`。验收 Codex 不改源码。
2. 每项结果只有四种：通过、失败、已知（tech-debt 里有）、未覆盖（写明原因）。失败要写复现步骤、证据（截图、日志、磁盘文件）和怀疑的位置。UI 样式问题单独列「UI 待用户审」。
3. 主会话分诊。修复派新的 Codex（xhigh），一次一个 bug：先写能复现的测试，再做最小修改，跑相关包的测试和类型检查，不提交。主会话审 diff；不合格打回，两次修不好才由主会话接手。
4. 复验：由验收 Codex（或新开一个 high）只复验这一项和受影响的相邻项。过了由主会话提交一个 commit，`git add` 只加这次修改的文件。
5. Codex 用不了（代理、额度、卡死超过 20 分钟）就换 Sonnet 子智能体；尽量不用 Opus。

## 风险

- 开发版和本仓库的其他会话共用同一个 checkout：提交只加自己的文件，不碰未跟踪的 `docs/design-docs/多智能体协作/space-settings-workdir-demo.html`。
- 修复会触发开发版热重载：修复和复验在包与包之间做，不在某个包跑到一半时改代码。
- 开发版继承代理变量：启动 Electron 前 `unset https_proxy http_proxy all_proxy`；Codex 自己和 ssh、pnpm 联网时要带代理。
- 服务器上的 DeepSeek key 经标准输入传入，验完 EV2 停服务、删 key；EV 的长跑结束后同样处理。
- 真实数据副本的 `workspaces.json` 指向真实项目：H2 先把工作区改到临时目录。

## 进度记录

- [x] 2026-12-04 调查 r1–r7 完成，计划写好。
- [x] 包 0 基线（2026-12-04）。
- [x] 桌面道 A、B、C、D、H1、H2 完成；E/F 桌面部分只做了 E5、F7（E2–E4、F4–F6 被钥匙串授权窗挡住，等用户）。
- [x] 服务器道 E、G、F 完成；EV 长跑约 4 小时后因 DeepSeek 余额用完停止（2026-12-05 03:10），两台服务器已停服务、删 key。
- [x] 修复 10 个 bug，每个一个提交（66eb0681…78b8b86f），都经过复验；只有 ef6c17a6 因额度只做了自动化复验。
- [x] 早上交给用户的总结：`tmp/acceptance/summary.md`（2026-12-05 03:45）。
- [x] 2026-12-05 白天：用户充值、点钥匙串允许后补完 E2–E4、F4–F6（recheck-6），DeepSeek 真实复验 recheck-4/5 通过。
- [x] 修复 diff 计数（36fb184e）、日期相关测试（7b92fa7f）；UI 5 项用户按 demo 建议批准并实现（09db2d5f、cf30ae10、e3e2d969、45841d89、2674191b）。
- [x] recheck-6 新发现远端待审批断网重连 / 重开后丢命令和理由、思考计时退回：25b6336b、47ff610e，真实 Electron + EV2 复验通过。
- [x] D8 两项按建议：上下文提醒只在相关时出现（69f9f386，真实复验通过）；无 utility 时回放判定退主模型实测通过。
- [x] EV2 停服务（agent + web）、删 key、撤销全部 15 个设备。
- [ ] 用户：飞书、iPhone、打包版；桌面心跳（暂不做）。

## 决策记录

- 2026-12-04：用户定全部用 DeepSeek；飞书用户亲手测，GitHub、邮件以后再说；服务器随便用；UI 问题只记不修；修复就在当前分支，一个 bug 一个 commit；Codex 用不了换 Sonnet，尽量不用 Opus。
- 2026-12-04：打包版「构建并更新」会替换用户日常的应用，今晚不做，交给用户决定。
- 2026-12-05：D3a 标题是口令的变形，抓到实发提示词就是覆盖文本，判代码已修、变形是 DeepSeek 输出。
- 2026-12-05：DeepSeek 余额用完后不换其他模型（用户定了全部用 DeepSeek），要模型的验收停在这里。
- 2026-12-05：UI 待审 5 项用户看 demo（tmp/acceptance/ui-review-demo.html）后全部按建议列实现，其中本机会话右栏也显示「子 Agent」「后台任务」，改了原规范的排除。
- 2026-12-05：F4「半开最多 20 秒发现」是计划写错：服务端每 20 秒 ping、超过 60 秒无 pong 才断，桌面没有自己的心跳；不算 bug，桌面心跳作为设计问题交给用户。
- 2026-12-05：「Denied delete」保持英文不改：聊天区工具行按规范统一用英文动词（Ran / Read / Edit / Denied / Failed）。
- 2026-12-04：「我的 Agent」只在迁移时生成，隔离目录启动前先放一份非空并已提交的 `harness/repo/harness.yml`（见 00-setup）；真实数据副本（H2）顺带验迁移。

## 执行模式

编排模式的变体：用户睡觉，主会话派 Codex 验收和修复、审 diff、提交。
