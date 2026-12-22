## [2026-12-22 21:38] | Task: 回放读模型的用时不再按工具调用次数的平方涨（性能待办 P5）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了这一项）长会话的工具状态折叠，用时按工具调用次数的平方涨（P5）。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `@actspace/session-projection`（投影注册表）、`@actspace/runtime`（会话读模型），以及性能待办、投影规范、性能与内存约定、发布记录四份文档和两份守卫清单。

**Key Actions:**

- **投影定义多一个可选的 `applyMany`**（`packages/session/session-projection/src/registry.ts`）：一次折叠一串事件，结果要和逐条 `apply` 一样。注册表在不发布中间视图的三处用它：`sync`、`replayTail`、晚注册时重建。这三处还把「这条事件接不接受」从每个投影各问一次改成每条事件只问一次。打开着的会话每来一条事件走的 `apply` 没有改。
- **`surface` 和 `tools` 两个投影给了 `applyMany`**（`packages/core/runtime/src/projection/durable-session.ts`）：对话整串只从视图抄一份；工具状态按调用 id 建索引，整串过一遍，最后稳定排序一次，整串里没有新调用就不排。交进来的状态里一个调用 id 有两行时（只有恢复了一份不是这个 reducer 折叠出来的检查点才会这样），照逐条的做法折叠。
- **逐条的 `applyTool` 和整串的 `applyTools` 共用一个函数 `toolWrite`** 算「这条事件要写哪一行」，两条路不会各改各的。
- **状态的形状、`stateVersion`、检查点没有动。**
- **测试**：等价性测试 7 条（`durable-session.test.ts`），注册表 5 条（`registry.test.ts`），规模测试 2 条（新文件 `read-model-replay.scale.test.ts`）。规模测试登记进 `scripts/scale-test-coverage.json`，守卫 `read-model-replay-linear` 登记进 `scripts/perf-guards.json`。
- **文档**：性能待办（P5、P6 两行，新登记 P11，S8 一行补数，「P5、P6 的线索」，已完成表加一行；S11 那一行没有改，打开会话变快的数写在线索里）；投影规范（`applyMany` 的契约、回放按投影折叠）；性能与内存约定（第 2 条加「整份读也不能是平方」，规模测试的写法加「本来就要过每条事件的操作怎么比」）；发布记录 2026-12-22 的「改进」加一条。

### 📊 量法和数据

都在 4 核 Linux 上量，合成会话（`syntheticSessionEvents`），时间只看量级。改之前的代码是 `main` 的 `11269731`，另建一个工作区装好、构建好；两份代码读同一份事件。

**1. 回放本身**（`new SessionReadModel(...).replay(events)`，各 3 次取最快的；后两份在旧代码上只跑 1 次）：

| 事件 / 工具调用 | 每轮调用 | 改之前 | 改之后 |
|---|---|---|---|
| 10,004 / 1,640 | 2 | 365 毫秒 | 57 毫秒 |
| 20,008 / 3,280 | 2 | 1,313 毫秒 | 153 毫秒 |
| 100,000 / 16,394 | 2 | 40.8 秒 | 3.3 秒 |
| 20,048 / 8,820 | 30 | 8.5 秒 | 103 毫秒 |
| 40,032 / 17,610 | 30 | 37.1 秒 | 0.28–0.42 秒（6 次） |

回放之后第一次取快照的用时没有变（5–51 毫秒）。

**2. 规模测试数的次数**（1,000 条 / 10,000 条事件）：

| | 每轮 2 次调用，改之前 | 改之后 | 每轮 30 次调用，改之前 | 改之后 |
|---|---|---|---|---|
| 排序时的比较 | 29,902 / 2,746,386 | 680 / 5,522 | 211,896 / 19,614,710 | 4,106 / 33,148 |
| 对话从视图抄几份 | 332 / 3,321 | 1 / 1 | 480 / 4,711 | 1 / 1 |
| 每条事件摊到的冻结检查 | 41.3 / 283.2 | 12.4 / 12.3 | 211.8 / 1,953.4 | 11.3 / 11.2 |

**3. 连带的两处**（各把 Host 真的启动，就绪后发一次请求）：

- 没有摘要的第一次 `sessions.list`（性能待办 S8 的第三份数据：100 个会话各约 10,000 条事件，日志共 429 MB）：改之前 50.3、50.1 秒，改之后 17.4、16.4、16.1 秒。不再超过 `HostClient` 默认 30 秒的请求超时。
- 用 `tasks.command` 的 `snapshot` 打开一个 10,000 条事件的会话（S11）：新旧交替各 7 次的中位数，1,574 毫秒（1,557–1,584）→ 907 毫秒（894–916）。

**4. 还剩什么**（都写进了性能待办）：

- 改之后回放 100,000 条事件的 3.3 秒里，CPU 采样约三分之二在回放对话时合并 `surface/replaced` 的来源事件列表，约五分之一在上下文估算读这些列表。原因是每次压缩的替换事件把之前进过对话的事件序号再写一遍，一条事件里写三份。合成会话里（每 20 轮压缩一次）替换事件占日志字节的比例：10,004 条事件 19.6%，20,008 条 33.8%，100,000 条 73.6%（160.5 MB 里的 118.1 MB）。登记成 P11，没有动。
- 实时追加没有改。把合成会话逐条 `apply` 一遍：10,004 条事件 / 1,640 次调用，改之前 4.6 秒、改之后 4.5 秒（一样）；20,008 条 / 3,280 次都是 17.6 秒。最后十分之一里每个工具事件约 2.5 毫秒和 5.0 毫秒。采样：78% 在 `sharedView` 的 `assertJson`（工具状态每变一次，把全部工具视图校验一遍），`applyTool` 自己约 6%。这是 P6。
- 第一次列会话的 16 秒里（采样一次）：读日志并校验事件约 35%，回放约 19%，取检查点、恢复成读模型、取快照合计约 28%。

