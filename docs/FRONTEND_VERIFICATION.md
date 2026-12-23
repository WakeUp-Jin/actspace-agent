# 前端验证约定

`actspace` 是桌面端应用，不能把浏览器里的 `http://127.0.0.1:5173/` 等同于完整产品。浏览器只加载 renderer；完整桌面端还包含 Electron main、preload、IPC，以及主进程拉起的本机服务（会话、模型请求、工具和持久化都在服务里）。本文定义前端改动的验收方式。

## 默认原则

- 前端改动必须在计划和收尾中写清验证方式；工程验证优先用仓库命令，不只靠人工目测。
- 样式与组件打磨优先用浏览器 renderer（快速检查 CSS、布局、HMR、空态和不依赖 IPC 的交互）。
- 真实桌面链路必须在 Electron 窗口验证，它是完成流程的最终验收，不是每次样式微调的首选。
- 有 Computer Use 的 Agent，完成重要 UI 修改后在收尾阶段查看真实 Electron 窗口；没有的，说明限制，并让用户提供截图或启动日志。

## 验证分层

### 1. 工程验证

所有实质性前端改动（组件结构、样式、状态、IPC 类型、构建脚本）都要跑：

```sh
pnpm typecheck
pnpm build
```

只改了局部包可以用更小的命令，最终说明要写清原因。这层确认类型、workspace 包边界、Vite renderer 与 Electron main/preload 都能构建。

相关自动检查：

| 命令 | 检查什么 |
| --- | --- |
| `pnpm check:ipc-channels` | IPC channel 以契约为准 |
| `pnpm check:renderer-bridge` | renderer 只经 `api/<域>` 访问 bridge |
| `pnpm check:frontend-tokens`、`pnpm check:frontend-theme` | 设计 token 与主题色约束 |
| `pnpm check:startup-budget --renderer --web` | 桌面渲染端和 Web 的首屏 JS、CSS 不超过登记的上限，该懒加载的页面没进首屏，登记过的库没被打进两份；自己把两端构建到临时目录再量，要先 `pnpm build:deps` |

`check:renderer-bridge`、`check:ipc-channels`、启动预算及这些脚本自己的测试已包含在 `pnpm test`；`check:frontend-tokens`、`check:frontend-theme` 由 CI 的仓库卫生检查（`scripts/check-repo-hygiene.sh`）运行。

### 2. 浏览器 Renderer 验证

适用：纯 UI 样式、组件布局、普通前端交互、响应式、不依赖真实文件系统和 IPC 的页面状态、视觉密度与组件状态打磨。

启动：`pnpm --filter @actspace/desktop dev:renderer`，地址 `http://127.0.0.1:5173/`（端口被占用时用 `VITE_DEV_PORT=<端口>` 换端口）。开发模式下没有 Electron preload 时，renderer 注入完整的 mock bridge，场景用 `?mock=<场景>` 选择（默认 `empty`）；生产构建没有 bridge 时显示「无法连接桌面服务」致命页。bridge 与 mock 的约定见 [Preload bridge 与 Mock 规范](design-docs/frontend/front-preload-bridge与mock规范.md)。

- 浏览器验证不能用运行时假业务数据证明产品状态；稳定样例数据放在测试、Story 或显式 demo 边界内。
- 不能证明：preload 是否注入、IPC 是否可用、会话是否真实落盘、文件读取 / 附件 / 持久化 / 恢复是否正常。
- mock 中没有实现的成员调用时 reject `Mock bridge does not implement 域.成员`（包括新建工作树和 Git 写操作）；界面上看到这类报错属于 mock 的边界，不是缺陷。新增场景的做法见 mock 规范 §7，并同步更新下表。

#### 浏览器 mock 场景

