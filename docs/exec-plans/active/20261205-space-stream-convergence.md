# Space 消息流收敛

> 状态：2026-12-05 立项，编排模式，用户外出、授权直接执行（设计规范 → 本计划 → 实现 → Codex 验收）。
> 分支 `fix/space-workdir-hover`，worktree `../actspace-agent-space-hover`（主 checkout 有别的会话在用，不碰）。

## 目标

按 [Space 消息流收敛](../../design-docs/多智能体协作/front-space-消息流收敛.md) 改中栏消息流：派活和自动发的信合成一行、别人发来的话用输入行、成员标签开头一张「任务」卡、提醒和处理过的卡不画、读到的 Space 消息不再以原文画成用户输入、看板任务展开去灰底。视觉以 [space-stream-demo.html](../../design-docs/多智能体协作/space-stream-demo.html)「最终版」为准。

## 必读

- `AGENTS.md`、`docs/REPO_COLLAB_GUIDE.md`
- 设计规范（上面链接），demo 用浏览器打开对照
- 前端包另读：`docs/design-docs/frontend/front-新功能开发清单.md`、`front-视觉token规范.md`、`front-组件与交互模式规范.md`、[Space V1 界面规范](../../design-docs/多智能体协作/front-space-V1-界面规范.md) 第 1、7、8、10 节
- 高频路径：`docs/coding-standards/perf-memory-conventions.md`（消息流每次推送都会重算）

## 不做

设计规范第 9 节：不改投递和叫醒、不改发给 Agent 的文字、不改预览长度、不改动态面板 / 成员面板 / 审批托盘、不合并加入卡、不改普通会话的子智能体来信卡。审批托盘样式和 Space 统一权限还在等用户拍板，本计划不碰。

## 工作包

| 包 | 内容 | 能改的范围 | 依赖 | 执行者 | 理由 |
| --- | --- | --- | --- | --- | --- |
| P1 | 后端和客户端：流水带 `taskId`、客户端认识通知种类 `space` | `packages/util/shared/src/space/message.ts`、`packages/util/shared/src/session/events.ts`、`packages/space/space/`、`packages/space/tool-space/`、`packages/client/client/src/`（含各自测试和 README） | — | Sonnet（原定 Codex） | 契约写得清、文件窄、测试能判对错；Codex 后台启动命令被权限拦下，改派 Sonnet |
| P3 | 看板任务展开去灰底 | `apps/desktop/src/renderer/components/space/panel/BoardPanel.tsx` 及其测试 | — | Sonnet | 一处样式，照着改 |
| P2 | 桌面端消息流：派活行、发出的信行、输入行、外部回复行、「任务」卡、过滤规则、Space 通知在 TurnView 里的画法、mock | `apps/desktop/src/renderer/`（除 `BoardPanel.tsx`） | P1 | Opus | 界面、跨组件判断、要读现有组件找复用点 |
| P4 | 实机验收 | 不改源码；报告写 `tmp/acceptance/space-stream/` | P1–P3 | Codex（GPT-6.1 sol，high） | 用户要求 GPT 参与验收 |

批次：P1 和 P3 并行 → P2 → P4 → 修复（一个问题一个 commit）→ 收尾。每包做完提交一个 commit。

### P1 契约（以此为准，P2 照用）

1. `SpaceMessageIndexEntry` 加 `readonly taskId?: string`（注释：派活时自动发的信才有，值是任务号）。`SpaceDeliverRequest` 的 `kind: "agent"` 分支加同名可选字段。
2. `packages/space/space/src/messages.ts`：`kind === "agent"` 且请求带 `taskId` 时，流水行写入 `taskId`，读回的索引条目带上它；不带就不写这个键。
3. `packages/space/tool-space/src/tools.ts` 的 `assign_task`：`spaces.deliver` 时带 `taskId: task.id`。
4. `BackgroundNotice` 的 `taskKind`（`packages/util/shared/src/session/events.ts`）加 `"space"`；`packages/client/client/src/sessions/chat.ts` 的 `backgroundNotice()` 和 `live/stream-adapter.ts` 的 `isNoticeKind()` 认 `"space"`。效果：被读到的 Space 消息投影成带 `backgroundNotice`（`taskId` 为 `space:<流水 id>`）的消息，和来信、子智能体通知走同一条路。
5. 测试：带 / 不带 `taskId` 投递后索引条目对不对；`assign_task` 发的信带任务号；`chat.ts` 和 `stream-adapter` 各一条：通知种类 `space` 的 claim 产出 `taskKind: "space"` 的通知。
6. 验证：改到的包各自 `pnpm --filter <包> test`、`typecheck`；`pnpm build:deps`。桌面端因为联合类型多了一项而报的类型错误不修，列进报告交给 P2。

