# 待办

这里只放等用户亲手做的事：真机验收、要拍板的决定、要用户账号才能做的发布。做完一项就删掉那一行；整节做完删掉整节。已经合并的功能不在这里重复写状态，状态看设计文档和 `docs/histories/`。

## v0.2.0 正式版

`v0.2.0-rc.1` 已在 2026-12-18 公开为 Pre-release（Windows 正式支持，PR #158）。做过什么见 `docs/histories/2026-12/20261214-2208-windows-compatibility.md`，没覆盖到的项在[技术债「Windows 桌面体验」](exec-plans/tech-debt-tracker.md#windows-桌面体验)。

- [ ] **发正式版。** 候选版试用没问题后，在一个 PR 里把 `apps/desktop/package.json` 的版本改成 `0.2.0`、更新发布说明，合入后由 `release.yml` 自动打 `v0.2.0` 并公开为 Latest（步骤见 [CICD](CICD.md)「合并后自动发布」）。不要改名复用候选包。发完确认四档产物（macOS arm64、x64，Linux x64，Windows x64）、更新清单和校验和能下载。
- [ ] **把「CI 汇总」设成 `main` 的必需检查。** 要仓库管理权限，和已有的「仓库基础检查」一起设。

## 服务边界 V1–V3 要拍板的事

实现已合入 `main`（PR #153）。下面是夜间执行时编排者先批准、留给用户确认的决定。计划和执行记录已经删除，原文从 git 历史里读（`git show d7be2aaf:docs/exec-runs/20261212-service-boundary-v3/execution-summary.md`，V1、V2 把文件名里的 `v3` 换掉、读 `execution-process.md`）。

V2 服务之间的往来：

- [ ] **新增的 Space 方法。** `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission`；`spaces.markViewed` 用 `viewId`，收据带 `workDir`；删旧代理声明、desk 和用户 `files.place`。
- [ ] **改权限失败时的行为。** 失败时保留已生效项，不发布新默认值；`tool_approval_required` 加可选 `origin`、`preview`。
- [ ] **加入前说明。** 现在不加契约和界面，`userForwarding` 只供预检。说明放在哪里、首次调用前的空面板要不要给输入框，还没定。
- [ ] **窗口修复的范围。** 修复扩到了实时消息、权限控件和借手来源，是否接受。

V3 手：

- [ ] **借用 Bash 的审批预览。** `ApprovalRequest.handCommand`：人工和审批模型看同一条脱敏预览，上限 4096 个 UTF-16 单元；格式识别不能覆盖任意文本。授权范围需要遮盖时只给单次审批。
- [ ] **待提交判断的上限。** 每会话、每配对各 2000 个，全服务 4000 个；`ask` 身份保留 6 小时，没送达的取消会延长占位。
- [ ] **原始参数。** 本人客户端仍收到 `assistant/message` 原始参数，要不要脱敏；借手 glob、grep 要不要回传脱敏表达式。
- [ ] **公共层脱敏也作用在本机。** 本机工具结果的键、标签和错误路径也被脱敏，是否接受。

2026-12-13 真实验收时编排者定的六条：

- [ ] **工具状态以服务日志为准。** 未派发记 `not-started`，不计执行次数；已派发但没有结果记 `outcome-unknown`，计一次。
- [ ] **借手 Bash 的执行目的。** 用可选字段 `ApprovalRequest.handIntent` 传脱敏、限长后的目的，实时待答和恢复共用，不写进日志。
- [ ] **库的刷新。** `SpaceChange` 加 `library-changed`，交付让库清单变化时服务发通知，打开的库随即重读。
- [ ] **删除实例。** 普通实例没有会话或只有空闲会话时可删；运行、排队或待续的任务会阻止删除；删除后旧会话保留原归属、只读。
- [ ] **Space 的工作目录。** 创建或重置时没指定、又取不到默认工作目录就报错，提示手选。
- [ ] **验证者的推理强度**改成 `high`。

V1：

- [ ] **手工添加的文本模型。** 工具能力未知时仍可选、保留未知，是否接受。

