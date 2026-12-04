# Space V1 后端

把多智能体协作（Space）第一版的后端一次做完：每个 Worker Agent 用自己的 harness、名册、按 Agent 的自进化、Space 和协调 Agent、Agent 之间的消息、共享看板、订阅模块和五种来源。

> 状态：执行中（2026-12-04 用户确认分工，并要求写完计划直接执行）。

## 设计和调查

- 设计：[V1 总览](../../../design-docs/多智能体协作/agent-space-V1-01-总览.md) 和它链到的 V1-02 到 V1-06、[概念决策](../../../design-docs/多智能体协作/agent-space-概念决策.md)。
- 调查（2026-12-04，写本计划前做的，带文件:行号）：

| 文件 | 回答什么 |
|---|---|
| [research/r1-main-sites.md](research/r1-main-sites.md) | 写死 `main` 的地方、一轮运行的调用链 |
| [research/r2-harness-cost.md](research/r2-harness-cost.md) | 多装一套 harness 的耗时和内存（实测约 0.22 秒、1 MB） |
| [research/r3-v3-texts.md](research/r3-v3-texts.md) | V3 文本登记表是 Host 全局一份 |
| [research/r4-host-singletons.md](research/r4-host-singletons.md) | Host 侧只有一份的条目和解耦办法 |
| [research/r5-wake.md](research/r5-wake.md) | 四种情况下叫醒会话 |
| [research/r6-session-records.md](research/r6-session-records.md) | 会话归属记录、文件头字段、列表过滤 |
| [research/r7-evolution-path.md](research/r7-evolution-path.md) | 自进化写入路径按 Agent 分开的 19 个改动点 |
| [research/r8-new-packages.md](research/r8-new-packages.md) | 新包的登记清单和范例（后台任务三件套） |
| [research/r9-sources.md](research/r9-sources.md) | 五种来源用的库和限制 |

## 范围

- 包含：V1 总览第 2 节「做」一列里的后端部分，加上调查后补的两项（文本登记表按 Agent 分开、Host 侧条目按三种做法解耦，见 B）。
- 不包含：界面和界面接口（IPC）、实时事件推给界面、手机端和网页端、跨机器。界面接口在前端计划里做，等 demo 定稿。后端服务的方法按 [接口与界面清单](../../../design-docs/多智能体协作/front-space-V1-接口与界面清单.md) 第 2、3 节准备好，前端计划只做 IPC 这一层。

## 写计划时定下的小决定

用户 2026-12-04 说「按你的建议来」。

1. 用户按停止的那一刻信箱里恰有没读的来信，不马上重跑；下一封新信来时一起处理。
2. 「连续两次没跑完就等用户」对所有会话生效，不只 Space。用户停止不算失败；正常结束、用户发消息、解除暂停都清零。
3. 每个 Agent 的 harness 第一次用到时装上，闲置 10 分钟卸掉；不限制同时装几套。
4. 一个 Agent 的 harness 起不来，只挡住这个 Agent 的会话，错误写清是哪个 Agent、为什么；底座和别的 Agent 照常。
5. 插件的状态不放模块级变量（同一个产物在几套 harness 之间共用模块，r2 第 3 条）。新包都有测试：同一个插件装两份，状态互不影响。
6. 信箱有没读的来信时，会话不保持打开；叫醒时再打开。

## 执行模式和执行者

编排模式。主会话派活、审 diff、跑验证、写进度和决策，自己不写实现。按「合适就给 Codex」分：接口已写清、改动范围窄、能用测试判断对错、有现成代码可照抄的给 Codex；要在不熟的代码里做判断、错了返工贵的给 Opus。

| 执行者 | 包 | 怎么启动 |
|---|---|---|
| 主会话：Claude Opus 5.5 | 编排、审查、批次之间重新生成共用的生成文件、`pnpm install` | 当前会话 |
| Claude Opus 5.5 | A1、A2、B、D2、I | Agent 工具，类型 `opus-worker` |
| Codex（GPT-6.1 sol） | S、C、D1、E、G（xhigh）；H1、H2、F（high） | `hc run --bg`，交互式、完全访问，命令见下 |
| Claude Sonnet 5.5 | J，以及每批结束的全量验证 | Agent 工具，类型 `sonnet-worker` |

