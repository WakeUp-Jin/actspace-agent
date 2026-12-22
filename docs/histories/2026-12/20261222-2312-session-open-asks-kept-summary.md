## [2026-12-22 23:12] | Task: 打开会话之前要问的几件事从存下的摘要里查，存过摘要的会话日志只读一遍（性能待办「启动」S11 的第一件）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了这一项）S11 的第一件：打开会话之前先查会话归哪个 Agent 的那一遍冷读，改成从 S8 存下的摘要里查，日志没变就不读，那一遍折叠也一起省掉。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/core/runtime`（会话控制器、`ManagedRuns`）、`packages/core/agent-service`（应用契约）、`packages/host/agent-host`（写请求的准入、`sessions.observe`）、`apps/cli`（`acquireSession`），`scripts/` 下一条规模测试和守卫清单，以及对应文档。

**Key Actions:**

- **`RuntimeSessionController.summaryOf(sessionId)`**：回答会话列表里关于这一个会话的那些字段（归属、lineage、Space、工作目录等）。存下的摘要还对得上日志（`SessionSummaryStore.current`：一次 `stat` 加读文件末尾 4 KiB）就用它回答，归属和 `inspect` 一样往上看一级父会话；会话在本进程里开着、没有摘要、或者摘要对不上时，和 `inspect` 一样读。应用契约上对应 `AgentApplicationContract.sessionSummary`。
- **三处改问它**：`apps/cli/src/runtime-v2/host.ts` 的 `acquireSession`（归哪个 Agent，选 Harness 用，每个带会话的请求都要问）；`ManagedRuns` 的 `providerOwnedEvents`（是不是子 Agent 的会话，一次任务快照问两回）；`HostRpc.#allowWrite`（写请求的准入：归不归 Space、是不是工程师的会话、工作目录是不是 Harness 的运行目录）。
- **`sessions.observe` 换了先后**：先取任务快照，再读第一屏。取任务快照会把会话打开，日志在这时读进内存，第一屏从内存里出；原来先读第一屏，是一遍冷读加一遍折叠。
- **测试**：
  - `packages/core/runtime/src/session/session-summaries.test.ts` 加 2 条：9 种形状的会话（没有归属的、Space 成员、借给别的 Host 的 Space 的成员、工程师的、换过工作区的、有归属的父会话和它的侧聊 / 侧聊的子 Agent / 分叉）在有摘要时一份日志都不读，回答的每个共有字段和 `inspect` 的一致，删掉摘要文件后冷读出来的也逐字段相同；日志在摘要之后变过的只读变过的那一份；开着的会话从内存回答（追加了还没落盘的事件也是）；不存在的、存过摘要之后被删掉的报 `ENOENT`。
  - `packages/host/agent-host/src/test/rpc.test.ts` 加 2 条：写请求的准入问的是 `sessionSummary`、不调 `inspectSession`，照样拒绝归 Space 的会话；`sessions.observe` 先取任务快照再读第一屏，返回的内容不变。三个文件里原有用例的假应用改成提供 `sessionSummary`，断言没有动。
  - `scripts/test/session-open-scale.test.mjs` 加 1 条：存过摘要的会话重启后用三种请求各打开一次（`tasks.command`、`sessions.observe`、`sessions.update`），日志整份只读一遍。原有那一条数的是没存过摘要的会话，名字和上限没有动。
- **守卫清单**加 `session-open-asks-kept-summary`（5 条测试）。
- **文档**：性能待办（S11 改写成还剩的三种情况，已完成表加一行）、性能与内存约定第 2 节、存储规范第 5 节、技术债表（会话归属往上看的层数两处不一致）、发布记录、一篇学习文档。

### 📊 量法和数据

4 核 Linux。数据目录里三份日志：120 条事件（102 KB）、1,100 条（516 KB）、10,000 条（4.3 MB），先列一次会话让摘要存下。每次把 Host 启动一回，就绪后发一个请求，再让它退出。和改之前的 main（`f0279ae9`）比。

读的字节数是这份日志的几倍（带读取计数的钩子量，每种各一次，数字是确定的）：