| `?mock=` | 种子数据 | 适合验证 / 不覆盖 |
| --- | --- | --- |
| `empty`（默认） | 无会话，一个「默认工作区」 | 首次启动空态、新建会话、Composer 各形态、设置页、浅深主题、窄窗。不覆盖有历史的状态与首次启动建目录（main 单测覆盖） |
| `no-workspace` | 无会话，唯一工作区已从侧栏移除 | 发送按钮禁用并提示「请先选择工作区」。mock 的目录选择器总是取消，选择文件夹后的恢复由 Electron 验 |
| `computer-use` | 默认模拟已加载「操控电脑」且系统权限齐全，有一条走查会话、长窗口标题、可读的 F1 示意图及缺失的 F2 | 检查系统权限、应用审批与重置、手动选窗、暂停恢复、停止、Worked 和历史回看。仅使用内存模拟，不访问系统窗口、实际授予权限、发送桌面输入或请求模型。见下方复验路线 |
| `streaming` | 两个会话；打开「检查 bridge 调用方」约 300ms 后开始流式并停在运行态 | 「生成中」界面、流式中切会话再切回、运行中发送进入队列 / 引导 / 撤回。不覆盖回复完成后的工具细节 |
| `long-session` | 40 轮长会话（含代码块）+ 一个短会话 | 长列表滚动、分组、早期历史加载；会话区只挂载末尾一段（打开后 20 轮，往上翻分批挂回，点回到底部按钮、自己滚回最底下后收回；从别的会话切回来时分几步挂齐）；右侧 Context 面板（有会话的场景都返回完整 mock 数据，`mock/context-panel-fixture.ts`）、会话行跳轨迹。不覆盖真实分页边界 |
| `context-pagination` | 长会话 + 620 个额外工具条目，初始历史失败、重试后同步；路径活跃满 100、睡眠 1284 条多页，每页 400ms 延迟，首次读睡眠失败一次 | Context 错误 / 重试、条件刷新、加载更多、全文分段、路径满额提示与分页重试。不证明真实 SQLite、Loop 或披露引擎 |
| `approval-pending` | 会话停在高风险 `bash`（`rm -rf …`）审批 | 审批卡片、允许 / 拒绝、刷新后经 `approvals.listPending` 恢复。不覆盖真实工具执行 |
| `approval-prefix` | `pnpm test` 待审批，含 command_prefix 建议 | 三按钮、会话授权文案、主题布局。不覆盖授权复用与持久化 |
| `plugin-edit` | 五个会话各停在一次插件修改审批上：自写新插件 `date-diff`（下一步生效）、替换内置 shell 的 `quiet-bash`（空闲后生效）、新增 Host 插件的 `audit-log`（重启后生效）、只改一个文本条目的 `read-hints`、改三个文本条目并带 Skill 的 `tune-context`（空闲后生效） | 一行卡的修改名、做什么（含「追加文本 <条目 id>」「等 N 个」）、行尾关键事实、「查看改动」展开（目的、事实行、常驻、改动、文本条目的按行差异、文件与 diff、"没有隔离"提示）、拒绝理由框、窄宽换行、浅深主题。批准 / 拒绝后只收成一行，不覆盖构建、生效和「立即重启」 |
| `hands` | 三台服务器：手 ubuntu-dev（14 个工具，其中一个名字过长）、完整 Agent devbox（两个模型）、离线的 GPU 服务器；一个会话停在 ubuntu-dev 上 `bash` 命令的审批 | 设置 › Agent 服务器：列表行、手 / Agent 标签、开关、工具清单折叠、连接码输入与解析、结果行、手动 / SSH 入口；运行位置菜单不列手；审批卡的服务器标签。mock 的 `addByCode` 把新服务器当手加入，`hosts.call` 只回应 `host.describe`。不覆盖真实连接码配对与远端工具执行 |
| `remote-host` | 三台 Host（已连接 / 离线 / 已撤销），各有会话 | 侧栏 Host 分组与离线标记、运行位置菜单、Host 删除 / 重连后的列表；devbox 的右侧「子 Agent」「后台任务」面板（只读，无停止、轨迹和输出）。`hosts.call` / `preview` / `download` 未实现，远端读文件与下载产物只能由单测和真实 Host 覆盖 |
| `sidebar` | 三个工作区、15 个会话按真实时间分布，2 置顶、2 已归档 | 侧栏视图选项（按工作区 / 单列表 / 按时间、手动排序、归档筛选）、拖拽排序、标题行搜索、取消归档、每组 5 条与「展开其余」。状态点由真实运行产生，单测覆盖 |
| `side-chat` | 主会话三轮完成、第 4 轮流式运行；下有两个收起的侧边对话，另有一个普通会话 | 侧栏角标、右栏启动页「侧边对话」与「已收起」分组、继承分隔线、侧边对话内发送 / 停止 / 收起重开、`/side 问题`。不覆盖 Journal 复制、Plan 拦截、重启恢复 |
| `markdown` | 一条全元素 Markdown 历史回复 + 一条按真实网络节奏流式回放的同款回复 | 聊天正文排版、代码块头与折叠、点击路径、流式淡入与逐帧高度稳定。不覆盖真实模型节奏 |
| `script-execution` | 一个会话两轮：第 1 轮一条内联 heredoc Python（15 行）和一条脚本文件命令，第 2 轮停在内联脚本的审批上 | Bash 行「Python 脚本（N 行）」摘要、详情里的代码块折叠 / 展开、`# script:` 文件名点开右侧面板、审批卡「运行 Python 脚本（N 行）」与代码块。不覆盖真实脚本执行与 `$ACTSPACE_SCRATCH` 解析 |
| `thinking` | 一个会话：流一段思考 → 一次 Read → 第二段思考，停在运行态 | 「简化思考过程」开 / 关两种样子（设置 › 通用 › 对话显示）、运行中一行标题与开头一句、结束后的 `Thought for Ns`、点标题展开。不覆盖回复完成后的 Worked 收起与历史回读 |
| `deepseek-tools` | 两个会话。「电动车销量调研」：一条完成的 `Deep Search`（6 个搜索词、11 个来源、1 个打不开的网页）、一条余额不足失败的、一条中止的，回复里两处行内链接。「读季度报告和设计手册」：带 PDF 附件的提问，`read_document` 读附件 2 页、124 页手册的整份与 `pages 31-45`、`pages 46-60`，一份有第 13 页识别不完整的，设了密码和超过 1,000 页的两条失败 | `Deep Search` 行的问题与统计、展开后的「搜索词 / 引用来源 / 未能打开」、来源链接与站点名、失败行的原因与红色、中止行不可展开；文档行 `Read <文件名>` 与行尾页数、文件名不可点、展开是正文开头几行、警示行在第一项且是警示色、失败行展开是中文原因；浅色、深色、480px 窄宽。不覆盖真实 DeepSeek 请求与运行中的进度文案 |
| `turn-deliverables` | 三轮：改动卡 / 交付卡的单文件、多文件、折叠形态，回复带用量（第 2 轮无价格）；`readFile` 只认识 `docs/report.md`、`docs/summary.csv` | 轮尾改动卡与交付卡、悬停 diff、打开方式菜单、「显示本轮代码改动」开关、用量胶囊与弹窗。不覆盖真实 `present` 调用与原生关联应用 |
| `subagent-trajectory` | 父会话含一次 `agent` 委派；`getSubagents` 返回七个子 Agent（已完成 Explore、运行中、后台运行中、失败、已停止，外加后台运行中的 Codex 子会话和已完成的 Claude Code 子智能体，两者都有子会话消息、工具行和 token） | 父轨迹只留 `agent` 一行、对话里单行派发卡片与 Fork 来信卡片（状态跟着派发卡片）、不出子智能体完成通知行、右侧子 Agent 列表（无外框、运行中悬停换停止；「压测 SQLite 写入」第二行每 3 秒换一句动态，打开后第 8–14 秒显示「来信：」和蓝点）与详情顶栏、「查看轨迹」、窄面板；Codex / Claude Code 详情同样能看对话、切轨迹，顶栏下一行是记录文件入口，父轨迹里它们的 `agent_codex` / `agent_claude_code` 行可点进子轨迹。`getSubAgentTranscript` 返回空，运行中的实时轨迹需真实运行 |
| `compaction` | 四个会话：已提交压缩、压缩进行中、压缩后完成（打开约 8 秒后完成）、压缩失败 | 压缩分隔线三态：默认简洁分隔线；在 设置 › 外观 打开「精灵模式」后是像素精灵（推到墙角、完成收尾、失败瘫倒）、「在轨迹中查看」、轨迹概述。不覆盖手动 `/compact` 与真实压缩 |
| `background-tasks` | 一个会话三轮：后台 `pnpm test`、后台 `agent`、完成通知唤醒（无用户消息）、仍在运行的 `pnpm dev` | Bash / 子 Agent 卡片的「后台」标签与状态、Bash 唤醒分隔行（子 Agent 完成唤醒没有分隔行）、右侧后台任务面板。不覆盖真实唤醒调度与 `task_*` 输出 |
| `harness-evolution` | 直接打开左侧「Harness 自进化」页；数据来自 `mock/harness-evolution-fixture.ts` 的 V3 示例：五条待审核（上下文 / 工具插件 / 两者兼有）、一条评估中、一条需要更新、历史里带改动种类。`&reminders=none\|one\|three` 选运行卡片的提醒条数，`&resident=normal\|negative\|hot` 选常驻用量（负数是净减少），`&theme=dark` 强制深色；`&view=settings` 改为打开「设置 → 自进化」，评估环境用 `&docker=down\|none`（Docker 没有运行 / 没有安装）、`&harbor=none\|installing\|outdated\|failed\|unavailable`（Harbor 没装 / 正在装 / 旧清单 / 上次装失败 / 没有 uv，不填是已安装 0.20.0）、`&install=fail`（点安装后 2 秒变成失败，不填是装好）、`&connected=modal\|daytona\|both`（预先连好）选状态，数据来自 `mock/harness-evaluation-fixture.ts`，Key 以 `bad` 开头会被拒绝、以 `offline` 开头是连不上 | 待审核列表每条两行（标题单行截断加「改的是谁 · 种类」，没有原因和副标题）、点标题进详情整页（顶栏「‹ Harness 自进化」加拒绝 / 批准，下面依次是原因、依据、评估、回放、改了什么五节，没有标签页）、拒绝理由行和起名行都在页内、决定后回列表并可撤销；历史里的改动种类标签，历史页标题左边的返回箭头；运行卡片的常驻文本行与提醒行、「回放」一节（回放了 / 未回放 / 有变差 / 换过模型）、「改了什么」里的上下文改动组和按行差异；`⋯` 菜单里的「设置」跳到「设置 → 自进化」。设置页要看：「评估环境」最上面的 Harbor 行（安装 / 正在安装 / 已安装 / 更新 / 重新安装加失败原因 / 不可用）和收起的「高级设置」里的代理地址（填 `ftp://…` 点安装有红字、不发请求）、三张评估环境卡片的各个状态（本机已就绪 / Docker 没有运行 / 没有安装、云端没连接 / 已连接、Harbor 没装好时「连接」不可用且点卡片不响应、选中的勾和描边、方向键切换）、连接弹窗（直接验证 → 成功，Key 填 `bad…` 被拒绝）、已连接时的管理与两次点击断开、窄屏（600px 以下三张卡片竖排）、深色。回放结果和提醒来自真实 Host 与 `harness_inspect`，这里只是固定数据；设置页插件包的「改了 N 个文本条目」、上下文面板的「包名 · 追加」在 `empty` / `long-session` 的 mock 里看 |
| `space` | Space V1 的样例数据（`mock/space-fixture.ts`）：名册（「我的 Agent」排第一、前端 / 测试 / 后端 / 审查 / 数据库 / 界面还原六个全局 Agent）；三个 Space ——「结算页改版」（进行中：六个成员覆盖工作中 / 出错 / 有结果 / 等你决定 / 空闲 / 已停下六种状态，一个局部 Agent 带「留下」提议，看板 T1–T5 与通知 N1–N4（含已撤回），消息流水含结果 / 外部 / 回复 / Agent 之间的信，五条订阅（飞书 / 定时 / GitHub 出错 / 邮件 / webhook 已停用）、一条待处理的订阅提议、库里六个交付文件（含一个已被删的、一个已移出成员交的）、统计标签的数据（含已移出的成员；`&unknownCost=on` 让统计出现「部分未知」）、后端会话停在一条待批准命令上，左栏数字 3）、「官网活动页」（空）、「旧版结算页」（已归档，成员停住）；两条一对一会话带 `ownerAgentId`。页面订阅（`watchAgents` / `watchSpaceList` / `observeSpace`）之后每隔几秒来一件事（第 4 秒消息、8 秒看板任务做完加通知、12 秒成员开工、16 秒外部事件、20 秒成员有结果、28 秒新的订阅提议使左栏数字加一、32 秒订阅恢复、36 秒成员回到空闲）；`&pushes=off` 关掉定时推送。这个场景也带渠道数据：设置 › 渠道有飞书、GitHub、邮件三个已接入的渠道，飞书的群列表是固定的三个假群（产品讨论群、客服值班、前端小分队）。mock 的 `agents` / `spaces` / `subscriptions` 返回和主进程一致的 `{ ok, value }` / `{ ok:false, code, message }`（`ARCHIVED`、`NOT_FOUND`、`NOT_GLOBAL`、`NOT_MEMBER`、`CONFLICT`、`SOURCE_UNKNOWN`），默认（`empty` 等场景）名册只有「我的 Agent」、没有 Space | Space 列表、成员标签栏与每种状态、协调 Agent 与成员会话、看板、消息往来、动态、库、定时与 Webhook 的订阅表单、设置 › 渠道的接入和编辑页（按来源 schema 生成，webhook 密钥留空保存时 `generatedSecret` 只在那次返回里带一次）、订阅提议卡、「留下 / 不用」、归档只读（改动返回 `ARCHIVED`）、实时推送与 `resync` 后重读。不覆盖真实后端、Host 重启后重新订阅（main 单测覆盖）、库文件在 Finder 里显示（mock 只校验文件在库里）、审批批准后左栏数字的即时回落（需重新取列表） |
| `space`（Space「远程成员」） | 同 `space` 场景；左栏进 Space「远程成员」。三个地址成员：EV2（服务器默认 Agent，有对方会话「清理构建缓存」和一条待批的 `rm -rf` 审批，请求带可复用建议）、「巡检 Agent」（EV2 上的另一个实例，还没有会话）、EV（离线、手）；「发布验收」Space 也用地址成员 | 成员标签 EV2：按地址打开，能看到对方会话的过程；「巡检 Agent」标签：只有成员资料，没有对话过程和输入框，打开不新建会话；EV 标签：头部写「连不上」；在「巡检 Agent」或 EV 标签展开「1 等你决定」，托盘有「完全权限」「拒绝」「本会话都允许」「允许」，点「完全权限」后 EV2 的权限菜单显示回执里实际生效的模式（mock 收紧成「自动」，并有「已允许这一次，实际权限：自动」提示）；Space 设置 › 成员：只有 EV2、EV 有「当 Agent」，「巡检 Agent」没有。不覆盖真实服务转发、离线时「读取失败：连不上」（mock 仍读得到会话）、版本回执的多设备竞争 |
| `harness-stats` | 直接打开 设置 → Harness 统计；数据来自 `mock/harness-stats-fixture.ts`。`&theme=dark` 强制深色 | 值得关注、5 张指标卡与版本对比行、卡片网格（占用 vs 使用、上下文、压缩、披露、运行时、版本对比）、悬停卡、跳转高亮、底部明细排序。真实汇总 Worker 与日志同步由 main 单测和 Electron 覆盖 |
| `usage-stats` | 直接打开 设置 → 使用统计；数据来自 `mock/usage-stats-fixture.ts`（30 天口径，范围按比例缩放）。`&theme=dark` 强制深色 | 工具条筛选、5 张指标卡与跳转、Token / 耗时环形图、用量趋势、活跃度热力图、四个排行卡、底部 6 个明细 tab、请求明细悬停卡与分页。不覆盖真实统计库重建与时区分桶（main 单测覆盖） |

