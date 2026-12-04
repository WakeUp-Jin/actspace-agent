# Space V1 前端

把多智能体协作（Space）第一版的界面一次做完：后端补口、桌面接口层、Space 工作台、Space 外的界面（名册、新建会话选 Agent、会话列表、长出 Agent、自进化页、来源账号），最后文档同步和验收。

> 状态：执行中（2026-12-04 用户确认分包和十条产品决定，要求写完计划直接执行，晚上手动验收）。

## 设计和调查

- 界面以终版 demo 为准：[space-v1-demo-final.html](../../../design-docs/多智能体协作/space-v1-demo-final.html)。规则写在 [界面规范](../../../design-docs/多智能体协作/front-space-V1-界面规范.md)（本计划第一步写，执行者以它为准；它和 demo 不一致时听它的）。
- 接口和界面清单：[front-space-V1-接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md)。后端设计：[V1 总览](../../../design-docs/多智能体协作/agent-space-V1-01-总览.md)。
- 后端计划和它的决策记录：[20261204-space-v1-backend](../20261204-space-v1-backend/README.md)。
- 调查（2026-12-04，带文件:行号）：

| 文件 | 回答什么 |
|---|---|
| [research/f1-demo.md](research/f1-demo.md) | demo 的全部界面、交互、文案、动画、需要的字段；第 7 节是 demo 自己没定的 20 处 |
| [research/f2-renderer.md](research/f2-renderer.md) | 现有渲染层的接入点、旧演示代码的去留、侧边对话的复用方式 |
| [research/f3-backend-surface.md](research/f3-backend-surface.md) | 后端服务对照清单，第 9 节缺口 G1–G13 |
| [research/f4-ipc.md](research/f4-ipc.md) | 新 IPC 的七步和范例、实时推送的写法、主进程取服务、检查脚本、mock 场景 |

## 用户定下的十条（2026-12-04）

1. 在 Space 里改成员的模型 = 改这个 Agent 本身的模型，处处生效。
2. 来源账号在全局设置页单独一节；Space 设置只管订阅，选账号时可以顺手新建。
3. 订阅提议「同意」= 打开已填好的表单，保存时建订阅并记为同意；「拒绝」直接结束。提议卡按来源的字段表显示，不写死 GitHub。
4. webhook 签名密钥建好时显示一次明文（带复制），之后只显示「已设置」。
5. Space 标签的右栏 = 动态 / 看板 / 成员 / 库 + 现有会话面板（Review、上下文、子 Agent、文件、终端），会话面板跟着当前标签的会话走。
6. 「我的 Agent」是普通全局 Agent，排名册第一，能改名、能删、能拉进 Space。
7. 新建的 Agent 用底座配置起步；表单只有名字、说明、头像、模型。
8. 「等你决定」：成员身上 = 有待审批；左栏 Space 后的数字 = 审批 + 留下提议 + 订阅提议。
9. 「有结果」和「未读」合成一套：标签点只认后端的「有结果 / 等你决定」，打开标签清掉；「有结果」重启后保留。
10. Space 做完对所有用户开放，删掉开发版开关，不加设置开关。

顺手定的小事：界面文案去掉「Worker」；模型入口只留输入框旁一个；设置页统一失焦自动保存；归档后去掉「去说」这类还能点的入口；每个界面都有加载中和读取失败；删除 Agent 前列出受影响的 Space 和会话。

## 范围

- 包含：清单第 2、3 节的接口和事件，第 5 节的全部界面，上面十条，调查 f3 第 9 节的缺口 G1–G13。
- 不包含：手机端和网页端（第一版不做 Space）、跨机器、Host 一侧条目的自进化策略（另等用户定）、Host 协议新方法。

## 执行模式和执行者

编排模式。主会话派活、审 diff、批次之间重新生成共用文件、跑验证、记进度和决策，不写实现。本机代理连不上外网（2026-12-04 复查仍不通），Codex 用不了，A、B 原定 Codex 改派 Opus。

| 执行者 | 包 |
|---|---|
| 主会话：Claude Opus 5.5 | 编排、审查、生成文件、`pnpm install --offline` |
| Claude Opus 5.5（`opus-worker`） | A、B、C1、C2 |
| Claude Sonnet 5.5（`sonnet-worker`） | 界面规范初稿、D、每批的全量检查 |

