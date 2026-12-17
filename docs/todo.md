# 待办

## 评估 V3（2027 年 1 月做）

评估模块单独拿出来，专门用一个月优化它。2026 年 12 月只搭框架，见[评估 V2](design-docs/自进化的方案设计/评估-V2-框架.md)；到时候要谈的事列在它的第 10 节。

- [ ] **评估 V3。** 单独讨论，单独写文档，单独做。数据集先自己建，怎么建到时候再谈。
- [ ] **默认题集的花费。** 默认题集带公开题 `terminal-bench-sample@2.0` 时，一次评估很贵：读文件 Agent 的一次评估 26 个试次约 8800 万 token，其中 `regex-log` 占 52%、`chess-best-move` 占 22%，Agent 自己的 3 道题合计约 0.1%；DeepSeek 一轮验收就花了 17 元。待定的做法：按题限 token 或时间；默认是否带公开题。
- [ ] **评估中的修改没有取消入口。** 自进化页的「处理中」和后台任务里都不能取消一次评估，只能中断 Harbor 进程。评估 V3 时一起加。
- [ ] **评估用的 Linux 命令行包要重打。** 评估容器用的包在 `artifacts/agent-cli-managed/linux-{arm64,x64}/`，`plugin-manager` 改过之后和源码不一致；下次真跑评估前先重打。
- [ ] **评估测试机。** 在用户自己的服务器上跑评估，2026-12-17 用户定下先不做。

## Harness 自我改进第四版要亲手看的事项

第四版已实现，验收报告 56 项里 49 项通过。下面是验收没覆盖到、要用户自己看的几项。设计见 [V4-01](design-docs/自进化的方案设计/V4-01-自我改进-总纲.md)、[V4-02](design-docs/自进化的方案设计/V4-02-自我改进-修改检查与上线.md)、[V4-03](design-docs/自进化的方案设计/V4-03-自我改进-发现问题.md)、[评估 V2](design-docs/自进化的方案设计/评估-V2-框架.md)。

- [ ] **Modal 云端真跑（5.2、5.3）。** 在设置的「自进化」页连接 Modal 或 Daytona（填真实的 Key），选中后跑一次云端评估：看云端两个版本都跑起来、日志里没有登录值、耗时和账单。
  - [ ] 在「设置 → 自进化」里，用真实的 Key 把 Modal 和 Daytona 各连接一次：看到「已连接」，卡片上显示遮盖后的 Key，点「管理」里的「断开服务」能断开。
  - [ ] 从访达启动打包版（不是从终端），在「设置 → 自进化」点「安装 Harbor」，装好后用 Modal 连接一次。
  - [ ] Windows、Linux 上真装一次 Harbor（清单只在 macOS arm64 装过）。
- [ ] **应用自装 Harbor 的验收（交给 Codex）。** 设计见 [V2-03 第 3.7 节](design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md)。开发版主目录是 `~/.actspace-dev`，只在那里真装，不动 `~/.actspace` 和 `~/.local/share/uv/tools/harbor`；下载走代理时只在这次的 shell 里 export。前提：先跑 `pnpm evaluation:fetch-uv`；在没有 `http_proxy`、`https_proxy` 的 shell 里启动 dev（否则坏代理会被环境变量掩盖）；界面用 CDP（`ACTSPACE_INSPECT_MAIN=9229`，端口 9230）或 agent-desktop 操作。开始前记下 `uv tool list` 和 `ls ~/.actspace-dev/runtime`。第 1 项已通过，其余 14 项没做。
  - [x] 1. Host 的环境变量 `ACTSPACE_UV_PATH` 指向仓库 `dist/evaluation/uv/darwin-arm64/uv`（`ps eww <Host pid>` 查）。
  - [ ] 2. `runtime/harbor` 不存在时打开「设置 → 自进化」：Harbor 行显示「安装」，Modal、Daytona 的「连接」不可用。
  - [ ] 3. 高级设置里代理填 `ftp://x` 点安装：红字「代理地址要以 http:// 或 https:// 开头。」，不开始安装。
  - [ ] 4. 代理改成 `http://127.0.0.1:1` 点安装：先「正在安装…」，失败后显示「安装失败：」加一行可读原因，按钮变「重新安装」，`runtime/harbor/<摘要>` 已删掉。
  - [ ] 5. 代理改成真实可用的代理点重新安装，记下耗时：显示「已安装 0.20.0」；`runtime/harbor/<摘要>/bin/harbor --version` 输出 0.20.0；`runtime/harbor/python/` 存在；「连接」变可用。冒烟时约 14 秒、379 MB。
  - [ ] 6. 安装进行中再点一次安装：底部提示「Harbor 还在安装，稍后再试。」，只有一个 uv 进程。
  - [ ] 7. Modal 填假 Token（`ak-FAKE`、`as-FAKE`）连接：不出现「正在安装」，直接「正在验证 Token…」，然后「Modal 没有接受这个 Token。」
  - [ ] 8. Daytona 用假 Key 连接，再试 API 地址填 `ftp://x`：一次被拒，一次是格式错误的那句话。
  - [ ] 9. 本机 Docker 卡片：状态照旧，能选中，显示「已保存」。
  - [ ] 10. `uv tool list` 和开始前一样，用户自己的 Harbor 没被动过。
  - [ ] 11. 退出 dev 再启动：仍是「已安装 0.20.0」，不重装。
  - [ ] 12. 把 `runtime/harbor/<摘要>` 改名成 `runtime/harbor/0000000000000000`（`actspace-ready.json` 里的 digest 也改成这个）后重开设置页：显示「更新」；点更新装好后旧目录被删。
  - [ ] 13. 把 `ACTSPACE_UV_PATH` 指向不存在的文件、同时临时改名 `dist/evaluation/uv` 后启动 dev：已装好的 Harbor 仍显示「已安装」；删掉 `runtime/harbor` 后显示「不可用」且没有按钮。做完改回来，并按第 5 项把 Harbor 重新装回去。
  - [ ] 14. 在日志和 `secrets.json` 里搜 `FAKE`：0 处。
  - [ ] 15. 退出 dev 后没有残留的 uv、python、harbor 进程。