#### 操控电脑模拟页

在 macOS 浏览器中检查以下路线。模拟重启会结束当前操控，保留系统权限与应用授权。刷新模拟页会重置全部数据。

**系统权限与应用审批**

1. 打开 `?mock=computer-use&plugin=off&permissions=none`，确认本机 Agent 的 `+` 面板没有「操控电脑」。在扩展 › 插件打开开关，核对「重启后开启」和两项「去授权」。逐项点击，确认只有对应项变为「已允许」，再点「立即重启」。分别用 `&permissions=accessibility`、`&permissions=screenRecording` 检查只允许辅助功能或屏幕录制的状态，去掉参数检查全部允许。关闭插件时核对「重启后关闭」。
2. 打开 `?mock=computer-use&approval=first`，确认「核对项目周报」会话内的卡片显示备忘录、操作目的、授权范围和截图去向。先拒绝，再发送「备忘录」并点「始终允许」，核对输入框上方显示后台操控，可暂停、恢复和停止。停止后换会话发送「备忘录」，应直接操控。停止后再发「日历」，应另行审批。
3. 用 `&approval=multi` 检查首次申请遇到多个窗口时须选窗才能「始终允许」，也可直接拒绝。用 `&approval=allowed` 检查已授权应用的多窗口选择，选好后点「继续」，无需再次授权。窗口标题仅在选择时展示。用 `&approval=auto` 检查已授权的单窗口直接显示控制条，`&approval=missing` 检查请求失效后没有审批按钮。
4. 在待审批、操控中分别进入设置 › 工具 › 操控电脑 › 重置应用授权。检查取消后原状态不变，确认后请求或操控结束，系统权限不变，默认权限下再次发送「备忘录」须审批。以上场景仅模拟本机授权状态，应用身份验证、跨进程持久化和自动审批策略需单独验证。

