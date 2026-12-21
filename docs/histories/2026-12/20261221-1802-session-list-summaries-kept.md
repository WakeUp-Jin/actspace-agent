## [2026-12-21 18:02] | Task: 会话列表的摘要跨运行保留，重启后第一次列会话不重读没变的日志（性能待办「启动」S8）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核），Node.js 22 和 pnpm`

### 📥 User Query

> （在后续事项里选了这一项）查并修 S8：启动后第一次列会话把每个会话的日志整份读一遍（100 个长会话时 49.5 秒，超过客户端 30 秒的超时）。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/session/session-storage`、`session-persistence-jsonl`、`session-projection-cache`，`packages/core/runtime` 的会话控制器，`scripts/` 下一条规模测试和守卫清单，以及对应文档。

**Key Actions:**

- **存储多了三个可选能力**（`SessionStorage`）：`fingerprint(sessionId)` 给日志现在这个物理版本起一个名字，整份读出来的完整快照带同样的名字（`SessionStorageSnapshot.fingerprint`）；`readDerived` / `writeDerived` 按名字存取一段调用方能重新算出来的文本。JSONL 后端实现了：指纹是文件的 stat 戳加末尾 4 KiB 的 SHA-256，一次 stat、一次读；派生数据放在 `cache/<name>.json`，写临时文件再改名、不 fsync。内存后端不实现，行为和原来一样。
- **会话摘要跨运行保留**（`session-projection-cache` 的 `SessionSummaryStore`，文件 `cache/session-summaries.json`）：每条摘要和折叠它的那个日志版本的指纹配对。建全局索引时，每个会话先取一次当前指纹，和存下的一样就直接用摘要，不一样才整份读。
- **什么时候配对**（`session-controller.ts`）：冷读一个会话时，用快照自带的指纹；会话被释放（`release`）或 Host 正常退出（`closeAll`）时，在最后一次 flush 之后、close 之前，把内存里的摘要配上写者刚留下的版本（`keepSummary`）。后一种只在落盘水位等于最后一条事件、写入没有被阻断时才配。
- **存的是归属解析之前的摘要**：会话自己记的所有者、文件头里的 profile。挂在父会话下的子会话显示的是父会话的所有者，建索引时按这一次的父会话重新解析。读单个子会话时（`resolveParent`），父会话的所有者也先从摘要里取，原来为了这一个字段要把父会话的日志整份读一遍。
- **归档键**：`[摘要版本, Codec 集合摘要, 各核心投影的 stateVersion]`。任何一项变了，存下的摘要整份不用。Harness 贡献的投影不进键，它们加不进也改不了摘要用到的字段。
- **`sessions.browse` 的来源描述只读日志头尾**（`query-reader-worker.ts` 的 `readSource`）：原来为了找最后一条事件，固定读日志末尾最多 2 MiB；现在从末尾按 4 KiB、16 KiB、64 KiB 往回读，读到最后一条完整事件的两端都在窗口里就停。
- **测试**：进程级规模测试 `scripts/test/session-list-scale.test.mjs`（3 条）；控制器 `session-summaries.test.ts`（7 条）；`summary-store.test.ts`（15 条）；JSONL 的 `fingerprint.test.ts`（18 条）、`query-source.test.ts`（17 条）；存储契约加 2 条；投影缓存加 1 条。守卫清单加 `session-list-restart-reads-flat`。
- **文档**：性能待办（S8 改写成剩下的部分，已完成表加一行，P5 加一句）、性能与内存约定第 11 条、存储规范第 2、5 节、投影规范、目录布局、`RELIABILITY.md`、数据存储设计、存储与可观测性、`packages/session/README.md`、JSONL 包 README、技术债表「Agent 存储遗留」、一篇学习文档的第 4 节、发布记录。

### 🧠 Design Intent (Why)

**问题。** 全局会话索引只在内存里。每次启动后第一次要用它的调用，都把每个会话读成完整的读模型，只为了取十几个摘要字段。用到它的不只是 `sessions.list`（Web 端的会话列表、桌面端的已归档列表）：桌面端每次切换会话，右侧面板都调 `sessions.listSideChats`；按 Agent 列会话、用量汇总、诊断也走它。这一遍在 Host 主线程上算，算完之前别的请求都等着。

**量到的数**（4 核 Linux，Host 就绪后第一次调用，不带计数钩子；三份数据是 1,000 个会话共 51 MB、100 个各约 1,000 条事件共 48 MB、100 个各约 10,000 条事件共 429 MB）：

| 调用 | 改之前 | 改之后，有摘要 | 改之后，没有摘要文件 |
|---|---|---|---|
| 第一次 `sessions.list` | 2.40 秒、2.54 秒、50.8 秒 | 0.14–0.17 秒、0.02 秒、0.02 秒 | 2.59 秒、2.78 秒、50.7 秒 |
| 同一进程里第二次 | 几毫秒 | 1–8 毫秒 | 几毫秒 |
| 第一次 `sessions.browse`，有用量缓存 | 0.39、0.25、0.32–0.34 秒（前一天量的） | 0.41–0.47、0.23、0.23–0.24 秒 | 不受摘要影响 |

读的日志：热的 `sessions.list` 每个会话 4 KiB，另读一次摘要文件（101 个会话 77,594 字节）；有用量缓存的 `sessions.browse`，1,000 个会话那份从 52.9 MB 降到 8.2 MB。Host 启动到就绪、退出的用时没有变（约 1.0 秒、0.05–0.1 秒）。

**为什么是「配对 + 用的时候核对」。** 摘要是从整份日志算出来的，要保证它不旧，有两条路：每条写路径都记得去作废它，或者用的时候问一句「日志还是那个版本吗」。前一条漏一处就是旧数据，别的进程改了文件也通知不到。后一条只要版本名便宜：JSONL 原来的 `refresh` 已经在用「stat 戳 + 末尾 4 KiB」判断日志变没变，指纹就是把这两样合成一个字符串，没有新的判断规则。所以没有任何失效逻辑，也没有定时保存：只在索引建完（有变化时）和 Host 退出时写一次文件。

**配对只在确定的时候做。** 写入是在后台落盘的。`keepSummary` 在 flush 之后检查落盘水位等于最后一条事件、持久化状态正常，取到指纹之后再检查一遍这期间没有新事件，两次都成立才记。JSONL 这边，本进程的写者开着时，`fingerprint` 只认这个写者最后一次写完留下的 stat 戳，文件被别人改过就返回 null。拿不准的时候不记，代价只是下次多读一遍。

**为什么存归属解析之前的摘要。** 子会话显示的所有者来自父会话。存解析之后的值，父会话换了所有者而子会话的日志没变，子会话的摘要就一直是旧的。要么给「父会话变了」再加一条失效路径，要么不存这个字段。选了后者：存下来的值只依赖它配对的那份日志。

**键里为什么有投影的 stateVersion。** 日志没变不代表摘要还对：改了某个核心投影怎么折叠、多了一种能识别的事件，同一份日志折叠出的摘要就不一样。键里放 `stateVersion` 之后，改了折叠必须加版本号，否则升级后的用户一直看到旧摘要。只靠人记守不住，所以 `session-summaries.test.ts` 最后一条用一份固定的日志把折叠结果和这些版本号一起钉住，注释里写了失败时该加哪个版本号。

**`readSource` 为什么能只读到最后一条事件。** 原来的逻辑在末尾 2 MiB 的窗口里找最后两个换行符，取它们之间那一行。只要一个更小的后缀窗口已经包含这两个换行符，它们在文件里的位置就和大窗口里找到的一样。循环读到这个条件成立为止，循环之后的代码没有动。17 条用例（各种长度的最后一条事件、半行结尾、超过 1 MiB 的行）在改之前和改之后的代码上结果相同。

**考虑过、没有选的：**

- 和 `sessions.browse` 共用那份 SQLite：它在工作线程里，由用量统计的读模型拥有，字段和全局索引不一样（没有归属、Space、所有者的解析），要改的是两套读模型的边界。
- 只读日志的头尾算摘要：标题、置顶、归档、轮数、用量在日志中间，头尾拿不到。
- 每个会话旁边放一个摘要文件：1,000 个会话就是 1,000 次打开，而且要决定它算不算会话的一部分（导出、分叉、删除都要管它）。
- 指纹里去掉 mtime / ctime 只看内容：同样大小的改写（编辑重发、修复）就只能靠末尾 4 KiB 的摘要区分。
- 把构建号放进键：每次升级都回到 50 秒的那一遍。
- 在工作线程里成批取指纹：1,000 个会话能从约 0.15 秒降到几十毫秒，先不做。
- 存下的文件逐字段校验：它不是真源，和日志在同一个数据目录、同样的权限，读不出来就当没有。

### Unverified & Leftovers（未验证与遗留）

- **验证**：
  - 规模测试先写，三条在改之前的代码上都失败，改之后通过。控制器的 7 条里 6 条在改之前的控制器上失败（剩下一条测的是「写入没落盘就不记摘要」，旧代码本来就不记）。
  - 新旧代码对照：一份有 18 个会话的数据目录，每种形状各一个（有轮次和用量的、置顶、归档、换过工作区、计划模式、聊天模式、worktree、自进化、Space 成员、父会话加侧聊 / 委派 / 分叉、子会话的子会话、父会话已删的、自己记了所有者的子会话）。在改之前的代码上和改之后的代码上（没有摘要、有摘要各一遍）导出 `sessions.list`、全局摘要、按 6 个 Agent 列、按 Space 列、逐个 `inspect`、`inspect` 之后再列一遍，三份结果逐字节相同（69,974 字节）。有摘要的那一遍第一次列会话没有整份读任何日志。
  - 四个包的用例全部通过；`check:perf-guards`、`check:scale-tests`、`check:hot-path-reads`、`check:guard-data`、`check:home-layout`、`check:path-containment`、`check:docs` 通过。
- **未验证**：
  - **Windows。** 「写者关掉前后指纹不变」由存储契约的一条用例断言，它随 JSONL 包在 CI 的 Windows 任务上跑，本地没有 Windows。不成立的话摘要不会错，只是 Host 自己写过的会话下次启动要重读；那时改成在 JSONL 关闭写者之后、放开租约之前取指纹。
  - 没有在真实的用户数据目录上量过；合成的会话每轮的事件构成一样。
  - 没有在桌面端里实机走一遍「重启后打开会话、右侧面板出侧聊列表」。
- **没有解决的**（都写进了性能待办 S8）：
  - **没有摘要的第一次和原来一样慢。** 升级到这一版后的第一次启动、删了 `cache/`、Codec 集合或核心投影版本变了，都要整份读。100 个各约 10,000 条事件的会话仍是 50 秒，卡在读模型回放的平方增长（P5）。这一遍在主线程上，期间别的请求等着。
  - Codec 集合只是多了新的事件类型时，旧摘要其实还对，现在按整个集合的摘要比，整份作废。
  - 上一次运行不是正常退出的（崩溃、被杀），那次运行里写过的会话下次要重读：摘要只在索引建完和退出时写文件。
  - 子 Agent 的会话不经过控制器关闭，没有「关闭时配对」这一步，写完后第一次被列到时读一遍再记。
  - 两个 Host 用同一个数据目录时互相覆盖对方的摘要文件，结果不会错，只是多读。
  - `sessions.browse` 没有用量缓存文件时的导入（3.6 秒、1.9 秒、12.4 秒）没有动。
- **读代码时看到、这次没有改的**（都是原来就有的，没有逐个量过）：
  - 子会话的子会话，列表里显示的所有者是祖父会话的，`inspect` 显示的是直接父会话自己记的所有者（没记就是默认 Agent），两处对不上。新旧代码行为相同。
  - `browseSessions` 每次调用都把读不出来的会话重新整份读一遍（注释写的是有意重试）；日志很大又坏掉的会话会让每次列会话都慢。
  - `isIdleForReconfigure()`、`lifecycle.ts` 的 `diagnostics()` 和 `#drain()` 各自对每个会话做一次查询，会话多了以后是不是问题没有量。
  - `readSource` 遇到末尾是空行的日志会抛 JSON 解析错误（写者不会写出这种文件）。
  - 存储规范第 5 节写缓存预算是「按序列化字符估算的 16 MiB」，代码里是按日志字节数 96 MiB（`journal-cache.ts` 的 `MAX_CACHED_JOURNAL_BYTES`）。这次没有改这一句。