```sh
hc run --bg --name space-<包> --cwd <本 worktree> /bin/sh tmp/codex.sh -c model_reasoning_effort=<high|xhigh> \
  "先读 AGENTS.md 和 docs/exec-plans/active/20261204-space-v1-backend/README.md「共同规则」，再读你的包文件并照做。报告写到 tmp/reports/space-<包>.md，做完或卡住时把要点写进 tmp/reports/space-<包>-notes.md（主会话是后台任务，没有 herdr 窗格，会去读）。"
```

`tmp/codex.sh` 用绝对路径的 nvm codex，带 `--disable hooks` 和代理（V3 的教训：hc 起的进程不继承当前 PATH）。主会话用 `hc wait`、`hc read` 看进度；返工用 `hc send` 发回同一个会话。

## 工作包

| 包 | 做什么 | 执行者 | 写法 | 文件 |
|---|---|---|---|---|
| A1 | 契约和骨架：共用类型和服务接口、主目录路径、全部新包的骨架和登记、新依赖声明 | Opus | 分工 | [a1-contract.md](a1-contract.md) |
| A2 | 多套 harness：Harness 控制按 id 装卸、空闲卸载、按 id 拦截；每一轮按会话归属取 harness | Opus | 分工 | [a2-harness-multi.md](a2-harness-multi.md) |
| S | 会话归属：`session/agent-set` 记录、文件头 `space` 字段、新建会话带 `agentId`/`space`、列表过滤、回退保留、统计库加列 | Codex xhigh | 分工 | [s-session-owner.md](s-session-owner.md) |
| C | 叫醒：冷会话、暂停、用户停止、重启；连续失败计数 | Codex xhigh | 分工 | [c-wake.md](c-wake.md) |
| B | Host 侧解耦：文本登记表按 Agent 分；行为类 Host 行搬进 harness；资源类加按 Agent 适配层；引擎类按 Agent 路由；`hostPatch` 收窄 | Opus | 分工 | [b-host-decouple.md](b-host-decouple.md) |
| D1 | 名册服务、局部和全局、留下；Agent 读自己的记录 | Codex xhigh | 分工 | [d1-roster.md](d1-roster.md) |
| G | 订阅模块：来源接口、来源账号和密钥、事件存储和去重、交给协调 Agent、回复和重试、提议 | Codex xhigh | 分工 | [g-subscription.md](g-subscription.md) |
| H1 | 来源：飞书、邮件 | Codex high | 分工 | [h-sources.md](h-sources.md) |
| H2 | 来源：定时、GitHub、webhook | Codex high | 分工 | [h-sources.md](h-sources.md) |
| D2 | 按 Agent 自进化：仓库 `agents/<id>/`、批准状态按 Agent、共享包检查、Harness 工程师按 Agent、普通会话长出 Agent、旧成果搬进「我的 Agent」 | Opus | 分工 | [d2-evolution-per-agent.md](d2-evolution-per-agent.md) |
| E | Space 服务和成员、Space 插件、消息投递、结果通知、归档删除、重启扫描 | Codex xhigh | 分工 | [e-space-messages.md](e-space-messages.md) |
| F | 看板服务和工具、通知带进对话；`reply_external`、`propose_subscription` | Codex high | 分工 | [f-board.md](f-board.md) |
| I | 给模型看的文字：协调和 Worker 的提示、工具说明、结果通知和外部事件的固定文字、工程师提示词 | Opus | 分工 | [i-texts.md](i-texts.md) |
| J | 说明文档同步、全量检查、照清单验收 | Sonnet | 步骤 | [j-acceptance.md](j-acceptance.md) |

批次（只来自真实的依赖和文件归属）：

```
批 1：A1、A2、S、C 同时做
批 2：B、D1、G、H1、H2 同时做
批 3：D2、E 同时做
批 4：F
批 5：I
批 6：J
```

- A1 只建骨架和接线，新包的内部留给后面的包。所以批 2 以后的包只改自己包内部，不碰 `plugin-catalog.ts`、`core/runtime/package.json` 这类共用文件（B 除外，见它的包文件）。
- A2 按 S 定下的字段名读会话归属（共同契约第 2 条）。两个包同时做，A2 的这一步放在最后，S 先交字段。
- B 在 D2 之前：D2 要用按 Agent 分开的文本登记表。
- E 在 C、S、D1 之后：叫醒、归属、名册都要用。
- F 在 E 之后：都改 `tool-space`。
- I 在 F 之后：提示和工具说明按做出来的行为写，也改 `tool-space`。

每批结束时主会话做四件事：