**手动选窗、控制与回看**

1. 打开 `?mock=computer-use&plugin=off`，启用并模拟重启，确认本机 Agent 的 `+` 面板显示「操控电脑 · 手动选择窗口」。
2. 打开 `?mock=computer-use`。已有会话和新建页各从 `+ › 操控电脑` 进入。核对授权范围、图片去向、留存与急停键。默认选「后台操控」，改为「前台操控」后取消或按 Esc，焦点回到输入框，重开仍默认后台。新建页先填正文，再选「选择并授权」，检查草稿保留。
3. 默认后台授权后看「等待观察」，发送消息后看「操控中」，不应提示切回。暂停、切换会话后返回，检查模式和状态。恢复后须重新观察。停止再授权，明确选择「前台操控」，核对占用鼠标和键盘的说明、「等待切回」及 15 秒提示。两种模式都检查停止。切换浅色及深色，480px 下长标题不挤掉模式和停止按钮。
4. 在默认地址后加 `&picker=target_in_use` 或 `&picker=background_unavailable`，选后台并发送消息。首次观察时应暂停，分别提示切换到其他应用或检查弹窗和其他窗口。恢复后仍是后台，不得出现切回倒计时。
5. 在默认地址后分别加 `&picker=cancel`、`&picker=screen`、`&picker=input`、`&picker=busy` 或 `&picker=disconnect`。选窗后依次检查取消、录制拒权、输入拒权、占用、断线指引。拒权后回到默认地址可模拟再次选窗。
6. 展开「窗口 A · 设计走查」的 Worked，依次核对观察、点击、目标应用正在使用导致暂停、投递结果未知、回看五行。用 Enter 打开 F1 核对时间与尺寸，Esc 归还焦点。F2 只报缺图。切换会话后再打开「历史截图 F1」，确认仍可查看且未重新授权。
7. 在扩展 › 插件搜索「光标」。已加载且开启的「操控电脑」下应有「显示操作光标」，默认开，标明「下次选窗生效」。从主开关按 Tab 到光标开关，按空格关闭，检查没有重启提示。离开扩展页再进入，核对仍为关闭，主开关与已有授权不变。用 `?mock=computer-use&cursor=off` 验证已保存关闭时的初始状态，并在深色和 480px 下检查打开操作。模拟页只验证设置交互。