- [ ] **换更强的模型复验分派（2.3）。** 验收时默认模型 DeepSeek-V4.1-Flash 自己读完了会话，没有把会话分给子 Agent。换更强的模型，复验工程师把会话分给子 Agent、子 Agent 交回原话、工程师回查。
- [ ] **工程师查没跑过对话的 Agent 的文字（2.4）。** 找一个有历史、当天没跑过普通对话的 Agent，让工程师查它，核对 `harness_inspect` 的 `context` 返回的是它的实际文字。
- [ ] **工程师主动放弃一条修改（3.4c）。** 让工程师放弃一条处在编辑中的修改，看放弃原因进改进历史、`refs/archive/` 里有收尾提交。验收时工程师的运行记录只读，发不了放弃指令。
- [ ] **打包后的 Electron 和正式版。** 验收只用开发版数据目录，打包版和正式版没有验。
- [ ] **自进化页在真实数据下看一遍。** 看「需要更新」「生效失败」的行（只有拒绝，没有批准），拒绝时带理由，历史里显示理由。

## Harness 自进化 V3（上下文自进化）的验收（周六统一做）

分支 `actspace-agent-harness-self-improve-v3`（本地，未推送）。设计见 [V3-01](design-docs/自进化的方案设计/V3-01-上下文自进化-总览.md)、[V3-02](design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)、[V3-03](design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md)，验收步骤见 [执行计划](exec-plans/active/20261202-harness-self-improve-v3/h-acceptance.md)。第 1–16 项（自动检查、命令行真实模型、Docker 回放）已由 Sonnet/Codex 跑过；2026-12-03 Codex 又在开发版桌面端跑了第 17–20 项和第 10、11 项，除了自进化页的真实回放（当时 Docker 没开）都通过。结果在 worktree 的 `tmp/reports/v3-acceptance*.md`、`tmp/reports/v3-electron.md`，截图在 `tmp/v3-electron/`。下面是留给用户亲手看的。

- [ ] **桌面端实机。** 会话里让 Agent 给 `read_file` 的说明追加一句：审批卡写出「追加文本 tool/read_file/description」，展开是文本对比；批准后下一轮，上下文面板里这条说明标出包名和「追加」。
- [ ] **自进化页。** 待审核和历史里有改动种类胶囊；修改详情有上下文改动一组（展开是 diff）和单独的「回放」标签；运行卡片里有常驻用量和提醒。**先打开 Docker**：真实回放这次没跑到，要让工程师做一次带 `replay` 的被动修改，看回放标签里的三选一结论和轨迹。
- [ ] **审批卡的两处修正。** 右侧面板打开、主区变窄时这一行不再文字重叠；只带文本文件的包不再写「改内核插件 context-files」，展开区也没有「没有隔离」那句（有插件代码时照旧显示）。这是验收后主会话定的改法，觉得不对再改。
- [ ] **设置页。** 插件包行写出改了几个文本条目、带了几个 Skill；Skill 来源里有「包」。
- [ ] **覆盖过期。** 给 `~/.actspace/AGENTS.md` 写一个覆盖，生效后改这个文件，下一轮覆盖停用、原文生效，自进化页显示提醒。
- [ ] **命令行没覆盖的两处。** 新会话的标题请求用覆盖后的 `prompt/session-title`；工具输出超长时截断提示用覆盖后的文本。
- [ ] **两个待定的小决定。** Harness 仓库的提交信息里会带「上下文提醒：…」行，留还是去；没有 utility 模型时回放判定现在记「未能判定」，要不要改成用 default 模型判定。
- [ ] **验收后的收尾。** 写 history，删执行计划目录和 `exec-plans/README.md` 里那一行，删演示稿 `design-docs/frontend/harness-v3-context-demo.html`，提 PR。