1. 逐个审 diff，不只看测试过没过。问题退回原执行者；同一个 Codex 包退回两次还不行，改派 Opus。
2. 重新生成共用的生成文件，派 Sonnet 跑全量验证。
3. 把执行者报告里「和包文件不一样的地方」写进决策记录。
4. 本地提交这一批，作为下一批的审查基线。全部做完再推送、开 PR。

## 共同契约

A1 落成代码，其余包照用。不够用时报告主会话，不在自己包里另造一份。

1. **Agent 的 harness id 就是 agentId**（`agt_` 开头）。底座和协调 Agent 用 `main`。
2. **会话归属**：可变记录 `session/agent-set`，内容 `{ ownerAgentId: string | null }`；会话投影上的只读字段 `ownerAgentId?: string`。没有记录的会话属于底座。
3. **Space 归属**：文件头可选字段 `space: { spaceId: string; role: "coordinator" | "worker" }`，不可变。
4. **新建会话**：入参多两个可选项 `agentId`、`space`。`agentId` 写成第一条 `session/agent-set`。
5. **叫醒**：`wakeSession(sessionId, { resumePaused?: boolean })`，冷会话先打开再叫醒（C）。打开时用哪个模型，由调用方经端口给出（E 用名册接上）。
6. **交给协调 Agent**：Space 服务提供 `deliver(...)`，订阅模块只经它投递外部事件（G 用，E 实现；批 2 时 G 用假的实现测试）。
7. **主目录**：`agents/<agentId>/agent.json`、`spaces/<spaceId>/{space.json, board.jsonl, messages.jsonl, subscriptions.json, events.jsonl, library/}`，都经 `HOME_LAYOUT` 和 `homePath` 取。
8. **追加式存储**：`board.jsonl`、`messages.jsonl`、`events.jsonl` 用 A1 抽出的通用追加存储（照 `SelectionStore`：顺序号、校验、串行写、截掉写了一半的尾行）。

## 共同规则

写进每个执行者的任务说明。

1. **只改自己包文件里「能改」列出的文件。** 要改别人的文件时停下，在报告里写明要改什么、为什么，由主会话在批次之间处理。
2. **契约以 A1 的产物为准。**
3. **生成文件只由主会话在批次之间重新生成**：`pnpm-lock.yaml`、契约矩阵、桌面构建图、`plugin-loader`、`actspace-docs` 的生成部分、共享模块表。执行者不运行 `pnpm install`。
4. **共用的构建要拿锁**：`pnpm build:deps` 和任何会写别的包 `dist/` 的命令用 `tmp/build-lock.sh <命令>`。只构建、测试自己的包不用拿锁。
5. **别人的文件报错不修。** 过一会儿重跑；还错就写进报告。
6. **不提交、不推送、不改本计划。**
7. **命令输出只看结尾或失败的部分。** 长输出写进 `tmp/` 下的日志。
8. **状态不放模块级变量**（小决定第 5 条）。
9. **给模型看的新句子先写草稿**，放在各包的 `texts.ts`（照 V3 的文本登记），I 统一改。
10. **交回四样东西**：改了哪些文件；跑了哪些验证、结果；和包文件不一样的地方及原因；没做完的部分。

## 验证方式

- 每个包：包文件里的验证命令。
- 每批结束：`pnpm typecheck`、`pnpm test`、`pnpm test:scripts`、`pnpm check:docs`、`pnpm check:packages`、`pnpm check:plugin-catalog`、`pnpm check:desktop-build-graph`、`pnpm check:home-layout`、`pnpm check:hot-path-reads`、`pnpm check:service-access`、`pnpm check:core-events`、`pnpm lint`，全部通过。
- 批 3 结束：端到端一次（Sonnet 写测试或脚本跑）：建一个 Space，协调 Agent 派活给一个冷的 Worker Agent，Worker 被叫醒、用自己的 harness 跑完一轮，协调 Agent 收到结果通知。
- 批 6：J 的清单。

## 风险

| 风险 | 缓解 |
|---|---|
| 多套 harness 后，底座的行为悄悄变了 | A2 加回归测试：没有任何 Agent 时，每一轮用的 harness、租约和现在一样；B 加测试：只有底座时请求逐字节不变 |
| 文本登记表按 Agent 分开后，Host 代码（会话标题、后台任务）拿不到文本 | B 规定 Host 代码取底座那一份；装载测试覆盖 |
| 冷会话被叫醒时模型不对 | C 的叫醒带模型准备端口；E 接名册；端到端测试检查用的是 Agent 的模型 |
| 一个 Agent 的修改影响到别的 Agent | D2 的共享包检查在提交和合并时各查一次；测试：两个 Agent 共用一个包，A 改它被拒并提示复制 |
| Codex 不合仓库写法，或挑省事的做法 | 包文件写明照哪段现有代码；主会话逐包审 diff；退回两次改派 Opus |
| 飞书长连接在高并发时丢事件 | H1：收到只存、立即返回，回复异步发（r9） |