真实 Electron 另按[单窗口验收清单](../scripts/acceptance/computer-use/verification.md)分模式验证系统选窗、录制和输入权限、急停、实际投递及模型画面推理。后台使用隔离测试窗口 A 和另一应用 B。让 B 部分或完全挡住 A，检查 A 的实际变化、B 的焦点和编辑状态、系统指针及剪贴板变更计数。切到 A 或加入同进程第二窗口时核对暂停、旧帧失效及重新观察。另在明确选择前台后验证交接。

核对光标偏好重启后保留，当前授权不随设置改变，停止再选窗后按新值生效。后台光标不能盖住上层窗口。暂停、停止应收起操作光标，两种设置下的模型截图都不应包含操作光标。模拟页、离屏测试和真实交互分别记录结果。

#### 轨迹页 fixture

在任意 mock 场景地址后加 `&trajectoryFixture=<名称>`，切到轨迹视图显示固定数据；`&trajectoryTheme=dark|light` 临时覆盖样例主题。数据在 `renderer/fixtures/trajectory-complete.json` 与 `renderer/trajectory/fixtures.ts`。

| 名称 | 内容 |
| --- | --- |
| `complete` | 6 轮：工具、重试、审批、压缩、缺计时旧消息、运行中的回复 |
| `errors` | `complete` 加上下文行、子工具失败、系统提示词差异、审批拒绝、请求失败 |
| `running` | 去掉所有结束事件，看等待中状态与请求占位行 |
| `streaming` | 运行中的回复每 120ms 追加一个 chunk，行原地变长不闪 |
| `long` / `streaming-long` | `complete` 重复 24 次（后者加 2000 个 chunk 的流式回复，`TRAJECTORY_PERF=1` 可测每帧耗时），验证虚拟化与加载更早历史 |
| `empty` | 没有事件的空态 |

#### 组件级回归与预览页

- 组件预览页在 `apps/desktop/src/renderer/test/fixtures/*-preview.html`（开发服务器直接打开，`?theme=dark` 切深色），只调用组件，不走 IPC；它们是代表场景，不能签收产品入口。
- 真实 Chromium 布局回归：`pnpm --filter @actspace/desktop test:composer-palette-layout`（Composer `+` 面板）、`test:file-grant-scope-layout`（文件授权范围弹层，长路径必须换行保留完整路径与读写权限）。它们不读应用数据、不调用 Provider，也不代替 Electron 的真实授权与入口验收。
- 长会话滚动回归用 `pnpm --filter @actspace/desktop test:conversation-scroll`。脚本在 `?mock=long-session`（40 轮，打开时只挂载末尾 20 轮）里查八件事：
  - 上下各滚 48 次，核对屏外消息首次排版时的每步位移、往返误差和回底按钮。
  - 会话区和吸顶提问条上没有播完还在生效的动画（入场动画播完要从元素上拿掉；留着的话那个元素一直单独占一个合成层，里面的字是另一种抗锯齿）。脚本先等提问条出现、等正在播的播完再查。
  - 把视口上沿对到一张提问卡片中间，让上面的一轮变高再变回去，核对卡片不动（这张卡片打开会话时播过带位移的入场动画；动画留在行上的话，浏览器的滚动锚定在这里会失效）。
  - 一格一格翻到顶，核对前面的轮分批挂回、每一格内容的位移都等于滚轮的距离；再点回到底部，核对收回到末尾 20 轮。
  - 停在底部时让最后一轮变矮 25px（浏览器会把滚动位置收回去）、下一帧之前再变高，核对视图还跟在底部。回复里某一块渲染出来比原来矮（公式替换掉源码）时就是这个顺序，贴底跟随不能因此停掉。
  - 往上翻到挂回一批，再用滚轮一格一格滚回最底下：还在滚的时候挂着的轮数不变、每一格的位移等于滚轮的距离，到底之后收回到末尾 20 轮，视图还在底部。
  - 再挂回一批，选中最上面一轮的文字后滚回最底下：轮数不变；清掉选区、再滚一下，才收回。
  - 切到短会话再切回来：第一次提交挂的轮少于 20、已经够滚动，之后补齐到 20 轮，这中间画出来的每一帧都贴着底部。