## 工作包

| 包 | 做什么 | 能改 | 依赖 | 写法 |
|---|---|---|---|---|
| A 后端补口 | G1 Space 列表全局事件 `observeAll`；G2 `markViewed` 进接口；G3「有结果」落盘；G4 `keepSuggested` 进 `SpaceRecord` + `dismissKeep`；G5 名册 `previewDelete`；G11 密钥建好时返回一次明文；`overview(filter?)` 按 Agent；「等你决定」数量（第 8 条）由 Space 服务算好放进列表项；`ProfileServices` 加 `space.service`、`space.board`、`im.subscription` | `packages/util/shared/src/space/`、`packages/util/shared/src/harness-evolution.ts`、`packages/space/*`、`packages/im/subscription/`、`packages/harness-evolution/harness-engineer/`、`packages/core/runtime/src/startup/profile-services*` | — | 分工 |
| B 桌面接口层 | 三组 IPC（agents / spaces / subscriptions）走七步；Space 和名册的实时推送（照资源监控的 watch：先快照再推变化，窗口关闭退订，Host 重启重绑）；错误转成带 `code` 的结果；新建会话带 `agentId`（主进程按名册只收全局 Agent）；自进化 IPC 收 `EvolutionAgentFilter`；渲染层 `api/<领域>`；mock 默认实现和 `?mock=space` 场景（数据照 demo） | `packages/util/shared/src/ipc/`、`packages/util/shared/src/desktop-bridge/`、`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`apps/desktop/src/renderer/api/`、`apps/desktop/src/renderer/mock/`、`docs/FRONTEND_VERIFICATION.md` | A | 分工 |
| C1 Space 工作台 | 标签栏和星点（只在顶部标签之间飞）、每个标签一条真会话（照 `SideChatView` 的接法，泛化 `SideChatRuntimeValue`）、「信」、结果通知、外部事件和对外回复、提醒卡、留下卡、输入区状态胶囊和审批托盘、右栏四个标签 + 会话面板、Space 菜单 / 说明 / 设置页（含订阅表单和提议卡）、归档删除确认、已归档只读、左栏 Space 分区；删开发版开关和全部演示代码 | `apps/desktop/src/renderer/components/space/`（`roster/` 除外）、`WorkbenchLayout.tsx`（先抽 hook，控制在 500 行内）、`lazy-pages.tsx`、`right-panel/side-chat/`、`apps/desktop/src/renderer/test/space-*` | B | 分工 |
| C2 Space 外的界面 | 名册页、详情（配置只读、名下记录）、新建 / 编辑 / 删除（带影响预览）、「我的 Agent」；新建会话选 Agent（草稿上带 `agentId`，沿 `handleCreateSession` 链传）；会话列表行首头像；普通会话长出 Agent（起名、头部常驻、留下）；自进化页 Agent 筛选；设置页「来源账号」 | `components/space/roster/`、`Sidebar.tsx`、`components/sidebar/`、`App.tsx` 里新建会话那条链、自进化页和设置页的组件、对应测试 | B | 分工 |
| D 文档和验收 | 前端规范文档同步（左栏规范：行首头像）、旧工作台设计文档按清单第 6 节改、清单状态行；浏览器 mock 验收（浅色、深色、窄屏）；Electron 实机验收（agent-desktop）；history | `docs/` | C1、C2 | 步骤，见 [d-acceptance.md](d-acceptance.md) |

批次：

```
批 0：主会话派 Sonnet 写界面规范初稿，主会话审；同时开始 A
批 1：A
批 2：B
批 3：C1、C2 同时做
批 4：D
```

- C1、C2 不改同一个文件。共用的东西（`components/space/avatar/`、`model/` 的类型和取数 hook）归 C1；C2 只读。C2 需要 C1 的组件或 hook 改动时写进报告，主会话协调。
- `Sidebar.tsx` 归 C2；左栏 Space 分区只改 `SpaceSidebarSection.tsx`（C1）。`lazy-pages.tsx` 归 C1，C2 要加懒加载页面写进报告。

每批结束：审 diff；重新生成共用文件（`node scripts/generate-desktop-build-graph.mjs`、`pnpm generate:plugin-loader`、`pnpm gen:contract-matrix`、`node scripts/generate-shared-modules.mjs`、`pnpm generate:actspace-docs`）；派 Sonnet 跑全量检查；记决策；本地提交。

## 共同规则

写进每个执行者的任务说明。

1. 先读 `AGENTS.md`、本文件、界面规范、自己相关的 research 文件。
2. 只改「能改」列出的范围。要改别人的文件时停下，写进报告。
3. 不运行 `pnpm install`、不改生成文件；共用构建用 `sh tmp/build-lock.sh <命令>`。
4. 不提交、不推送、不改本计划。
5. 界面只用 token 和 `ui/` 原语；界面层只经 `api/<领域>` 调主进程；不引入状态库；实时事件经过的代码工作量不随会话长度增长；密钥不进界面层。
6. 给用户看的文字照 demo 和界面规范，不出现「Worker」「Actor」「spec」。
7. 命令输出只看结尾，长输出写进 `tmp/`。
8. 交回：改了哪些文件；跑了哪些验证和结果；和本计划不一样的地方及原因；没做完的。报告写到 `tmp/reports/space-front-<包>.md`。

## 验证方式

- A：各包 `pnpm --filter <包> test`、`pnpm typecheck`；新方法各有测试（列表事件、`markViewed` 后状态回空闲、重启后「有结果」还在、`dismissKeep` 后不再出现、`previewDelete` 列对 Space 和会话、密钥只在创建结果里出现一次、`overview({agentId})` 只数这个 Agent）。
- B：`pnpm check:ipc-channels`、`check:renderer-bridge`、入参检查测试、主进程处理器测试（错误码、`agentId` 拒局部 Agent）、mock 场景能在浏览器打开。
- C1、C2：`pnpm typecheck`、`pnpm test`、`check:frontend-tokens`、`check:frontend-theme`、`check:renderer-bridge`；浏览器 `?mock=space` 截图对照 demo，浅色、深色、窄屏。
- 每批：`pnpm typecheck`、`pnpm test`、`pnpm test:scripts`、`pnpm lint`、`pnpm check:docs`、`pnpm check:packages`、`pnpm check:ipc-channels`、`./scripts/ci.sh`。
- D：清单见 d-acceptance.md，包括 Electron 实机走一遍：建 Space、派活、标签星点、看板、留下、归档取回、新建会话选 Agent、自进化页筛选、来源账号。

## 风险

| 风险 | 缓解 |
|---|---|
| 多个标签各开一条会话，渲染和内存变重 | 只给当前标签挂完整会话视图；其他标签只读后端推的状态；成员行 `memo` |
| `WorkbenchLayout.tsx` 超 500 行 | C1 先把 Space 分支抽成 hook 再加功能 |
| Host 重启后监听丢失 | B 照自进化的写法在 `runtime-registry` 启动时重绑，测试覆盖 |
| C1、C2 同时改左栏 | 文件归属见上；共用的东西归 C1 |
| 星点动画在不在顶部标签之间以外的地方出现 | 界面规范写死；D 验收专门看 |

## 进度记录

- [x] 2026-12-04：终版 demo 确认；四份调查；十条产品决定和分包确认。
- [x] 批 0：界面规范（`front-space-V1-界面规范.md`，21 节；清单第 8 节逐条写了结论）
- [x] 批 1：A（本地提交 1b894440；后端 23 个包的 test 和 typecheck、test:scripts、各项 check 都通过）
- [x] 批 2：B（typecheck、lint、桌面测试 3440 项、check:ipc-channels 213 个、check:renderer-bridge 通过）
- [x] 批 3：C1、C2（tsc 0 错误；桌面 vitest 3639 通过；tokens、theme、renderer-bridge、lint 通过）
- [x] 批 4：D（文档同步；全量检查和 ci.sh 通过；浏览器 mock 验收 17 项；Electron 实机因为 agent-desktop 没有辅助功能和录屏授权没跑，留给用户手动验）
- [x] 验收后修复：webhook 真实地址、对外回复重试、mock 下的自进化页、窄窗口的审批托盘
- [ ] 用户 Electron 手动验收（清单见 history）；之后收尾：删本计划、开 PR

## 决策记录

- 2026-12-04：本机代理连不上外网，A、B 由 Codex 改派 Opus。
- 2026-12-04 界面规范（主会话审过，按最简单、和后端一致的做法定，标「（建议）」）：
  - 库不做「添加」和应用内预览，点文件在 Finder 中显示；
  - 「我的 Agent」按名册 `origin` 为迁移识别；
  - 成员面板去掉「已移出」组，移出的记录从名册详情进；
  - 提醒卡 = 结局为等审批的结果通知；
  - 去掉待办环和擅长标签；
  - 已删除的 Agent 名下的会话显示灰头像、只读。
- 2026-12-04 批 1（A）：
  - 「有结果」不再存在内存集合里，改成从事实推出：最近一轮正常结束、而且用户没看过那一轮。看过的轮次记在 `spaces/<id>/viewed.json`。顺带修了重启时回放日志、把所有会话都标成「有结果」的问题。
  - `awaitingDecision` 按条数算：没处理的审批请求 + 留下提议 + 订阅提议；Space 归档后为 0。
  - 生成的密钥在 `create`、`update`（重新生成）、`saveAccount`、`decideProposal(approve)` 的返回里各带一次。
  - `SpaceRecord` 加 `keepDismissed`；Space 的订阅视图加 `listProposals`。
- 2026-12-04 批 2（B）：
  - 通道常量在 `packages/util/shared/src/runtime-v2/fixed-renderer.ts`（通道表本来就在这里），批准超出「能改」范围。
  - 「只收全局 Agent」的规则抽成 `refuseNewSessionAgent`（`shared/src/ipc/space.ts`）。命令行 Host 那份规则相同，没改。
  - 远程 Host 协议没有 `agentId`：同时带 `hostId` 和 `agentId` 的新建会话直接拒绝。
  - 「留下」就是 `agents.promote`，没有单独的 `spaces.keep`。
  - 推送的事件可能和快照重复，组件按 id 幂等合并。
  - 渲染层的调用出错时抛 `SpaceCallError`，用 `isSpaceCallError` 判断。
- 2026-12-04 批 3：
  - C1 中途遇到 API 每日额度错误（402），已经从中断处恢复。
  - C2 做完：桌面测试 3508 条通过。
    - 偏离：Agent 名写在会话标题后面，头像占行首 marker 位；名册页没有「拉进 Space」，从 Space 的加成员拉。
    - 没做：名下记录的「更多」、订阅在用数（后端没给这两样）。
  - C2 做完后，`Sidebar.tsx` 交给 C1：左栏只留 Space 分区里的「+」新建 Space。
  - C1 做完，外壳接线抽成 `components/space/use-space-shell.tsx`，`WorkbenchLayout.tsx` 480 行。顺带修了两处：
    - `view-store` 的 `panelOf` 每次返回新对象，打开 Space 白屏；
    - 待处理卡排序用的哨兵时间算错。
  - C1 和界面规范不一样的地方：
    - 没有终端面板（真实 App 里本来就没有）；
    - 窄窗口沿用现有 `use-panel-layout` 的阈值；
    - 「你停下了这一轮」没有数据来源，没做。
  - 后端缺口留给后续：
    - 对外回复的「重试」没有接口；
    - webhook 地址是占位；
    - 审批数量变化没有事件；
    - 库文件没有产出者字段；
    - 信的正文只有 80 字预览。
  - 左栏顶部的「新建 Space」按钮没删：C1 改 `Sidebar.tsx` 时被权限拒绝，留给用户决定。
- 2026-12-04 批 4 和验收后修复：
  - 订阅的读回视图加只读字段 `endpoint`，由来源插件现算；没启用时不给，也不含密钥。
  - 订阅服务加 `retryReply`：用同一个 replyId 重发，只有发送失败的回复能重试，其他情况拒绝并写明原因。
  - 还没做的：
    - 审批数量变化没有专门的事件，托盘在状态变化时重读；
    - 「你停下了这一轮」没有数据来源；
    - 信的正文只有 80 字预览；
    - 订阅服务和 im-webhook 之间没有跨包集成测试。
