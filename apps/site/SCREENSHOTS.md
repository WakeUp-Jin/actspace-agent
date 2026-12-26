# 官网与文档截图清单

## 首页现在用哪几张（2026-12-21）

首页只用下面这些真实界面截图，都不再标注聚焦区域（以前的 `rect` 已随旧首页删掉，换图后不用再量）：

| 区块 | 页签 → 文件 |
| --- | --- |
| 用 Space 协调多个 Agent | Agent 名册 `home/agent-roster.png`、Space `home/space-team.png`、看板 `home/space-board.png`、外部消息 `home/space-inbound.png`、服务器 `home/agent-servers.png` 叠 `home/phone-approval.png` |
| 每一步都可观测 | 上下文 `home/context-panel.png`、执行轨迹 `home/trajectory.png`、压缩 `home/compaction.png`、子 Agent `docs/subagent-running.png`、后台任务 `home/background-tasks.png`、加工具 `home/plugin-edit.png`、Harness 统计 `home/harness-stats.png`、用量 `docs/usage.png` |

2026-12-21 新拍的七张。前六张来自桌面端渲染进程的浏览器 mock（示例数据），Linux 上用 puppeteer-core 拍，DPR3，先点「收起会话侧栏」，移除底部提示条（`[role=status].fixed`）；裁切框是 CSS 像素的 `[左, 上, 宽, 高]`。侧栏收起的状态存在 localStorage 里，同一个浏览器连着拍几张时每张用新的 browser context，不然后面几张找不到要点的会话；窄视口下侧栏自动隐藏，所以先在 1180 宽选好会话，再把视口改窄。

| 文件 | 场景与参数 |
| --- | --- |
| `home/space-board.png` | `mock=space`，localStorage `actspace.workbench.layout.v1` 设 `rightWidth: 460`；1180×800 下点「结算页改版」、收起侧栏、点右栏「看板」，再把视口改成 980×800，裁 `[0, 0, 980, 640]` |
| `home/space-inbound.png` | `mock=space`，1180×800 下点「结算页改版」、收起侧栏、点「关闭面板」收起右栏，视口改成 900×800，把「支付方式模块里的 hook 命名」那一条滚到中间，裁 `[0, 0, 900, 610]`。带着右栏拍时对话里的来信只占半张图，缩到首页上看不清 |
| `home/compaction.png` | `mock=compaction`，拍之前在 localStorage 写 `actspace.appearance.v1` = `{"spriteMode":true}`（设置 › 外观 › 精灵模式，默认关），并且不要开「减少动态效果」；1180×800 下点会话「压缩进行中」、收起侧栏，视口改成 860×600，等 6 秒让精灵把旧消息推成一条，裁 `[0, 56, 860, 500]`（顶栏不要，示例会话的名字就叫「压缩进行中」）。第一版拍的是执行轨迹里的压缩记录，放在「执行轨迹」页签旁边看起来是同一张图，当天换成了消息流里的画面 |
| `home/background-tasks.png` | `mock=background-tasks`，localStorage `actspace.workbench.layout.v1` 设 `rightWidth: 360`；1180×800 下收起侧栏、点「打开面板」、点右栏的「后台任务」，视口改成 980×820，点任务「运行全量测试」看详情；拍之前把页面上所有滚动容器的 `scrollTop` 归零（对话会自动滚到底，顶上吸附的提问会盖住内容），裁 `[0, 0, 980, 640]` |
| `home/plugin-edit.png` | `mock=plugin-edit`，1180×960 下点「日期相差天数工具」、收起侧栏，视口改成 900×960，点「查看改动」、展开 `plugin.ts`，裁 `[0, 0, 900, 740]`。视口矮了页面会滚，吸附的提问会盖住卡片标题 |
| `home/harness-stats.png` | `mock=harness-stats`，1180×800，不收侧栏，裁 `[226, 0, 954, 700]`（只要右边内容区） |

