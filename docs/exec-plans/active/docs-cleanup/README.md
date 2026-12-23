# 文档清理：修正与精简

- 状态：执行中，下一个是任务 15。
- 分支：`文档清理`，PR [#260](https://github.com/WakeUp-Jin/actspace-agent/pull/260)，目标 `main`。
- 执行方式：一个执行者，一个任务接一个任务。不并行，不开子智能体。

## 目标

让 `docs/` 精炼、准确、好检索。以后做新功能时，读到的文档能直接指导实现，不会用过时说法或过程流水干扰上下文。

起点是 185 份文档共 3,368,083 字节，不含历史档案和学习文档，含生成的契约矩阵。按任务单整理完，估计减少约三分之一。这是估算，内容正确优先于数字。

## 范围

- 包含：`docs/` 下的现行文档，`AGENTS.md`、`README.md`、`packages/README.md`、`apps/site/DESIGN.md` 的少量文字，源码注释里失效的文档引用，以及任务单点名的文件。
- 不包含：`docs/histories/`、`docs/learnings/`、业务代码、测试、检查脚本的规则、发布正文。
- 不新建 PR。所有改动都提交到 PR #260。

## 现在到哪了

1. 上一轮清理修订了两百多份文档，对齐了大部分源码。
2. 独立审核又找出 210 条问题，并逐份给出精简办法。
3. 已合并当时最新的 `main`，5 处冲突按源码处理完，`docs/learnings/` 还原成 `main` 的版本。合并提交是 `94c9ca204`，`./scripts/ci.sh` 通过。
4. 修正和精简从任务 01 开始逐个做，进度看下面的表。

审核的可信度：18 组文件细看，7 组抽查，没有第二人交叉核对。所以每条都要自己对过源码再改。

## 进度

每完成一个任务，把 `[ ]` 改成 `[x]`，填上整理后的字节数和提交号。

| 完成 | 任务 | 文件 | 起点字节 | 整理后字节 | 提交 |
|---|---|---|---:|---:|---|
| [x] | [01 工具与插件规范](01-工具与插件规范.md) | 10 份 | 142,146 | 94,826 | `cbf6cfcbc` |
| [x] | [02 事件会话与投影](02-事件会话与投影.md) | 10 份 | 178,487 | 136,421 | `45c2a0a2e` |
| [x] | [03 运行时架构与会话行为](03-运行时架构与会话行为.md) | 16 份 | 184,374 | 160,762 | `48943e1cc` |
| [x] | [04 自进化](04-自进化.md) | 16 份 | 262,694 | 220,599 | `cbb2fbb6e` |
| [x] | [05 前端聊天](05-前端聊天.md) | 8 份 | 202,073 | 184,728 | `4809f909e` |
| [x] | [06 前端页面与视觉](06-前端页面与视觉.md) | 8 份 | 186,592 | 169,741 | `fc3fe0721` |
| [x] | [07 前端布局与接入](07-前端布局与接入.md) | 11 份 | 193,532 | 181,824 | `4cbd3a9fa` |
| [x] | [08 Space后端](08-Space后端.md) | 12 份 | 199,505 | 168,325 | `a9a0f0c35` |
| [x] | [09 Space前端](09-Space前端.md) | 7 份 | 114,040 | 89,058 | `8f488c58e` |
| [x] | [10 架构与V1边界](10-架构与V1边界.md) | 9 份 | 165,446 | 121,792 | `1814036c7` |
| [x] | [11 V2V3边界与存储](11-V2V3边界与存储.md) | 9 份 | 209,994 | 165,313 | `c70da435c` |
| [x] | [12 工具系统与模型](12-工具系统与模型.md) | 15 份 | 221,509 | 183,281 | `da5120a26` |
| [x] | [13 安全浏览器与协作](13-安全浏览器与协作.md) | 15 份 | 187,595 | 168,113 | `06d4f33bd` |
| [x] | [14 工程规范](14-工程规范.md) | 7 份 | 200,859 | 146,372 | `PENDING` |
| [ ] | [15 待办与技术债](15-待办与技术债.md) | 3 份 | 240,106 | | |
| [ ] | [16 入口索引与官网](16-入口索引与官网.md) | 见任务单 | 见任务单 | | |
| [ ] | [17 全局收尾](17-全局收尾.md) | 见任务单 | 见任务单 | | |

顺序不要调换。01 到 14 互不依赖，但 15 要收前面发现的缺口，16 要等文件去留定下来，17 必须最后做。

## 重点问题

这些最影响正确性，对应任务里务必处理。

| 编号 | 任务 | 问题 |
|---|---|---|
| R001 | 01 | 文档说工具的敏感参数会脱敏，实际普通工具参数原样进日志 |
| R002 | 02 | 事件表把没有生产者的事件写得像现行功能 |
| R003 | 01 | 取消工具时「结果未知」的安全要求被改没了 |
| R004、R005 | 03 | 队列暂停写成「可能」，续跑权限的比较对象写错 |
| R006 | 13 | 沙箱只保护可写根这一层 `.git` 的边界丢了 |
| R007 | 07 | 远程首次发送的缺口没说清 |
| R008 到 R010 | 06 | Review 固定叫法、统计口径、内置连接名称只读三条规则丢了 |
| R011 | 12 | 「用户的生图请求即授权，不再弹审批」丢了 |
| R012、R013 | 09 | 把没做的提醒写成现状，又引用已删的 demo |
| R014 | 10 | 「关闭的插件不建服务、不轮询、不安装、不上报」丢了 |

## 用户已经定的事

- 精简留在这个 PR，分批提交。
- 允许动「范围」里列出的 `docs/` 之外的文件，只改文字和注释。
- 代码问题只登记到技术债表，另开任务修。
- 学习文档不动，保留 `main` 的版本。
- 工具取消保留原安全要求，并注明代码还没做到。
- 不兼容的工具变更必须换新名字。
- 统计页的 ⓘ 说明是「不写提示文案」的例外，仅限解释统计口径。
- 资源监控浮窗、轮尾「新建／删除」标记按代码现状写。

## 每次开新对话时怎么做

一个对话只做一个任务。文件多，连着做会挤满上下文，后面的质量会下降。任务 04、12、15 超过 210KB，可以分两次做：做完一半先提交，在进度表的「提交」列写明做到哪份文件。

1. 确认在 `文档清理` 分支，`git status` 干净。有没提交的改动，先看是不是上次中断留下的。
2. 读 `AGENTS.md`、本文件、[共同要求](00-共同要求.md)，再读本次的任务单。
3. 逐份改，按[共同要求](00-共同要求.md)检查。
4. 更新上面的进度表和下面的「转交事项」，提交并推送。
5. 汇报后停下，等用户开始下一个任务。

## 转交事项

前面的任务发现、但该由后面任务处理的事记在这里。写清来源、要做什么、源码路径。处理完的行直接删掉。

| 来自 | 交给 | 事项 |
|---|---|---|
| 审核 | 15 | 普通工具的 `sensitiveArgumentPaths` 不生效，参数明文进日志，见 `packages/util/shared/src/runtime-v2/core-events.ts` 的 `loggedToolArguments` |
| 审核 | 15 | 文件工具能读主目录的 `secrets.json`，见 `file-resource.ts` 的 `classifyFileResource`，只有 Bash 沙箱拒读 |
| 审核 | 15 | `scripts/dev-home.mjs` 用旧的 `settings.json` 判断是否初始化过，可能每次启动都覆盖开发版工作区列表，没有运行验证 |
| 审核 | 15 | 只收到取消信号时应记「结果未知」，代码仍记为 aborted，见 `prepared-execution.ts` |
| 01 | 15 | 强制退出前应先输出未完成 flush、lease 和 disposer 的诊断，两条退出路径都没有实现，见 `apps/cli/src/termination.ts`、`apps/cli/src/runtime-v2/host-command.ts` |
| 01 | 15 | `packages/harness-evolution/plugin-sdk/src/tool.ts` 里 `sensitiveArgumentPaths` 的注释写「参数里要在记录中遮住的字段路径」，与实际不符。官方技能的 `references/api/tools.md` 由 `scripts/generate-actspace-docs.mjs` 从这条注释生成，改注释后要重新生成 |
| 02 | 15 | `packages/core/runtime/src/projection/` 的 `LiveProgressHub`（`live-progress.ts`）和 `SessionCursorStream`（`cursor-stream.ts`）没有生产接线，只有测试在用，可以删 |
| 02 | 15 | 工具结果里的 renderer hint 不在 allowlist 或校验不过时被直接丢掉，不记诊断，见 `packages/core/runtime/src/projection/tool-dto.ts` 的 `projectRendererHint` |
| 03 | 15 | 临时（ephemeral）会话没有在 Session Header 或诊断里留标记，只有 CLI 结果带 `persistent`，见 `packages/session/session-journal/src/header.ts`、`session-controller.ts` 的 `createEphemeral`。要不要补由用户定 |
| 03 | 15 | 设置服务只校验 `media.speech.model` 是字符串，不按 `SPEECH_MODELS` 白名单校验，任意值会发给 MiniMax，见 `packages/settings/settings/src/store.ts` |
| 03 | 15 | `actspace-agent pair` 的输出仍提示「也可以手填地址和配对码」，桌面端已经没有手填表单，见 `apps/cli/src/runtime-v2/seed-command.ts` |
| 05 | 15 | 一轮步数打满（`step-limit`）后消息队列暂停，文档已按代码现状改（`packages/core/agent-service/src/task-projection.ts` 的 finish 分支）。如果产品要求是不暂停，那是代码缺陷，要用户定 |
| 05 | 15 | 渲染端源码注释里引用两份 Markdown 规范的章节号多数已对不上（`markdown-editor/core/` 下的 `mermaid.ts`、`inline*.ts`、`keymap.ts`、`outline.ts`，`messages/markdown/` 下的 `smooth-text.ts`、`sanitize-schema`、`lazy-plugins`，`mock/docs-fixture.ts`），这次只改了 `markdown-common/callouts.ts` 和 `paths.ts`。其余应改成按节名引用 |
| 06 | 15 | 设置页 `StatusDot`（`SettingsPrimitives.tsx`）是圆点加文字的叠加写法，违反文案规范 §4「有文字位置的状态只写文字」，改版触及时改成只留文字。原先写在文案规范里，已移出，技术债表里没有 |
| 06 | 15 | 技术债表「renderer / 错误边界覆盖」一行写「见组件规范 §1 的表」，那张逐处清单已换成一段话，改成「§1」 |
| 06 | 17 | R103：本 PR 把不少列表项写成「加粗词 + 全角空格」（`**名称**　`），任务 06 的文件已改回「**名称**：」。其余文件在各自任务里改，任务 17 用 `rg '\*\*　' docs` 全量查一遍（不含 histories、learnings） |
| 07 | 用户 | 子 Agent 列表的「来信：…」摘要和蓝点只在 mock 里出现：桌面主进程拼列表时不带来信（`apps/desktop/src/main/remote-hosts/panels.ts`），本机和远端的真实会话都没有 `lastMessage`。算不算应用缺陷要用户定，任务 15 先登记到技术债表 |
| 07 | 15 | 技术债表缺两项：在 IDE 中打开失败、批量归档部分失败都只写控制台（`App.tsx` 的 `handleOpenWorkspace` 和归档全部）。左侧会话栏规范只写要求，现状要登记到技术债表 |
| 08 | 15 | Space 总览第 9 节和 V1-02 第 10 节删掉的待测项，技术债表里没有：多套 Harness 同时加载的启动耗时和内存占用、各运行环境的空闲卸载时序还没实测；邮件来源的具体邮箱登录和真实投递要在对应环境验证 |
| 10 | 用户 | R084：03 第 2.3 节原文「开发阶段只有一个用户，不做兼容」已改成只写事实（服务独立时没有迁移桌面端保存过的配对凭证和第 1 版密钥）。今后改数据格式是否仍然不做兼容，需要你确认后再写成规则 |
| 10 | 15 | 本机回环 WebSocket 的耗时没有量过（V1-02 第 9 节）；Developer ID 加固包的签名、公证和恢复没有复验，完整应用的服务启动耗时没有复测（V1-03 第 11 节）；Linux、Windows 取进程启动时间未实机验证，原生 Seatbelt 下后台命令清理未做完整实验（V1-04 第 7 节）。核对技术债表里是否都有对应行 |
| 11 | 15 | R043：`scripts/dev-home.mjs` 用 `<主目录>/settings.json` 当初始化标记，但服务只写 `service-settings.json`。正式主目录没有这份文件时，每次 `pnpm dev` 都用正式版的 `workspaces.json` 覆盖开发版的。建议改成只在开发版没有 `workspaces.json` 时复制，或换一个真实存在的标记。`packages/util/shared/src/home-layout.ts` 里的 `settings: "settings.json"` 也没有写入者。文档已写明现状 |
| 12 | 15 | `read_document` 的参数说明（`packages/document/tool-document/src/plugin.ts:124`）和桌面端重新编辑提问的解析（`turn-prompt-draft.ts:18`）仍按 `Attached file: <名称> (<id>)` 文本行写，实际附件已渲染成 artifact 引用行。文档已写明，技术债表要有一行 |
| 12 | 15 | 生图请求阶段失败（含超时）标成可重试（`tool-image-generation/src/node-ports.ts` 的 `imageStageFailure`），而超时时上游可能已经计费。技术债表加一行；现有「图片生成」那行只留「意图校验、子智能体继承」，不加二次审批已写回设计文档第 11 节 |
| 12 | 15 | `packages/fs/tool-fs-search` 的 grep 对工作区内路径带 `--max-filesize 1M`，跳过大文件时结果里不提示。文档已写明，是否要提示由你定 |
| 13 | 15 | R044：文件工具不拦主目录里的 `secrets.json`（`classifyFileResource` 归为 `normal`），只有命令沙箱拒读。权限模型第 9 节和 `SECURITY.md`「读取风险」已写明并指向技术债表，技术债表要有一行；是否把它列为 `protected` 由你定 |
| 13 | 15 | 子智能体规范「已知边界」第三条（真实模型下 fork 的缓存命中、Electron 完整流程没有实机验收）指向技术债表「子智能体与后台任务遗留」，那一节要有对应行 |
| 14 | 15 | `RELIABILITY.md` 删掉了「当前主要缺口」一节。其中「Runtime 的直接测试覆盖不到完整进程的异常退出和各平台的资源释放」在技术债表里要有对应行。 |
| 14 | 用户 | `scripts/acceptance/desktop-layout.mjs` 的说明改成用 desktop 自带的 `playwright-core`（`NODE_PATH=apps/desktop/node_modules`）。模块解析验证过，脚本本身没有在带 Chrome 的机器上跑。 |

## 风险

| 风险 | 办法 |
|---|---|
| 删掉硬约束 | 每个任务自查删除的约束句，任务 17 再全量查一遍 |
| 链接或章节号断掉 | 改之前先查引用，`./scripts/ci.sh` 会查链接 |
| 审核条目本身有错 | 先看源码，不成立就不改并说明 |
| `main` 继续变化 | 平时不合并，任务 17 统一同步 |

出错时，只撤回当前任务还没提交的改动。已提交的用 `git revert`，不改写历史。

## 决策记录

- 2026-12-23：用户确认审核方案，精简留在 PR #260。
- 2026-12-23：原定并行执行，改为单个执行者顺序执行。并行时留下的 8 份半成品已撤回。

## 收尾

按[任务 17](17-全局收尾.md) 删除本目录、去掉索引登记并更新 PR。