| 请求 | 120 条 | 1,100 条 | 10,000 条 |
|---|---|---|---|
| `tasks.command` 的 `snapshot` | 2.12 → 1.16 | 5.48 → 4.49 | 7.70 → 6.70 |
| `sessions.observe` | 2.16 → 1.16 | 5.56 → 4.64 | 7.70 → 6.71 |
| `sessions.update`（置顶） | 2.08 → 1.12 | 3.17 → 2.18 | 3.90 → 2.90 |
| `sessions.update`（归档）、`sessions.archiveMany` | 2.08 → 1.12、2.04 → 1.08 | 3.17 → 2.18 | 3.90 → 2.90 |
| 新代码、删掉摘要文件，`tasks.command` 的 `snapshot` | 2.12 | 5.48 | 7.70 |
| `sessions.page` 和 `sessions.observe` 同时发 | 没量 | 没量 | 7.70 → 7.71 |

用时，不带钩子，新旧交替各 7 次，中位数（最小–最大），单位毫秒：

| 请求 | 改之前 | 改之后 |
|---|---|---|
| `tasks.command` 的 `snapshot`，120 条 | 45.2（44.7–45.3） | 37.6（37.1–37.8） |
| 同上，1,100 条 | 166.3（164.5–167.4） | 139.6（127.0–142.8） |
| 同上，10,000 条 | 1,580.7（1,572.9–1,599.6） | 1,045.0（1,036.9–1,060.7） |
| `sessions.observe`，10,000 条 | 1,606（1,596–1,623） | 1,081（1,075–1,096） |
| `sessions.update`（改名），10,000 条 | 1,478（1,428–1,496） | 929（894–948） |
| `sessions.page` 和 `sessions.observe` 同时发，10,000 条：订阅就绪 | 1,646（1,632–1,693） | 1,620（1,604–1,630） |
| 同上：第一屏回来 | 632（621–638） | 595（591–601） |

后四行用的是另一份同样大小的 10,000 条日志（100 个会话那份数据目录）。

### 🧠 Design Intent (Why)

**登记的是一处，实际是五处。** 待办里写的是 `acquireSession` 调 `sessions.inspect` 冷读一遍。把它改成查摘要之后遍数没有变：`providerOwnedEvents`、写请求的准入、`sessions.observe` 的第一屏、`tasks.submit` 读快照，都在会话打开之前经过同一份投影缓存，第一处没命中去读文件，后面的命中。读取跟踪只记得到第一处。逐个改、逐个重新量，才数出来一共五处（过程见学习文档）。

**为什么是一个 `summaryOf`，不是几个专用的查询。** 一开始给归属和 lineage 各写了一个方法，到写请求的准入又要三个字段。这几处要的都是摘要里本来就有的字段，摘要的类型（`RuntimeGlobalSessionSummary`）也是现成的，所以只留一个入口，调用方各取各的字段。

**回答必须和 `inspect` 一样。** 归属决定用哪个 Agent 的 Harness，准入决定一个写请求放不放行，查法换了，答案不能换。所以：存下的是会话自己记的归属，用的时候照 `inspect` 的规则按当时的父会话解析（父会话开着看内存，没开着先看它的摘要）；会话在本进程里开着时不看摘要，内存里可能有还没落盘的事件；摘要对不对得上日志由 S8 的指纹判断，没有新的失效逻辑。测试里每个字段和 `inspect` 逐项对照，不是只看归属。

**准入没有留 `inspectSession` 的退路。** `#allowWrite` 原来写的是 `application?.inspectSession?.(id)`，取不到就放行。改成 `sessionSummary?.(id)` 之后没有加「没有这个方法就退回 `inspectSession`」：真实的应用一定有这个方法（契约上不是可选的，类型检查保证），退路只会被测试里的假应用走到，还会让「改回去」这种回退测不出来。

**`sessions.observe` 换先后安不安全。** 两步之间别的事件插进来怎么办，靠的是 `HostObservations.observe` 原有的重试：读快照期间这个主题上发布过东西就重读，和两步谁先谁后无关。第一屏从冷读改成从打开着的会话读，内容一样（`readSessionObservation` 两条路径本来就要给出同样的一屏）；打开会话时如果做了恢复、追加了事件，新的先后读到的是恢复之后的一屏，原来要靠重试才一致。