- 小控件的边界回归用 `pnpm --filter @actspace/desktop test:control-bounds`，查四件事。一、模型菜单的 Options 面板四边都在窗口里：`?mock=long-session` 和 `?mock=empty` 各在 480、560、900px 宽下打开，再加一个独立页面，里面是只有一个模型、所有推理档位都能选的菜单（菜单最矮、面板最高）。二、侧栏工作区行的折叠按钮：图标外 3px 还点得到、5px 点不到，点图标旁边能折叠。三、侧栏会话行：30px 行高里每一行像素都点得到标题按钮，又不伸进上下相邻的行；点第一行像素和最后一行像素都能选中会话；重命名的输入框没有被盖住。四、关闭的 `Switch` 的描边在八种底色上对比度 ≥ 3:1，浅色、深色各量一遍。
- 给 `?mock=` 场景写这类脚本时注意两点。浏览器 mock 每开一个新的浏览器上下文都会弹出插件提示（约 12 秒后自己消失），它压在输入框工具行上面，要点输入框附近的控件就先把它关掉（「关闭插件提示」按钮）。`elementFromPoint(x, y)` 在 Chrome 里判断的是左上角在 (x, y) 的那 1×1 像素有没有碰到元素，带小数的坐标会把元素上边、左边外侧不到 1px 的地方也算成点中，Playwright 用小数坐标点击时也一样：探测边缘的断言要留出 1px 的余量。
- 上面四个脚本每个代码 PR 都在 CI 的「桌面端浏览器回归」里跑（见 [CI/CD](CICD.md)）。本地跑只要求本机装有 Chrome：`playwright-core` 是 desktop 的开发依赖，脚本用它打开系统的 Chrome（`channel: "chrome"`），不下载 Playwright 自带的浏览器。改到会话滚动、Composer `+` 面板、文件授权范围弹层、模型菜单、侧栏工作区行、侧栏会话行或 `Switch` 时，可以先在本地跑对应的那一个，不用等 CI。

#### 截图比对与可访问性检查

两个脚本开同一批 mock 场景（`apps/desktop/scripts/browser-scenes.mjs` 的 `SCENES`），浅色、深色各一遍，每个代码 PR 都在 CI 的「桌面端截图比对与可访问性」里跑（见 [CI/CD](CICD.md)）。

| 场景 | 打开的是 | 窗口 |
| --- | --- | --- |
| `empty` | `?mock=empty`：空态、Composer、侧栏 | 1280×800 |
| `long-session` | `?mock=long-session`：长会话的底部，含代码块 | 1280×800 |
| `long-session-480` | 同上，窄窗 | 480×800 |
| `approval-pending` | `?mock=approval-pending`：高风险命令的审批卡 | 1280×800 |
| `turn-deliverables` | `?mock=turn-deliverables`：轮尾改动卡、交付卡、用量 | 1280×800 |
| `sidebar` | `?mock=sidebar`：三个工作区、置顶、「展开其余」 | 1280×800 |
| `settings` | `?mock=empty` 里点「设置」：设置 › 通用 | 1280×800 |

- **截图比对**：`pnpm --filter @actspace/desktop test:visual` 把每个场景截一张图，和 `apps/desktop/scripts/visual-baseline/<场景>-<主题>.png` 逐像素比，差一个像素就失败。布局回归查的是量得出来的数，这里查的是「看起来变没变」：颜色、间距、字重、图标。每条 `FAIL` 写着有多少个像素不一样、颜色最多差几级；不一样的图写到 `apps/desktop/tmp/visual/`：`*.actual.png` 是现在的样子，`*.expected.png` 是基线，`*.diff.png` 用红色标出变了的像素。
- 能逐像素比，是因为三样东西定死了。浏览器是 `playwright-core` 这个版本配套的 Chromium，不是系统的 Chrome；第一次跑之前先装：`pnpm --filter @actspace/desktop exec playwright-core install chromium-headless-shell`（下载约 140 MB，装在用户目录的缓存里）。字体是随开发依赖带的思源黑体和 JetBrains Mono：应用不打包字体，平时用系统字体，所以图里的字形和用户看到的不是同一套，比的是它变没变。时间固定在 2026-12-01 10:00（UTC+8），「3 小时前」这类文字不随运行的时刻变。
- 改了界面、图不一样是预期的：先看 `tmp/visual/` 里的图，确认每一处变化都是想要的，再跑 `test:visual --update` 换掉基线，和代码改动一起提交。PR 的 Files changed 里能并排看到换掉的每一张图。
- `long-session` 的两张图对视口上方的内容也敏感。截的是长会话的底部，最后一轮提问卡片下面两个圆角的边框抗锯齿和卡片在滚动层里的纵坐标有关：上方挂载的轮数或高度变了，即使视口里的画面、布局坐标都没变，这两张也会差十几个像素，颜色差 1–2 级，肉眼看不出。2026-12-22 会话区改成只挂载末尾 20 轮时换过一次（浅色 11 个像素、深色 20 个；把挂载的轮数临时改成 29、30、40 都和原来逐像素一致，20、31 不一致，具体原因没有查到底）。同一份代码每次画的都一样，不会时过时不过。遇到只有这两张不一样、差异图里只有这两个圆角时，就是这种情况，换基线即可。
- 基线只认 Linux x64。macOS 和 Windows 上同一个浏览器画字的方式不同，脚本会直接退出并给出做法：推到 PR 上让 CI 比，不一样时 CI 把它画的图放进 artifact `visual-diff`（留 14 天），下载后用 `test:visual --accept <目录>` 收成基线。
- **可访问性**：`pnpm --filter @actspace/desktop test:a11y` 在每个场景上跑 axe-core（默认规则集：WCAG A / AA 加最佳实践），查文字对比度、角色和 ARIA 属性配不配、可访问名称、地标和标题结构。存量问题按「规则 › 场景-主题 › 元素数」记在仓库根的 `scripts/a11y-baseline.json`，数只许减：多出一处就失败并列出这条规则在这个场景里的全部元素，少了提示收紧（`test:a11y --update`）。它是守卫数据，调大会被 `pnpm check:guard-data` 拦下。
- 两个脚本后面都可以跟场景名，只跑这几个：`test:visual settings sidebar`。
- 场景只收静止的界面。有流式回放（`streaming`、`thinking`、`side-chat`，以及 `markdown` 默认打开的那一条）或定时推送（`space`）的场景不收：脚本靠「隔 150ms 连着两张截图一样」判断画面停下来了，流式输出中途停顿一下就会被当成停了，截到哪一帧不一定。新加场景：在 `SCENES` 里写清等到哪块内容出现，跑两个脚本的 `--update`，并更新上表。每张基线 40–110 KB；改到侧栏、标题栏、输入框这类每个场景都有的部分时 14 张会一起换，所以一个场景要能守住别的场景守不住的界面才加。
- 它们证明不了的：截图只有这几个静止的状态，悬停、按下、弹层打开、动画中途都不在里面；字体不是用户机器上的那一套，中英文混排的实际观感要在 Electron 里看。axe 只看那一刻的 DOM 和样式，焦点顺序、键盘能不能走通、读屏实际读出什么查不到，这几项仍按「默认验收矩阵」手动走查。