`home/phone-approval.png` 是手机网页端的真实画面，不是 mock：390×844、DPR3，会话列表上弹出「另一个会话在等你审批」。网页端要连真实的 Host，模拟模型的回复是一句占位英文，所以这张是这样拍的：

1. 本机起一个 Host（`actspace host serve --config <配置文件>`，不带 `--mock`；单独的数据目录和端口，`hostName` 写「开发机 devbox」，工作区是一个只有几个迁移文件的示例目录 `acme-web`），模型连接指到本机的一个假模型服务。
2. 假模型服务是个几十行的 Node 脚本，实现 OpenAI chat-completions 的流式接口，按用户消息里的关键词回固定的内容：两个会话直接回一段中文，第三个会话回一次 `bash` 工具调用（`pnpm db:migrate --env staging`）。取用户消息时要跳过以 `<runtime_context` 开头的那些；起标题的请求不带工具，回一句标题。
3. 起网页端（`pnpm --filter @actspace/web dev`），手机视口下填 Host 地址和配对码连上，依次发三条消息建出三个会话，第三个停在等审批；回到会话列表就是这张图。

画面里「Bash 没有可用的隔离环境」那一行是拍图的机器上没有沙箱时的真实提示。脚本没有进仓库，要重拍按上面三步重写。

`home/approval.png`（审批卡和权限菜单）在 2026-12-21 随「审批」页签一起删了，图在 git 历史里；`docs/tool-approval.png` 是以前从它裁出的审批卡，要重拍先按下文 2026-10-17 一节的参数拍出原图再裁。

`docs/subagent-running.png` 在 2026-12-20 重拍（旧图露出本机路径，放到首页不合适）：`mock=subagent-trajectory`，1180×632 视口、DPR2，收起会话侧栏，点「打开面板」再点「子 Agent」，移除底部提示条，不裁切。

`docs/bash-complete.png`（原编号 19）在 2026-12-20 补上：`mock=background-tasks`，1180×800 视口、DPR2，收起会话侧栏，点开分隔线上的「后台任务 · Bash: 运行全量测试 · 已完成」，把「测试和调研都放到后台了」那一段滚到视口中间（顶上吸附的提问就不会压到画面），移除底部提示条，只裁从分隔线到「全量测试通过」这一段（消息栏左右各留 28px）。

首屏的插件舞台和「Harness 自进化的流程」的那块面板是按真实界面画的 HTML，不是截图。`home/evolution-list.png`、`home/evolution-detail.png` 现在只有文档在用。各张的拍法见下面两节。

## 2026-12-19 首页 V7 与新文档

新功能的截图同样来自桌面端渲染进程的浏览器 mock（示例数据），在 Linux 上用 puppeteer-core 拍，字体别名同下文 `home/approval.png` 一行（`PingFang SC` → `Noto Sans CJK SC`、`-apple-system` → `Inter`）。每张都是 DPR3，拍之前用「收起会话侧栏」按钮收起侧栏，并移除页面底部的提示条（`[role=status].fixed`，mock 里固定有一条插件加载失败的提示）。

| 文件 | 场景与参数 | 用在哪 |
| --- | --- | --- |
| `home/evolution-list.png` | `mock=harness-evolution`，1180×800 视口，裁 `[150, 44, 880, 740]` | 文档 Harness 自进化 |
| `home/evolution-detail.png` | 同上，点开「bash 输出太长时，只留开头和结尾」，裁 `[150, 44, 880, 650]` | 文档 Harness 自进化 |
| `home/agent-roster.png` | `mock=space`，点侧栏「Agent 名册」，1180×800 视口，裁 `[40, 44, 1100, 640]` | 首页「用 Space 协调多个 Agent」、文档 Agent 名册 |
| `home/space-team.png` | `mock=space`，点侧栏「结算页改版」，1180×800 视口，裁 `[0, 0, 1180, 700]` | 首页「用 Space 协调多个 Agent」、文档 Space |
| `home/agent-servers.png` | `mock=hands&view=settings`，1180×800 视口，裁 `[346, 14, 704, 390]` | 首页「用 Space 协调多个 Agent」（宽高比写在 `home.css` 的 `.tab-stage.has-phone` 里，重拍换了比例要改）、文档 服务器上的 Agent 与「手」 |