验收里记下的非必改问题登记在[技术债「服务边界 V1–V3 遗留」](exec-plans/tech-debt-tracker.md#服务边界-v1v3-遗留)。

## 外部引擎 Agent 与服务器上的 Agent

- [ ] **外部引擎 Agent 的朗读（E16）。** E1–E15 已通过；让 Claude Code 或 Codex 成员回一段话，点朗读听一遍。设计见[外部引擎 Agent](design-docs/多智能体协作/agent-space-外部引擎Agent.md)。
- [ ] **服务器 Agent 进 Space 的双机流程。** 真实服务器上走一遍：协调 Agent 把工作交给服务器成员、只借用服务器的工具两种模式各一次。自动化只覆盖了本机。设计见[服务器上的 Agent](design-docs/多智能体协作/agent-space-服务器Agent.md)。

## 2026-12-04 整体验收留给用户的

那次整体验收（A–G 七组）已做完，发现的问题当周修完。留给用户的四项：

- [ ] **飞书。** 在飞书开放平台建企业自建应用：开「机器人」，权限开 `im:message.p2p_msg:readonly`、`im:message.group_at_msg:readonly`、`im:message:send_as_bot`，事件订阅选「长连接」并添加 `im.message.receive_v1`，发布后记下 App ID 和 App Secret；在 ActSpace 的「设置 › 渠道」接入并选默认 Space（设计见 [Space V1-07 渠道](design-docs/多智能体协作/agent-space-V1-07-渠道.md)）。要看四件事：单聊能收到并带外部来源标记；群里 @ 机器人能收到、不 @ 收不到；协调者回复后飞书里能看到，关掉「允许回复」后回不去；设了过滤后别的会话、别的人发的进不来。
- [ ] **iPhone。** 见下面「手机端 V2 的真机验收」。
- [ ] **打包版「构建并更新」。** 它会替换日常用的应用，验收时没做，由用户决定什么时候做。
- [ ] **桌面端是否需要自己的心跳**。服务端每 20 秒发 ping，另每 20 秒检查一次，距离上次 pong 超过 60 秒才断开。检测有轮询间隔，60 秒不是最长等待时间。桌面端暂不另发心跳，保留决策入口。见[连接处理](../packages/host/agent-host/src/server.ts)。

## 评估 V3（2027 年 1 月做）

评估模块单独拿出来，专门用一个月优化它。2026 年 12 月只搭框架，见[评估 V2](design-docs/自进化的方案设计/评估-V2-框架.md)；到时候要谈的事列在它的第 10 节。

- [ ] **评估 V3。** 单独讨论，单独写文档，单独做。数据集先自己建，怎么建到时候再谈。
- [ ] **默认题集的花费。** 默认题集带公开题 `terminal-bench-sample@2.0` 时，一次评估很贵：读文件 Agent 的一次评估 26 个试次约 8800 万 token，其中 `regex-log` 占 52%、`chess-best-move` 占 22%，Agent 自己的 3 道题合计约 0.1%；DeepSeek 一轮验收就花了 17 元。待定的做法：按题限 token 或时间；默认是否带公开题。
- [ ] **评估中的修改没有取消入口。** 自进化页的「处理中」和后台任务里都不能取消一次评估，只能中断 Harbor 进程。评估 V3 时一起加。
- [ ] **评估用的 Linux 命令行包要重打。** 评估容器用的包在 `artifacts/agent-cli-managed/linux-{arm64,x64}/`，`plugin-manager` 改过之后和源码不一致；下次真跑评估前先重打。
- [ ] **评估在真实环境里没验过的事。** 命令行在没有 nono 的 Linux 容器里真实运行工具；候选的插件代码只靠产物目录能不能启动，会不会还需要命令行包自己的依赖；用实际发布包逐个核对容器架构、依赖和启动结果；桌面端选出的组合在命令行的 Host 里启动时 Host 契约摘要不同，兼容性由 `validateCandidate` 判断；有题目失败时 Harbor 的退出码。协议见 [V2-02](design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md)。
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

## Harness 自进化 V3（上下文自进化）要亲手看的事项

第三版已合入 `main`（PR #135、#136）。设计见 [V3-01](design-docs/自进化的方案设计/V3-01-上下文自进化-总览.md)、[V3-02](design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)、[V3-03](design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md)。自动检查、命令行真实模型、Docker 回放和开发版桌面端的验收都跑过，除了自进化页的真实回放（当时 Docker 没开）都通过。下面是留给用户亲手看的。

- [ ] **桌面端实机。** 会话里让 Agent 给 `read_file` 的说明追加一句：审批卡写出「追加文本 tool/read_file/description」，展开是文本对比；批准后下一轮，上下文面板里这条说明标出包名和「追加」。
- [ ] **自进化页。** 待审核和历史里有改动种类胶囊；修改详情有上下文改动一组（展开是 diff）和单独的「回放」标签；运行卡片里有常驻用量和提醒。**先打开 Docker**：真实回放这次没跑到，要让工程师做一次带 `replay` 的被动修改，看回放标签里的三选一结论和轨迹。
- [ ] **审批卡的两处修正。** 右侧面板打开、主区变窄时这一行不再文字重叠；只带文本文件的包不再写「改内核插件 context-files」，展开区也没有「没有隔离」那句（有插件代码时照旧显示）。这是验收后主会话定的改法，觉得不对再改。
- [ ] **设置页。** 插件包行写出改了几个文本条目、带了几个 Skill；Skill 来源里有「包」。
- [ ] **覆盖过期。** 给 `~/.actspace/AGENTS.md` 写一个覆盖，生效后改这个文件，下一轮覆盖停用、原文生效，自进化页显示提醒。
- [ ] **回归验证点。** 从只有 `context/tool/read_file/description.md` 的插件包开始，核对提交到生效的完整流程，不能用静态文档检查代替：`patch.yml` 没有插件操作时检查、构建、批准和启动加载是否仍覆盖只有文本的包；「上下文文件」插件的配置变了能不能按「空闲后」原地重新加载；`harness_inspect` 在没有会话时能不能列出全部工具说明；引擎改了工具说明后有没有地方拿它和 `definitionDigest` 比对（权限、执行校验、远程的「手」）；`executionDigest` 有没有把上下文文件算进去；Skill 的 `SKILL.md` 开头多一行 `base` 时解析会不会报错；命令行在评估容器里能不能读到全局规则和全局 Skill；回放题没有判分器时 Harbor 能不能跑完并留下轨迹。
- [ ] **命令行没覆盖的两处。** 新会话的标题请求用覆盖后的 `prompt/session-title`；工具输出超长时截断提示用覆盖后的文本。

## 种子 Agent 与「手」

V1 已合入 `main`（PR #132），在 Docker arm64 容器和 x64 云服务器上验收通过；公网 IP 直连后来在测试服务器上走通（2026-12-07）。设计见 [种子 Agent 与「手」](design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)。只剩一项：

- [ ] **发布到 npm（稳定后再发）。** 开发期先在本机打包，传到目标服务器安装。确认组织名后用 `ACTSPACE_NPM_SCOPE` 指定 npm scope。`pnpm release:agent-cli` 只在 `dist/agent-cli-release/` 生成主包及 Linux x64、arm64 两个平台包的归档。正式发布需另行授权和执行。确认镜像同步后，再验证公开安装命令能否安装并打印连接码。

## 手机端 V2 的真机验收

V2 首次验收（PR #133）在 Chromium 手机视口通过 33 项，未覆盖 1 项。后续浏览器回归见[手机端清单](FRONTEND_VERIFICATION.md#web-手机端回归清单)。下面的真机检查仍需单独记录。设计见[手机端规范](design-docs/frontend/front-web-pwa客户端规范.md)。

**准备**

先确认测试服务器的网页、Agent 和模型可用。用独立浏览器配置，在服务器上运行 `actspace-agent pair` 生成临时连接码，记下本次测试新增的设备。已有服务无需重装，部署和配置见[Host 指南](design-docs/agent-plugin-runtime/agent-host-guide.md)。普通 HTTP 和 WS 未加密，只在可信网络下使用。

iPhone Safari 打开测试服务器的网页，记录系统和浏览器版本。Android Chrome 的快捷方式和软键盘行为另记。

- [ ] **配对与列表。** 长按「连接码」输入框粘贴连接码（http 下读不了剪贴板，没有「粘贴」按钮），连上后看会话列表，服务器胶囊是绿点。
- [ ] **流式回复。** 底部输入框发一条指令，回复逐步出现，结束后状态「空闲」，过程折叠成「工作了 N 秒」。
- [ ] **两种审批。** 权限「自动」下让它 `touch` 一个文件：一次在对话里的卡片上处理，一次回到列表从底部面板处理。按钮好点、不误触。
- [ ] **添加到主屏幕。** 从主屏幕打开，仍记得服务器、自动连上并显示列表（http 下没有 Service Worker，离线打不开是预期内的）。
- [ ] **横竖屏和键盘。** 横竖屏各看一眼，没有横向滚动；键盘弹出时输入框不被遮挡。
- [ ] **深色模式**（可选）。设置 → 外观 → 深色，走一遍列表、会话、审批面板。
- [ ] **清理测试数据。** 归档本次临时会话，用 `actspace-agent devices` 核对设备，再用 `actspace-agent revoke` 撤销本次临时配对。保留原有设备、服务和模型。
- [ ] **验收后的收尾。** [Web / PWA 规范](design-docs/frontend/front-web-pwa客户端规范.md)的状态去掉「iPhone 真机待验」；`exec-plans/tech-debt-tracker.md`「没有实机验证记录的功能」里手机端 V2 那一行删掉。