## 种子 Agent 与「手」V1 剩下的验收（2026-12-02 晚上做）

V1 已经在 Docker arm64 容器和用户的 x64 云服务器（ssh 别名 `EV`）上验收通过，下面三项还没做。设计见 [种子 Agent 与「手」](design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)，验收步骤见 [执行计划](exec-plans/active/20261201-core-agent-seed-and-hand/acceptance.md)。

- [ ] **公网 IP 直连。** 在云安全组放行 TCP 4317（最好只放行自己的 IP），服务器上 `systemctl --user enable --now actspace-agent`，用 `actspace-agent pair --address <公网IP>` 生成连接码，桌面端直接粘贴连接，不走 SSH 转发。验完按需关掉端口或停服务。
- [ ] **发布到 npm（稳定后再发）。** 开发阶段不发官方 npm，用本机打包、scp 到服务器安装。稳定后：用户给出组织名，`! npm login` 登录一次；`ACTSPACE_NPM_SCOPE=@<组织> pnpm release:agent-cli` 打包后发布三个包，等 npmmirror 同步，在服务器上用文档里的一行命令安装，确认能装上并打印连接码。
- [ ] **验收后的收尾。** 上面两项都过了，删掉执行计划目录 `exec-plans/active/20261201-core-agent-seed-and-hand/` 和它在 `exec-plans/README.md` 的那一行，删掉连接 demo `design-docs/frontend/core-agent-connect-demo.html`，把设计规范的状态改成已发布。

## 手机端 V2 的真机验收（周六统一测）

V2 已合并（PR #133），在测试服务器 EV2 上用 Chromium 手机视口验收通过（33 / 0 / 1）；下面是只能在 iPhone 上做的部分。设计见 [手机端规范](design-docs/frontend/front-web-pwa客户端规范.md)，执行摘要见 [execution-summary](exec-runs/20261202-mobile-web-client/execution-summary.md)。

**准备**（验收后为了安全，EV2 上的服务停了、模型 key 删了）：

```sh
pnpm deploy:dev:agent EV2
pnpm deploy:dev:web EV2
ssh EV2 'systemctl --user enable --now actspace-agent actspace-web-dev'
# 配一个模型才能发指令（key 走标准输入，不要写在命令行里）：
#   actspace-agent model add --provider deepseek --type openai-completions --base-url https://api.deepseek.com --model deepseek-chat --default --key-stdin --restart
ssh EV2 '~/.local/bin/actspace-agent pair --address 43.142.183.224'   # 拿连接码
```

iPhone Safari 打开 `http://43.142.183.224:4318/`：

- [ ] **配对与列表。** 长按「连接码」输入框粘贴连接码（http 下读不了剪贴板，没有「粘贴」按钮），连上后看会话列表，服务器胶囊是绿点。
- [ ] **流式回复。** 底部输入框发一条指令，回复逐步出现，结束后状态「空闲」，过程折叠成「工作了 N 秒」。
- [ ] **两种审批。** 权限「自动」下让它 `touch` 一个文件：一次在对话里的卡片上处理，一次回到列表从底部面板处理。按钮好点、不误触。
- [ ] **添加到主屏幕。** 从主屏幕打开，仍记得服务器、自动连上并显示列表（http 下没有 Service Worker，离线打不开是预期内的）。
- [ ] **横竖屏和键盘。** 横竖屏各看一眼，没有横向滚动；键盘弹出时输入框不被遮挡。
- [ ] **深色模式**（可选）。设置 → 外观 → 深色，走一遍列表、会话、审批面板。
- [ ] **用完停服务。** `ssh EV2 'systemctl --user disable --now actspace-agent actspace-web-dev'`，并删掉 `~/.actspace/env` 里的 key 行：这是公网明文 ws。
- [ ] **验收后的收尾。** 删掉执行计划目录 `exec-plans/active/20261202-mobile-web-client/` 和它在 `exec-plans/README.md` 的那一行、执行记录 `exec-runs/20261202-mobile-web-client/`、三份 demo `design-docs/frontend/mobile-{client,approval,multi-server}-demo.html`；规范状态去掉「iPhone 真机待验」；`exec-plans/tech-debt-tracker.md`「没有实机验证记录的功能」里手机端 V2 那一行删掉。

EV2 的 4317 已经放行，V1 的「公网 IP 直连」也可以同一天在 EV2 上做。