### 3. Electron 真实验证

适用：一轮前端改动完成后的最终桌面验收；窗口行为、preload 注入、IPC、本地持久化、session 恢复、文件系统能力，以及任何涉及 `window.actspace` 的真实能力。

```sh
pnpm dev
```

- 启动器先完成依赖与本轮 Electron main/preload 构建，成功后才启动 watch、renderer 和 Electron。本轮构建失败会停止启动，磁盘上旧的 `dist-electron` 不能替代这道构建屏障；请从 `pnpm dev` / `pnpm dev:log` 启动，不直接运行内部的 `dev:electron:run`。
- 修复 Runtime 内置行为包后，单独构建该 package 不足以验证 Desktop：执行实现会被打入 `packages/core/runtime/dist/default-harness/`。若用隔离验收启动器直接运行已构建入口，先重建 Runtime Harness（`pnpm --filter @actspace/runtime build`），确认制品包含本轮改动再重启；只检查源文件或依赖包 `dist` 不能证明运行中的 Harness 已更新。
- macOS 开发启动会在系统临时目录缓存一份当前 workspace 专属的开发 runtime，带唯一应用名、bundle ID 与可执行文件名。启动日志里的 `[dev-runtime]` JSON 是本次运行的事实来源：Computer Use 必须使用其中的 `appName`（优先）或 `appId`，不要用通用的 `Electron`。不同 worktree 因此可并存。该身份只改系统识别与进程名，数据目录不由这个缓存决定：`pnpm dev` 默认用 `~/.actspace-dev/`（主目录）和 `…/ActSpace Dev/`（桌面端目录），第一次从 `~/.actspace/` 复制 `settings.json`、`secrets.json`、`workspaces.json`，启动日志里有一行 `[dev-runtime] home …, desktop data …`；想用真实数据时启动前设置 `ACTSPACE_HOME`，规则见[目录布局设计](design-docs/core-directory-layout.md)第 9 节。
- 缓存复用前会检查文件结构、资源大小、可执行权限、framework 符号链接与 Info.plist 身份，缺失或损坏时输出 `rebuilding cached Electron` 并重建；这不是签名或字节哈希验证，也不会清理会话、设置或 Chromium 缓存。可用 `node scripts/run-electron-dev.mjs --prepare-only` 单独验证，回归测试 `node --test scripts/test/electron-runtime-integrity.test.mjs`（macOS）。
- 开发启动默认不弹独立 DevTools 窗口（避免抢走 Computer Use 焦点）；需要时 `ACTSPACE_OPEN_DEVTOOLS=1 pnpm dev:log`。

需要确认：窗口弹出、renderer 正常加载而不是空白页、`window.actspace` 注入后能加载 bootstrap state、首次启动能创建或恢复会话、本地数据目录正常初始化。有 Computer Use 的 Agent 从 `[dev-runtime]` 读取 `appName` / `appId`，直接观察并截图；没有的，说明无法观察桌面窗口，请用户提供 Electron 窗口截图、`pnpm dev` 终端日志，必要时提供 `sessions/<sessionId>/journal.jsonl` 的脱敏摘要（不要发完整 Journal、凭据或含敏感工具输出的原始文件）。

## 默认验收矩阵

| 改动类型 | 必须验证 | 推荐补充 |
| --- | --- | --- |
| 样式、布局、组件展示 | `pnpm typecheck`、浏览器 renderer 截图、截图比对（基线变了要一起提交）与 `test:a11y` | 完成阶段再看 Electron 窗口 |
| Composer、弹窗、菜单等交互 | `pnpm typecheck`、浏览器 renderer 交互 | Electron 窗口交互 |
| IPC、preload、session、本地文件 | `pnpm typecheck`、`pnpm build`、Electron 真实验证 | Computer Use 操作或用户截图 |
| 构建脚本、workspace、Electron 配置 | `pnpm typecheck`、`pnpm build`、`pnpm dev` | 检查 `dist-electron/main/index.js` 是否生成 |
| 设计文档或图片更新 | 文档链接检查 | 对照设计图人工确认 |

以下场景只能或必须在 Electron 下验：流式中刷新窗口恢复、中文输入法（必须真机）、外链点击不导航主窗口（系统浏览器是否打开需真机）、退出后无残留子进程、真实 Host 的文件读取与产物下载、新建工作树（Git / 无提交 / 非 Git）、侧边对话的上下文继承 / Plan 只读 / 重启恢复。浅色 / 深色与 480px 窄窗、键盘走查（`+` 面板、运行位置菜单、设置对话框）在浏览器 mock 与 Electron 各看一遍。

## Web 客户端验证边界

Web 使用独立 Host 协议与浏览器存储；Desktop renderer 的 `?mock=` 不覆盖 Web 连接、认证、重连、任务队列或浏览器下载。Web 工程检查运行 `pnpm --filter @actspace/web test` 与 `build`，真实路线还需隔离 Host、有效模型配置及浏览器交互。停止 / 失败后验证暂停状态、普通发送仍排队、显式继续、刷新后恢复入口；审批触控目标在 390px 浅深主题至少 44px。iPhone / Tailscale、PWA 安装与系统通知需真实设备单独验收。