## 进度记录

- [x] 2026-12-04：设计确认（V1-01 到 V1-06，Q1–Q10），九份调查，分包和执行者确认。
- [x] 批 1：A1、A2、S、C（本地提交 7cfd1cf6；Sonnet 全量检查通过，test:scripts 两处由主会话修）。
- [x] 批 2：B、D1、G、H1、H2 + 主会话派的接线（本地提交见 git log；Sonnet 全量检查后修了 6 处，`./scripts/ci.sh` 通过）。
- [x] 批 3：D2、E + 主会话派的接线；端到端（`runtime/src/space-e2e.test.ts`，真实 Host 启动）通过（本地提交 f9f9430e；test:scripts 进程级用例另修）。
- [x] 批 4：F（改派 Opus）；端到端加了派活、看板通知、各类会话的工具列表（Sonnet 全量检查通过）。
- [x] 批 5：I（各包测试、typecheck、lint 通过）。
- [x] 批 6：J（文档同步、19 项验收 18 过；第 17 项和另两处产品问题由 Opus 修好后全过；`pnpm test`、`test:scripts`、`./scripts/ci.sh` 全绿）。
- [ ] 收尾：PR（等前端一起，或用户另定）。

## 决策记录

- 2026-12-04：界面接口（IPC）和实时事件推给界面放进前端计划，等 demo 定稿。后端服务方法照接口清单准备。
- 2026-12-04 批 1：
  - 主会话是后台任务，没有 herdr 窗格，执行者把通知写进 `tmp/reports/space-<包>-notes.md`，不用 `hc send`。
  - S 实际要改的文件比包文件多（共享类型、`runtime/src/projection`、`agent-service/src/application.ts`、`rewind-cut.ts`、桌面 `runtime-v2/fixed-renderer-ipc.ts` 等），主会话批准扩围。
  - 叫醒的准备不走单独端口：`wakeSession(id, { resumePaused, prepare })` 每次调用时传入 `prepare`；重启扫描是 `wakePendingSessions(ids)`。
  - 新建会话：`createMainSession` 加第六个可选参数 `ownership: { agentId?, space? }`；改归属用 `updateSessionOwner`；按 Agent 或 Space 查会话用 `listSessionsByAgent` / `listSessionsBySpace`。
  - Space 角色存在统计库的 `index_state`，不加第三列，数据库不升版本。
  - A1 的类型和接口：
    - shared 里只放服务 id，`serviceKey` 由提供服务的包自己建。
    - `SourceHost` 加 `configuration()` / `onConfigurationChange()`。
    - 追加存储是新库包 `@actspace/append-store`，租约改成可选注入。
    - roster、space-board、space 三个服务进了 `DEFAULT_HARNESS_SHARED_SERVICES`，所以它们不能注入 `agent.runtime`（会成环），E、F 用到运行时就在调用处 `getService`。
  - A2：
    - Agent 的 harness 在第一次 `acquire` 时自动装载；装载失败下次重试。
    - 底座起不来只挡 `main`。
    - 非 main 不写全局批准状态，留给 D2。
  - 留给后面批次：
    - `agent-runtime-plugin.ts` 的重启通知还在用同步 `wake`，交 D2 改成 `wakePendingSessions`。
    - Space 拿到 AgentService 的接线交 E。
    - 同一 revision 卸载后再装回会重复写插件清单统计行，交 D2 去重。