裁切框是 CSS 像素的 `[左, 上, 宽, 高]`。

`home/space.png`（2026-10 的前端演示界面「支付链路提速」，画面里还是 Actor）已删除：首页的 Space 块用的是按 Space V1 重拍的 `home/space-team.png`，引用旧图的 site-v6 原型也删了。旧图在 git 历史里。

## 2026-10-17 官网 V4

首页功能块的截图在 `src/assets/screenshots/home/`，全部来自桌面端渲染进程的浏览器 mock（示例数据，没有本机路径和私人会话名）。重拍方法：

1. `pnpm --filter @actspace/desktop dev:renderer`，打开 `http://127.0.0.1:5173/?mock=<场景>`。
2. 用 Chrome DevTools 协议设视口与 DPR，截图后用 sharp 裁切。侧栏用「收起会话侧栏」按钮收起；窄视口下侧栏会自动隐藏，要先点一次「会话侧栏」按钮。

| 文件 | 场景与参数 |
| --- | --- |
| `home/trajectory.png` | `mock=long-session&trajectoryFixture=complete`，点「查看执行轨迹」，940×760、DPR3、侧栏收起；`docs/trajectory-inspector.png` 是同一张 |
| `home/approval.png`（已删，`docs/tool-approval.png` 的原图） | `mock=approval-prefix`，760×470、DPR3（该宽度下侧栏自动隐藏），用 pointer 事件打开「会话权限模式」菜单。2026-11-10 在 Linux 上用 puppeteer-core 重拍：审批卡底栏的「真实环境」文字已改成执行环境图标，权限菜单多了「替我审批」；Linux 上要先用 fontconfig 把 `PingFang SC` → `Noto Sans CJK SC`、`-apple-system` → `Inter` 别名，否则字体和其他几张 macOS 截图对不上 |
| `home/context-panel.png` | `mock=long-session`，localStorage `actspace.workbench.layout.v1` 设 `rightWidth: 440`，1440×1400 视口（矮了统计格会挤），折叠工具与会话内容分组，只裁右侧面板列；`docs/context-panel.png` 是它切成左右两栏 |
| `docs/workspace-overview.png` | `mock=turn-deliverables`，1440×900、DPR2，侧栏展开 |

`home/turn-deliverables.png`（改动与交付块）在 2026-12-19 首页改版时随那一块一起删了，图在 git 历史里。要重拍：`mock=turn-deliverables`，820×2000 CSS、DPR3、侧栏收起，从第二轮用户消息裁到第三轮用量胶囊下方。

浏览器 mock 里发送消息不经过消息队列，排队与「插入」画面拍不出来，所以首页没有消息队列块。

`docs/context-popup.png` 顶部露出的上一条消息残字已抹平。仍是旧界面、建议重拍的：

| 文件 | 原因 |
| --- | --- |
| `context-detail.png` / `docs/context-detail.png` | 格式测试会话；文档已改用 `docs/context-panel.png`，这张不再被引用 |
| `review-workspace.png` | 侧栏仍是旧版（New Agent / Lab / Kairos）；首页已不用 |
| `context-and-approval.png` | 画面里露出本机路径或私人会话名 |
| `home/space-team.png` | 2026-12-26 Space 右栏多了第六个标签「指令」，图里还是五个；首页和文档 Space 在用，拍法见上文 2026-12-19 一节 |

## 当前进度（2026-09-19）

**还需补 1 张：30 浏览器任务。**（19 Bash 结果已在 2026-12-20 用渲染进程 mock 补上，见本文开头。）原编号保留，交图时无需重编号。已接入19种画面（17和21来自同一张新原图），3项合并，12项改用文字说明。