### Web 手机端回归清单

配两台有模型的独立 Host 和一台无模型的 Host，用临时浏览器配置和空工作区。每个编号单独记录通过、失败或未覆盖，注明浏览器、视口、Host 类型及证据。连接码和设备凭据不能放进报告。涉及权限提升的操作限于隔离会话，完成后恢复默认权限。

| 场景 | 验收点 |
| --- | --- |
| 连接 | 1.1 首次连接页与未加密提示。1.2 无效格式。1.3 错一位的配对码。1.4 不可达地址。1.5 正确配对后显示服务器名和已连接状态。 |
| 多台服务器 | 2.1 手填添加第二台。2.2 无模型时有提示、无输入框。2.3 切换面板列出三台、选中标记和添加入口。2.4 切换后列表和新指令草稿各自独立。 |
| 会话 | 3.1 新建、思考、工具调用和正文实时出现。3.2 完成后过程可展开、回复仍可见。3.3 返回列表确认状态。 |
| 输入与设置 | 4.1 手机回车换行与增高。4.2 停止、失败、暂停、刷新及继续。4.3 排队、撤回，延迟回执不清新草稿。4.4 切模型和权限后分别刷新回读，操作见下文。 |
| 当前会话审批 | 5.1 来源、命令和按钮。5.2 允许一次，显示结果并继续。5.3 拒绝后提示和焦点回到输入框。 |
| 其他会话审批 | 6.1 同一台的其他会话弹出面板。6.2 下滑或点遮罩收起，列表仍提示。6.3 跨服务器来源和数量。6.4 去会话。6.5 多项排队，关闭一次收起整批。新审批到达后核对顺序与数量。上一项回执前禁用操作，显示结果后才切换。 |
| 连接恢复 | 7.1 停掉一台，其他连接正常。7.2 重启自动恢复。7.3 撤销测试设备后有提示，重新配对可用。 |
| 设置 | 8.1 改名同步到列表、胶囊及审批。8.2 移除先取消再确认，返回一次回列表。8.3 浅色、深色、跟随系统分别刷新保持。 |
| 网页环境 | 9.1 普通 HTTP 不注册 Service Worker，安全上下文验证首次安装不刷新、离线页面和确认更新。9.2 CSP 允许所用的 WebSocket 连接。9.3 各页无横向溢出、无玻璃模糊。 |
| 视觉 | 10.1 深色留存连接、列表、会话、审批卡、审批面板、服务器切换及设置七屏，另存宽屏两栏。 |

**4.4 的回归路线**

用当前构建的 Host，选另一个模型并切回跟随服务器。权限从自动切到替我审批，选择完全权限先取消再确认，最后恢复自动。每次确认后刷新，检查菜单选中项、模型和会话隔离。取消不发请求，拒绝修改时保留原值。再点触发按钮、点外部、按 Esc 均应收起菜单。在横屏和模拟键盘压缩后的短视口分别输入一行和六行文字，检查菜单首尾选项及确认按钮都能触达。

核对 `sessions.update` 的权限补丁只有 `permissionMode`，无 `expectedRevision`。运行 `node --test scripts/test/host-process.test.mjs` 补验真实 Host 的拒绝、写入与重启回读。

## 可复现的桌面布局检查

在仓库根目录启动 `pnpm --filter @actspace/desktop dev:renderer`，指定空闲的 `VITE_DEV_PORT`。在另一个终端运行 [desktop-layout.mjs](../scripts/acceptance/desktop-layout.mjs)。下面的 PowerShell 示例要求两个终端使用相同端口，使用本机 Chrome 和仓库外的临时依赖，不修改应用依赖或用户浏览器配置。

```powershell
$env:VITE_DEV_PORT = '5279'
$layoutDeps = Join-Path $env:TEMP 'actspace-layout-test'
npm.cmd install --prefix "$layoutDeps" --ignore-scripts --no-save playwright-core@1.56.1
$env:NODE_PATH = Join-Path $layoutDeps 'node_modules'
$env:ACTSPACE_LAYOUT_REPORT = Join-Path $layoutDeps 'images'
node scripts/acceptance/desktop-layout.mjs
```

脚本只允许回环地址的模拟页面。浅色、深色各跑 5 档渲染比例，覆盖 480 到 1440px 的 11 档宽度，包括 880px 分栏临界点两侧。三个左上角按钮各为 22×22 CSS px，标签组不能侵入按钮区域，整页横向溢出不超过 1 CSS px。再在 1120×480 的窗口点击「更新」，切换至 480×740、820×740、1120×420，选中项须完整可见。脚本还在 1 倍下分别模拟另外两个平台的 `navigator.platform`，比较工作台左侧留白和设置页顶部位置。去掉 `ACTSPACE_LAYOUT_REPORT` 可跳过截图。

设备像素比只改变渲染密度。Electron 页面缩放、Windows 系统 DPI、跨显示器拖动、原生标题栏和中文输入法须单独记录。视觉对照使用同一版本、主题、字号、场景和逻辑尺寸，按区域层级、控件命中与交互结果判断，系统字体栅格和原生标题栏允许随平台不同。

## 计划与收尾写法

计划阶段写明：这次改动属于哪一类；用浏览器 renderer 还是 Electron；是否需要用户截图或 Computer Use。收尾阶段写明：实际运行过的命令；是否看过浏览器或 Electron 窗口；没能验证的部分和原因。例如：

```text
已运行 pnpm typecheck 和 pnpm build。
本次只改 Composer 样式，使用浏览器 renderer 验证布局；未涉及 preload、IPC 和本地持久化。
```

```text
已运行 pnpm typecheck、pnpm build 和 pnpm dev。
本次涉及 preload 与 session 恢复，需要 Electron 窗口验证；当前环境没有 Computer Use，因此需要用户提供窗口截图和终端日志。
```