- 2026-12-04 批 2：
  - 共同契约改了三处，由主会话在 shared 里改：
    - `ExternalEvent.subscriptionIds`（必填）：来源按每条订阅过滤后，填上命中的订阅 id。
    - `SourceField.generate`：secret 字段空着保存时，由订阅模块生成随机密钥。
    - `SubscriptionChange` 加 `reply` 变体：回复外部时，发送中、已发、失败三种状态。
  - 订阅：
    - 同一事件命中同一 Space 的几条订阅时只投一次，按创建顺序取第一条为主订阅，回复也用它。
    - 外部事件的正文包装用订阅模块导出的 `formatExternalEvent`。
    - E 的 `deliver` 按 `(spaceId, event.id)` 幂等。
    - 密钥经 Host 端口 `actspace.host.subscription` 读写，由桌面的 SettingsStore 提供，订阅模块不直接读写 `secrets.json`。
  - 来源：
    - 飞书的 handler 最多等 `receive` 2 秒，正常情况下先存再确认。
    - 邮件用持久化的 replyId 加固定 Message-ID 防止重复发信。
    - webhook 第一次分配端口后存下来，重启后地址不变；端口被占时报错，不悄悄换。
  - 名册：
    - `assertCanOwnSession`、`listLocalAgents` 是 roster 包的辅助函数，不进 shared 接口。
    - 删除 Agent 时不删它的会话，归属保留。
    - 「读自己的记录」的工具在 F 注册到 tool-space，Agent 直聊也能用。
  - B：
    - `english-learning` 留在 Host（只有 Host 侧入口，搬进 harness 没有好处）。
    - `context-files` 不加 harnessId，它已经登记到所在 harness 自己的那张文本表。
    - 用户已有的 `hostPatch` 如果替换的是搬走的行，升级后会装载失败、走回退，要写进升级说明。
  - 接线：
    - 两边都装的 `llm-service`、`context-texts`，bundle 补丁只改 harness 那份，Host 自己用的那份保持内置。Host 侧那份也要能替换，现在还没有路径，记为后续（显式指定 Host 一侧的重启生效补丁）。
    - 本次启动被关掉的 Host 行（没有密钥端口时的订阅组），选择里的替换副本只记录（`HOST_REPLACEMENT_WAITING`），等有端口的 Host 再生效。
    - CLI、无头、远程 Host 没有密钥库，整组订阅插件关掉，并记一条 `SUBSCRIPTION_UNAVAILABLE`。
    - `JsonlSessionStorage.listSessionIds()` 不再顺手建目录。
    - 投影注册表加 `seal:false` 的只读用法。
  - 规模测试 `*.scale.test.ts` 专指会话日志在 1k 和 10k 事件上读取量相同的测试。订阅模块的事件量测试改名为 `events.volume.test.ts`，不登记。
- 2026-12-04 批 3：
  - E（Space）：
    - 外部事件正文由订阅模块用 `formatExternalEvent` 排好放进 `text`，Space 原样放进信箱，避免 subscription → space → subscription 成环。
    - 删除 Space：删 Space 目录和记录、删局部 Agent；协调、局部、全局成员会话都归档并停住，会话文件保留。真正删除会话文件，等通用的「删除会话」功能一起做。
    - 角色提示和 Space 补充用同一个按 scope 的上下文来源，经 `context.assembly` 输出；Space 工具登记在 harness 注册表，每次请求按 Space 和角色过滤，普通会话看不到。
    - `SpaceSessionContext` 不含成员状态，状态经 `Space.get/observe` 取。
    - `AgentModelRef.connectionId` V1 不接：`ModelKey` 已能定位模型，`TaskConfiguration` 不改。
    - `SpaceManager.start()` 在 Host 的 `agent.runtime` 挂载后由启动层调一次；晚装载时插件自己调。
  - D2（按 Agent 自进化）：
    - 复制整包用 `copy: ["bundle:<包名>"]`，不加新工具。`copyBuiltin` 加 `profile` 参数（修了 Agent 复制内置插件会启用到底座根 `harness.yml` 的问题）。
    - 迁移时用户的 `hostPatch` 跟着选择记录搬进「我的 Agent」，在 Agent 那里不起作用；底座回到官方。迁移由 `launchWithFallback` 默认触发。
    - 工程师的目标 Agent 编进运行 id：`<runId>@<agentId>`（会话文件头只认 `runId`）。
    - 名册里删掉的 Agent 留下的目录，由合并时一并提交，不拦合并。
    - 普通会话长出 Agent 时，交接直接给打开的日志追加 `session/agent-set`。
  - 接线（主会话派 Opus）：Space 启动、Covers、Space 会话只读准入、同一 git 仓库第二个 Worker 开工作树、Agent 自写插件登记新投影（D2 原来做成「不支持」，按「所有插件都能改」改成封存后可追加新 id）、工程师按 Agent 的统计。结果：
    - 只读准入是 `space.service` 上的一个视图（agent-service 的 `admission.ts` 定义），按 Space 当前记录判断；拦 `submit`、`resume`、`wakeSession`、`submitTask`、`rewindAndSubmit`、`taskCommand`（快照、停止放行）；`wakePendingSessions` 遇到只读会话跳过。没有提供方的 Host 放行。
    - 工作树：Host 可选端口 `worktrees`，桌面实现。Space 有显式 git `workDir` 时，第一个 Worker 和协调会话用原目录，之后的 Worker 各开工作树；说明写进模型上下文一行，不走信箱（会多叫醒一次）。删除 Space、移除成员时不删工作树。没有端口的 Host 用原目录并记日志。
    - 投影封存后允许追加新 id，新 id 只对之后打开的会话生效；已有 id 按形状（键和 `stateVersions`）判断，形状不同拒绝并写清原因，形状相同沿用先装上的实现。**后续**：一个 Agent 改已有投影的逻辑（形状不变）目前不生效，要按 harness 分投影注册表才能支持，写进 V1-02 9.1 待办。
    - 统计查询加 `agentId`（`main` 是底座：没有归属、也不是协调会话），工程师按目标 Agent 查；底座的概览从此只看底座。按小时的运行时表没有会话维度，不受筛选影响。
  - 进程级测试：Host RPC `sessions.create` 加可选 `agentId`（只接受名册里的全局 Agent），plugin-edit / host-roundtrip 用例改在 Agent 会话里做（本地提交 c003d6c6）。
  - **等用户定**：Host 一侧条目（引擎类 10 项、资源类 15 项、外壳 3 项，清单见 `tmp/reports/space-b3-scripts.md` 第 5 节）被 Agent 的修改碰到时，现在一律 `check-failed`，写明「整个应用只有一份，每个 Agent 的自进化只能改它自己的 harness」。这和「所有插件都能改」冲突，但设计 8.2「不设全局层、只对这个 Agent 生效」对引擎类做不到。要问用户：引擎类和外壳是否永远不让 Agent 改；两边都装的 `llm-service`、`context-texts` 的 Host 那份要不要能替换；资源类里哪些先搬进 harness。