### P2 要点（分工计划，实现细节执行者自己读代码判断）

- 过滤规则在 `components/space/model/space-selectors.ts` 的 `conversationEvents`（或它的调用处）：协调 Agent 标签去掉 `remind`、非待处理的 `keep` 和 `proposal`、带任务的信；成员标签去掉看板任务更新（保留看板通知）、带任务的信。认「带任务的信」按设计规范 4.5（`taskId`，旧流水按 5 秒规则），写成纯函数并测。
- 新的行：派活行、发出的信行、输入行（含外部回复行）、成员标签「任务」卡。替换 `DispatchCard`、`MailCard`、`ResultCard`、`ExternalCard`、`StartDivider` 在消息流里的用法；没人再用的组件和测试删掉，`ExternalCard` 里回复状态的逻辑搬到新行里复用。保留每块最外层的 `data-event-key` 和 `useEventHighlight`；被合进派活行的信，动态面板点过来时要落到派活行（成员标签落到「任务」卡）并展开。
- 被读到的 Space 消息（P1 之后是 `taskKind: "space"` 的通知）：在 Space 标签里不画（`SpaceSessionView` 渲染 `TurnView` 时传开关，或在 Space 视图里过滤，执行者选一种）；在 Space 以外按设计规范第 6 节画成 `BackgroundNoticeRow` 一行。输入行展开要的「信的原文」从当前标签已加载的这些通知里按 `space:<id>` 取，用 `useMemo` 跟着 transcript 变，不在每次流式片段里重扫。
- mock：`?mock=space` 场景补上派活信的 `taskId`、成员回信、Space 通知，能在浏览器里看到设计规范里的每种行。
- 只用 token 和现有基础组件（`Button`、`PlainButton`、`EventShell`、`ConversationBubble`、`PartyAvatar`）；不加气泡。
- 验证：`pnpm --filter @actspace/desktop test`、`pnpm typecheck`、`pnpm check:frontend-tokens`、`pnpm check:hot-path-reads`；浏览器 `?mock=space` 截协调 Agent 标签、成员标签各一张（浅色、深色），和 demo「最终版」对照，截图放 `tmp/space-stream/`。

### P3 步骤

`BoardPanel.tsx` 任务展开区（约 43 行，`bg-surface-subtle rounded…` 的框）：去掉底色、圆角和内边距框，「具体要求」「最近进展」直接排在标题行下面，左边和标题文字对齐（和状态图标后的标题同一列）；字号、空状态文字、底行不变。改相应测试的断言（如有）。验证：`pnpm --filter @actspace/desktop test -- BoardPanel`（或该文件所在测试）、`pnpm check:frontend-tokens`、浏览器 `?mock=space` 截一张展开的任务。

### P4 验收清单

隔离环境照 `docs/exec-plans/active/20261204-weekly-acceptance/00-setup.md`（`ACTSPACE_HOME` 等指向 `tmp/acceptance/space-stream/` 下的新目录，DeepSeek 模型，开发版 CDP 9229/9230，助手脚本 `drive.cjs`）；端口被占先报告，不杀别人的进程。逐项截图：