30 没有对应的 mock 场景，要接上真实的 Chrome 扩展跑一次网页任务才能拍。补上之前，文档「Browser Use」里不放占位框，只用文字说明。

新21已裁成文件预览和审批两张局部图，原图保留。11同时展示模型选择与思考档位，正文只放一次；25已有输入、输出和缓存统计，删除重复明细占位。04 Review 已接入，首页首屏及六组功能展示图片齐全。

## 待补图片（1张）

04 Review、20终端和27图片附件已接入，不用重拍。

| 编号 | 文件名 | 截什么 |
| --- | --- | --- |
| 30 | `30-browser-task.png` | 在公开示例网页完成一次真实读取；保留浏览器工具记录和返回结果 |

18与19合并：一张完成记录同时展示命令、输出与退出状态即可。

## 已接入，勿重复拍摄

| 编号 | 画面 |
| --- | --- |
| 01 | 工作区、会话列表与代码回复 |
| 02 | 上下文面板中的系统提示词、工具和规则分组 |
| 03 | 首页与首次任务：项目探索、读取和命令记录（新全景）；其他文档：原有读取、写入与编辑局部图 |
| 04 | Review 未提交范围、文件列表与新增行差异；首页保留全景，文档裁出右侧面板 |
| 05 | 在输入框选择 ui Skill 并准备任务 |
| 06 | 主会话子任务卡片与右侧运行列表 |
| 07 | 会话时间线、执行记录与选中的用户消息详情 |
| 08 | 输入框上方的上下文占用与分类 |
| 09 | 模型连接列表与连接状态 |
| 10 | 自定义连接表单中的模型推理能力配置入口（尚未填写） |
| 11 | 当前模型及 Thinking、Effort 菜单 |
| 17 | Bash 审批卡片与操作入口（截图中的命令已脱敏） |
| 20 | 终端标签与启动后的 shell 提示符 |
| 21 | 文件页签、Markdown 预览与工作区文件树 |
| 22 | Skills 搜索、安装入口与启用开关 |
| 25 | 最近24小时的请求、Token、费用与缓存统计 |
| 27 | 图片附件缩略图与待发送问题 |
| 35 | 设置导航与通用设置 |

## 合并与取消

| 原编号 | 处理 |
| --- | --- |
| 12 | 合并到11，模型和思考菜单使用同一张图片，只展示一次 |
| 18 | 合并到19，不再要求运行中与完成后各拍一张 |
| 26 | 合并到25，现有统计图已经显示输入、输出和缓存数字 |
| 13、15、16 | 模式、会话菜单和后台切换保留文字说明，撤去占位 |
| 23 | SKILL.md已有可复制示例，无需再截图 |
| 24 | 已有06子任务运行画面，不另要求完成截图 |
| 29、31、33 | 浏览器连接、联网配置和英语学习开启步骤使用文字 |
| 14、28、32、34 | 按用户要求取消 Worktree、图片生成、联网结果、双语回复配图；保留功能文字说明 |

## 复用边界

21展示真实Markdown文件预览，不将其描述成HTML效果；17展示审批界面，命令已脱敏，不能用此图核对完整命令。04采用本次新截图，展示未提交范围与新增行，不描述为已提交结果。20用于说明终端入口与初始界面，27用于说明发送前添加图片，不描述为命令执行或图片分析完成结果。旧21空预览和未编号思考片段不采用。

## 交图与资源

按待补表的编号文件名保存原始PNG，提供路径即可。不需要拼接、缩小或加水印；局部裁剪由接入时处理，原图保留。鼠标移出窗口、隐藏通知，密钥保持遮罩。

首页资产：`src/assets/screenshots/`；文档局部图：`src/assets/screenshots/docs/`。文档使用Markdown图片引用，支持点击放大。状态同步于`src/lib/screenshots.json`：ready为已接入，missing/needs-retake为待补，merged为合并，text-only为文字说明、不再索取图片。