**没有做的。** 桌面端点开会话时 `sessions.page` 和 `sessions.observe` 同时到，前者要内容，只能读日志。让它等打开完成，第一屏会晚约半秒；让打开复用它的冷读，要先证明恢复出来的投影和重放的一样。两种都改变现有的取舍，留给用户定。`tasks.submit` 要把读快照挪到打开之后，会改变准入检查和打开的先后，这次没有动。

### Unverified & Leftovers（未验证与遗留）

- **验证**：
  - 新加的规模用例在改之前的代码上失败（`tasks.command` 读了 2.06 遍），改之后通过。
  - 变异，8 种，逐个改回去再恢复，每一种都有测试失败：`summaryOf` 一律冷读；不解析父会话；不套父会话的归属；不看会话是不是开着；`acquireSession`、`providerOwnedEvents`、准入各自改回 `inspect`；`sessions.observe` 改回原来的先后。「不看会话是不是开着」一开始测不出来，把用例改成追加之后不落盘就问，才测得出。
  - 三个包的用例全部通过（runtime 368 条、agent-service 126 条、agent-host 317 条，另有 1 条只在 Windows 上跑）；重新构建之后全量 `pnpm test` 通过（123 个单元），`pnpm lint`、`pnpm typecheck`、`npm run ci` 通过。
- **未验证**：
  - **Windows 和 macOS**：本地只有 Linux。改动不涉及平台相关的代码，指纹在 Windows 上的行为由 S8 的存储契约用例在 CI 上覆盖。
  - 没有在真实的用户数据目录上量过；合成的会话每轮的事件构成一样。
  - 没有在桌面端、Web 端里实机点一遍，只在协议这一层量过。
  - P5（读模型回放的平方增长）在另一个没合并的 PR 里，两个一起合并之后省下的绝对时间会变少（省掉的那一遍折叠变便宜了），没有合在一起量过。
- **遗留**（写进了性能待办 S11）：
  - **桌面端点开会话没有变快。** 10,000 条的会话：第一屏约 0.6 秒，订阅约 1.6 秒就绪，读的还是 7.7 遍。
  - `tasks.submit` 发给没打开的会话，还是先读一遍。
  - 没存过摘要的会话（上次没正常退出、别的进程写过）第一次还是两遍，读过之后摘要就存下了。
- **读代码时看到、这次没有改的**：
  - 会话归属往上看的层数两处不一样：列表里，侧聊派出去的子 Agent 归祖父会话的 Agent；`inspect` 和 `summaryOf` 只看直接父会话自己记的归属，没记就是底座 Agent，`acquireSession` 按后者选 Harness。新旧代码行为相同，用例里 `nested` 一项钉的是现状。登记在技术债表「Space V1 遗留」。
  - `scripts/test/fixtures/host-startup-reads.mjs` 里 CLI 的路径是按当前工作目录解析的。从另一份检出里 `import` 它来做新旧对照，而工作目录没有跟着换，量到的两边都是当前目录的代码。这次第一轮按大小量遍数时就这样得到了两组一模一样的数，换了工作目录重量才对。

### 📚 学习沉淀

新建 `docs/learnings/2026-12/shared-cached-read-hides-later-callers.md`：几处共用一份缓存的读取，跟踪里只看得到第一处；登记和估工作量之前，先把第一处临时改掉再量一次。

### 📁 Files Modified

- `packages/core/runtime/src/session/session-controller.ts`、`session-summaries.test.ts`
- `packages/core/runtime/src/harness/managed-runs.ts`
- `packages/core/agent-service/src/application.ts`
- `apps/cli/src/runtime-v2/host.ts`
- `packages/host/agent-host/src/rpc.ts`、`src/plugins/sessions.ts`
- `packages/host/agent-host/src/test/rpc.test.ts`、`call-executor.test.ts`、`peer-auth.test.ts`
- `scripts/test/session-open-scale.test.mjs`、`scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/coding-standards/perf-memory-conventions.md`
- `docs/design-docs/agent-plugin-runtime/agent-spec-session-core-persistence-separation.md`
- `docs/learnings/2026-12/shared-cached-read-hides-later-callers.md`、`docs/learnings/README.md`
- `docs/releases/feature-release-notes.md`