| 编号 | 操作 | 预期 |
| --- | --- | --- |
| A1 | 新建 Space，让协调 Agent 拆两件事给两个新成员 | 加入卡照旧；每件一条派活行，没有单独的「发给 X」信；点开是具体要求，「去看板」高亮任务，「看往来」打开往来气泡 |
| A2 | 打开成员标签 | 开头一张「任务」卡；没有「开始 · T1」分隔行、没有「来自 协调 Agent」信、没有 `<agent_message` 原文；没有「T1 做完」行 |
| A3 | 让协调 Agent 给某成员发一句催进度 | 协调 Agent 标签一条发出的信行；该成员标签一条「来信」输入行，那一轮开头没有原文 |
| A4 | 等成员做完 | 协调 Agent 标签一条「做完一轮」输入行，那一轮开头没有原文；展开有「去它的标签」 |
| A5 | 让成员主动给协调 Agent 发一句话 | 协调 Agent 标签「来信」输入行，展开是全文 |
| A6 | 成员权限设为默认，让它跑一条要审批的命令 | 协调 Agent 标签没有提醒卡；审批托盘和动态里有 |
| A7 | 「留下」卡点「不用」 | 卡片消失，不留灰字 |
| A8 | 建一条「定时」订阅（一分钟后）触发外部消息 | 输入行「定时 · {订阅名} · 外面来的」，下面直接可见回复状态行 |
| A9 | 右栏动态里点派活自动发的那封信 | 落到对应派活行并展开 |
| A10 | 右栏看板展开一条任务 | 具体要求、最近进展平铺，没有灰底框 |
| A11 | （界面上没有入口，见进度记录） | 只能在 `?mock=space` 和单测里看：Space 消息画成一行「协调 Agent 发来消息」 |
| A12 | 深色主题下截协调 Agent 和成员标签 | 无对比度问题、无溢出 |

报告 `tmp/acceptance/space-stream/report.md`：每项通过 / 失败 / 未覆盖，失败写复现和怀疑位置；单列「UI 待用户审」。验收 Codex 不改源码。

## 风险与回退

- 旧流水 5 秒规则认错：只影响显示（一封信被当成派活的信藏起来），动态面板里仍在。回退：去掉旧流水规则，旧数据两样都画。
- `taskKind` 多一项导致别处按种类穷举的代码漏处理：P1 报告列出，P2 补齐；漏了的表现是通知画成默认的一行。
- 每个包一个 commit，出问题按 commit 回退。

## 进度记录

- 2026-12-05：设计规范、本计划写完（c3f9db68）；派 P1、P3（都是 Sonnet，P1 原定 Codex，启动被权限拦下）。
- 2026-12-05：P3 完成（99a49ce1），P1 完成（cae2dbdd，桌面端无类型错误；`BackgroundNoticeRow` 三处要补 space 分支，交 P2）。派 P2（Opus）。
- 2026-12-05：P2 完成（桌面端测试 3745 过、typecheck / token / 高频路径检查过，浏览器 mock 浅深色截图在 `tmp/space-stream/`）；复核时把外部消息的回复行挪到展开原文之后。
- 2026-12-05：P4 第一轮（Sonnet，开发版 Electron 隔离环境）：A1–A8、A10、A12 通过；A9 目标在视口外时不滚动 → 修（7ce8d139）；A11 界面无入口（名册记录进的是 Space 成员标签），改规范第 6 节措辞；顺带修定时消息粗体露 `schedule`。Codex 一轮因启动命令被权限拦下，等用户放行。报告 `tmp/acceptance/space-stream/report.md`。
- 2026-12-05：A9 复验发现贴底时仍不滚，再修 2c806c60（贴底钩子加 release），浏览器 mock 复验全过；桌面端 3751 测试、token / 高频路径 / 文档检查通过。
- 2026-12-05：Codex 实机验收（A + 成员权限 B 组一起，报告 `tmp/acceptance/codex/report.md`）：A9 贴底和中间两种都过；A8 失败——实机定时消息记录里 `name` 就是 `schedule`（后端没名字时记 `sender.id`），上一轮只处理了缺名字 → 修（7d24bb38：名字等于来源 id 也用来源显示名，动态的「A → B」一起改）。
- 2026-12-05：Codex 原生 Computer Use 定向复验 A8、B3 均通过（`tmp/acceptance/codex/recheck-report.md`）；合入 origin/main（渠道 PR #139，旧 ExternalCard 的渠道跳转搬进 ExternalInputRow），本地 `scripts/ci.sh` 与桌面端 3814 测试通过。

## 决策记录

- 2026-12-05：用户在 demo 里选定「最终版」（D 为底 + D4 的输入行），明确不要气泡；派活信靠新字段 `taskId` 认，不靠匹配正文。