- 2026-12-04 批 4：F 原定 Codex，本机代理连不到外网（Codex 重连 24 分钟没成功），停掉后改派 Opus。
  - 看板通知的版本号是「最近一次影响通知的变更序号」，任务变化不改它；通知全撤回时输出一句「没有有效的通知」。
  - 长度上限：任务标题 200、详情 20000、备注 2000、通知 2000 字符。
  - `space-board` 注入 `actspace.host.session` 取数据根目录。
  - `im.subscription`、`session.transcript` 进了 harness 共享服务清单，也是可选 Host 服务；tool-space 调用时取，没有时工具返回写明原因的错误（headless/CLI 没有订阅模块）。
  - Space 包的测试加了真实看板下的结果通知用例（`space/src/test/board-result.test.ts`）。
  - `session-transcript` 加子路径导出 `./query`：tool-space 从根入口导入会把 `@actspace/prompt` 打进 space-tools 产物。
- 2026-12-04 批 5：
  - 看板服务原来写死的英文错误挪进 `space-board/src/texts.ts` 改成中文；space-board、subscription 插件注入 `context.texts`。
  - D2 的固定文字走 plugin-manager / harness-repo 的文本登记，没有登记表时用默认文字。
  - HEAD 上本来没格式化的 12 个老文件没跑格式化（会产生上千行无关 diff）。
  - 工程师提示词里「子 Agent」指 `agent` 工具派出的帮手，不是 Space 概念，保留。
  - 发现缺口：协调 Agent 看不到名册，但设计 V1-03 第 85 行要它「先从名册里找」。补法：协调 Agent 的 Space 补充上下文带全局名册（id、名字、一句说明），名册变了才更新，不加工具。
- 2026-12-05 批 6：
  - 验收发现：只读准入在真实 Host 里没接上（`ManagedRuns` 没传端口），且 `submitTask` 先查 hold，用户只看到 `SESSION_BUSY`。改成调用时取准入、准入在 hold 之前。
  - 名册 `config` 由 `plugin-manager` 的 `agentConfig(agentId)` 提供（该 Agent 已批准的包和 context 文件），roster 调用时取。
  - CLI 测试变慢的原因：`context-texts` 每撤一条文本就让所有句柄重建视图（二次方），多套 harness 关闭时放大。改成没有订阅者的句柄延迟重建，没有加长超时。
  - 本地 `main` 落后 `origin/main`，以后对比基线用 `origin/main`。
- 2026-12-04：调查后补进设计的两项（写进 V1-02）：文本登记表按 Agent 分开（r3）；Host 侧条目按「搬进 harness / 全局资源加适配层 / 全局契约按 Agent 路由」三种做法解耦，`hostPatch` 只留给追加事件编解码（r4 第 F 节）。