- **学习沉淀**：扩写了 `docs/learnings/2026-10/20261011-derived-read-model-worker.md`，加第 4 节「把算好的结果留到下次启动：和来源的版本配对，用的时候才核对」，没有新建文章。

### 📁 Files Modified

- `packages/session/session-storage/src/index.ts`、`src/test/contract.ts`
- `packages/session/session-persistence-jsonl/src/jsonl-reader.ts`、`storage.ts`、`layout.ts`、`plugin.ts`、`query-reader-worker.ts`
- `packages/session/session-persistence-jsonl/src/test/fingerprint.test.ts`、`query-source.test.ts`、`lifecycle.test.ts`
- `packages/session/session-projection-cache/src/summary-store.ts`、`journal-cache.ts`、`index.ts`
- `packages/session/session-projection-cache/src/test/summary-store.test.ts`、`incremental.test.ts`
- `packages/core/runtime/src/session/session-controller.ts`、`session-summaries.test.ts`
- `scripts/test/session-list-scale.test.mjs`、`scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/coding-standards/perf-memory-conventions.md`
- `docs/design-docs/agent-plugin-runtime/agent-spec-session-core-persistence-separation.md`、`agent-spec-runtime-projection.md`
- `docs/design-docs/core-directory-layout.md`、`core-data-storage-design.md`、`core-storage-and-observability.md`、`docs/RELIABILITY.md`
- `packages/session/README.md`、`packages/session/session-persistence-jsonl/README.md`
- `docs/learnings/2026-10/20261011-derived-read-model-worker.md`、`docs/releases/feature-release-notes.md`