**5. 守卫会不会失败**：把改动逐处临时改回去或者改错，各跑一遍，改完都恢复了（和存下的补丁逐字比过）。

| 临时改成 | 失败的用例 |
|---|---|
| `tools` 不给 `applyMany` | 两条规模测试（比较次数、冻结检查） |
| `surface` 不给 `applyMany` | 两条规模测试（对话抄的份数） |
| 注册表把「接不接受」放回每个投影的循环里 | `decides which events a replay folds once per event…`（12 次，应该是 3 次） |
| 注册表不理 `applyMany` | `registry.test.ts` 4 条 |
| 整串折叠时，再次调用的 id 不挪到最后 | 随机事件顺序的等价性测试 |
| 整串里没有新调用也排序 | `keeps the order of rows that are not sorted until a tool is called` |
| 去掉「一个 id 两行」时退回逐条的分支 | `folds two rows for one call id the way one at a time does` |

### 🧠 Design Intent (Why)

**为什么是平方。** 工具状态是一个按开始时间排好的数组。逐条折叠时每来一次新调用，就把整个数组过滤一遍、重排一遍；别的工具事件把整个数组过一遍找那一行。对话每来一条进对话的事件，就把已有的条目抄两遍。注册表每拿到一个新数组，把它的每一项看一遍冻结了没有。这三样都跟着「前面已经有多少」涨，乘上事件数就是平方。工具用得越多的会话越慢：40,000 条事件、17,000 多次工具调用的合成会话，回放一遍要 37 秒。

**为什么加 `applyMany`，不改状态的形状。** 性能待办原来记的方向是把工具状态和对话换成「追加时不复制整个数组」的结构，那要改状态的版本和检查点，存下来的检查点全部作废，快照的形状也要跟着变。回放这条路用不着：它不发布中间视图，中间那些复制、排序、冻结都是白做的，整串做完做一次就够。所以只给注册表加一个入口，让 reducer 自己决定整串怎么折叠，状态和视图一个字节都不变。

**为什么排一次和每次都排结果一样。** 排序是稳定的，逐条重排时，排序键相同的行的先后就是它们进数组的先后；再次调用同一个 id 会把旧行删掉、新行放到最后。整串折叠时用 `Map` 做同样的事（删掉再放进去，就到了最后），最后稳定排序一次，顺序相同。`localeCompare` 会把不同的字符串算作相等（`"a"` 和 `"a\u200b"`），所以这一点不能靠「键不会相同」糊弄过去，测试里专门放了这样的 id。

**为什么等价性测试要造不合法的事件顺序。** 读模型要能折叠损坏的会话（照样能浏览），所以合法日志里没有的顺序也得和逐条折叠一样：重复的调用 id、没有调用的结果、结果之后又来的开始事件、倒退的时间、脱敏或截断后撞到一起的 id。40 组随机事件串，测试里断言了这些情况确实都出现了。

**行为上唯一的差别。** `replayTail` 原来按事件逐条、每条过所有投影，现在和 `sync` 一样按投影折叠。几个投影都会抛错时，报出来的是注册在前的那个，不是事件在前的那个。哪个投影抛错，注册表里这个会话的状态都保持原样，这一点没有变；产品里 `replayTail` 唯一的调用方（`SessionProjectionCache`）接住任何错误都整份重建，看不出差别。

### 📚 学习沉淀

没有新建学习文档。规则写进了[性能与内存约定](../../coding-standards/perf-memory-conventions.md)第 2 条（允许整份读，不是允许平方）和「规模测试的写法」。顺带一句：规模测试里数调用次数没有用 `vi.spyOn`，它把每次调用的参数都记下来，被守的优化丢了以后 10k 条事件上有几百万次调用，测试先把内存吃满、再报失败；手写计数器只加一。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 都是合成会话，一台云端 Linux 机器。真实会话里工具调用多密、多久压缩一次没有统计；Windows 和 macOS 上没有量。
  - 没有在桌面端里点开一个长会话看。打开会话的用时是对 Host 进程直接发请求量的。
  - run8 采样里 `inspect` / `readModel` 的约 350 MB 是谁调的还没有查：采样工具连不上服务进程（[技术债](../../exec-plans/tech-debt-tracker.md)「诊断工具」一行）。所以性能待办的 P5 一行还留着，状态是待查。
  - 插件注册的投影（`metadata`、`todos`、`providerUsage` 等）没有给 `applyMany`，回放时照旧逐条 `apply`。它们的状态小，采样里没有看到它们。
- **遗留**（都在性能待办里）：
  - P11：压缩的替换事件重复列来源事件，日志字节数和回放用时跟着压缩次数涨。要改事件格式，先看真实数据。
  - P6：实时追加时每个工具事件把全部工具视图校验一遍。
  - S8：没有摘要的第一次列会话还要 16 秒，现在读日志和校验占得最多。

### 📁 Files Modified

- `packages/session/session-projection/src/registry.ts`
- `packages/session/session-projection/src/test/registry.test.ts`
- `packages/core/runtime/src/projection/durable-session.ts`
- `packages/core/runtime/src/projection/durable-session.test.ts`
- `packages/core/runtime/src/projection/read-model-replay.scale.test.ts`
- `scripts/scale-test-coverage.json`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
- `docs/design-docs/agent-plugin-runtime/agent-spec-runtime-projection.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/releases/feature-release-notes.md`
- `docs/histories/2026-12/20261222-2138-p5-read-model-replay-linear.md`
