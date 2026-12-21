## [2026-12-21 19:04] | Task: 查清打开一个会话时日志为什么读 5–10 遍，把存储层的四遍合成一遍

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0）`

### 📥 User Query

> 后续项里选了「查打开一个会话时为什么把同一份日志读 5–10 遍，能合并的合并」（性能清单 S11），单独一个 PR。

### 🛠 Changes Overview

**Scope:** `packages/session/session-persistence-jsonl`（`storage.ts`、`jsonl-reader.ts`、`event-history.ts` 和测试）、`scripts/test`、`scripts/perf-guards.json`、文档。

**查到的：打开一个还没打开的会话，日志被读 11 遍。** 在 `main` 上给 Host 挂读取计数钩子，每次读都记下调用栈，用 `tasks.command` 的 `snapshot` 打开一个约 10,000 条事件（4.3 MB）的会话：

| # | 谁读的 | 读多少 |
|---|---|---|
| 1 | `apps/cli/src/runtime-v2/host.ts` 的 `acquireSession` → `sessions.inspect`：打开之前查会话归哪个 Agent，好决定用哪个 Harness。冷读，并把投影折叠一遍 | 整份 |
| 2 | `JsonlSessionStorage.#open`：拿写锁之前整份读一遍，找坏尾行 | 整份 |
| 3 | `#open`：拿到写锁之后再读一遍 | 整份 |
| 4 | `JsonlEventHistory` 的构造函数：把文件扫一遍，记下每条记录的结束位置 | 整份 |
| 5 | `SessionStore.bind` → `handle.read()` | 整份 |
| 6 | `RuntimeSessionController.#openCold` → `liveModel`：建实时投影 | 更早的那一段 |
| 7 | `#openCold` → `applySessionRecovery`：算恢复计划 | 更早的那一段 |
| 8 | `ManagedRuns` 的 `openSession` → `BackgroundTaskRegistry.reconcile` | 更早的那一段 |
| 9 | 同一个 `reconcile` → `SubagentManager.recoverLost` | 更早的那一段 |
| 10 | `TaskLedger.open` → `projectTasks` | 更早的那一段 |
| 11 | `TaskLedger.open` → `restartState` | 更早的那一段 |

「更早的那一段」：打开着的会话只在内存里留最后 512 条事件（或 4 MiB），更早的每用一次就从文件读一次。10,000 条事件时这一段是整份的 0.949，约 1,100 条时是 0.541，不超过 512 条时是 0。所以原来登记的「5–10 遍」是 5 遍整份加 6 遍这一段。

**Key Actions:**

- **第 2–5 遍合成一遍**，都在 JSONL 存储里：
  - 拿写锁之前只读文件的最后一个字节（`endsWithLineFeed`）。整份读只在文件不以换行结尾时才会报坏尾行，所以以换行结尾就不用读；不以换行结尾照原来那样整份读、修复。
  - 拿到写锁之后的那一遍读顺带算出每条记录的结束位置（`readJsonlSession` 的 `recordEnds`），`JsonlEventHistory` 直接用，不再扫文件。读和扫用同一条规则 `collectRecordEnds`（空行归前一条记录，排在最前面的空行不归谁）。
  - 可写句柄的第一次 `read()` 返回这一遍读到的快照。只用一次；`append` 一被调用就丢掉；关闭时丢掉。
  - 只读打开也少扫一遍，它的 `read()` 照旧每次重读。
- **测试**：
  - `open-reads.test.ts`（7 条）数存储层从日志文件读了多少字节。「可写打开加第一次 `read()`」在旧代码上读的是文件大小的 4 倍，现在是文件大小加 1；「只读打开」旧代码上是 2 倍，现在 1 倍。另外 5 条钉住行为：第一次 `read()` 和重新检查的结果一样、之后照旧重读；先追加再 `read()` 看得到追加的事件；日志里有空行时索引仍然对得上每条事件；对不上的索引被拒绝；坏尾行照旧在打开前修好。
  - `scripts/test/session-open-scale.test.mjs` 真的把 Host 启动起来，打开一个 400 条事件和一个 5,000 条事件的会话：短的读不到 2.2 遍，长的不到 8 遍。旧代码上是 5.04 遍和 10.40 遍。
- **登记**：守卫 `session-open-reads-once`；性能清单 S11 改成还剩的八遍（状态从待查改成待拍板），已完成表加一行；性能约定第 2 条加一段「允许整份读，不是允许读很多遍」；JSONL 包的 README。

**量到的数（4 核 Linux，Host 就绪后打开一个会话）：**

| 会话 | 日志 | 读的字节是日志的几倍 | 用时（中位数，括号里是最小和最大） |
|---|---|---|---|
| 约 120 条事件 | 51 KB | 5.16 → 2.16 | 34（33–37）→ 31（31–32）毫秒 |
| 约 1,100 条事件 | 476 KB | 8.26 → 5.26 | 185（181–192）→ 160（155–164）毫秒 |
| 约 10,000 条事件 | 4.3 MB | 10.69 → 7.69 | 1,753（1,723–1,798）→ 1,581（1,563–1,651）毫秒 |

用时不带计数钩子，新旧两份 JSONL 包的构建产物交替各量 7 次，每次换一个会话。合成的会话第一次被打开时会多写约 355 字节（恢复记录），所以每个会话先打开过一次再量，新旧读到的是同一份文件。

别的打开方式也量了（10,000 条那份，改之后）：`sessions.observe` 7.70 倍，`tasks.lookup` 7.69 倍，和 `tasks.command` 一样要打开会话；`sessions.page` 不打开会话，1.00 倍，它读过之后紧接着打开同一个会话是 6.70 倍（第 1 遍不用再读）。

### 🧠 Design Intent (Why)

- **为什么这个 PR 只合并存储层的四遍。** 这四遍在同一个包的同一条调用链上，读的是同一份内容，合并不改包之间的接口，也不改「打开后内存里只留 512 条」这个约束。剩下的七遍各有一个要用户定的地方，见下面三条。
- **第 1 遍（打开之前查会话归谁）没有动。** 所有者来自日志里的 `session/agent-set` 事件，位置不固定，要折叠整份日志才知道；而现在的流程是先按所有者选好 Harness，再打开会话。S8（#226，会话列表的摘要跨启动保留）合并之后，所有者可以从存下的摘要里查，日志没变就不用读。现在另做一套会和 S8 改同一处。
- **第 6–11 遍没有动。** 六处各要一遍全部事件，分在三个包里。合成一遍有两种做法：打开过程中把整份事件留在内存里，这要放宽 `bounded-history.test.ts` 钉住的「打开后马上只留 512 条」，按仓库规则要先问用户；或者把六处要的东西登记成日志上的投影、打开时一遍折叠完，要改约 6 个包的接口。用 `WeakRef` 记住上一次读出来的那一段也想过：能不能用上取决于垃圾回收什么时候跑，写不出稳定的守卫测试，没有采用。
- **`liveModel` 那一遍折叠没有改成从冷读的检查点恢复。** 恢复走一次 JSON 往返，恢复出来的注册表不带事件指纹；现在产品代码里没有「恢复之后接着追加事件」的用法，恢复出来的和重放出来的是否完全一样没有测试。
- **为什么看最后一个字节就够。** 整份读（`readJsonlSession`）只在文件不以换行结尾时才设 `tornTail`，而修复只在 `tornTail` 有值时做。文件以换行结尾时，原来那一遍读完什么也不做。文件打不开、不存在这类错误，只看一个字节时照样在拿写锁之前抛出来。
- **为什么第一次 `read()` 可以用打开时的快照。** 这份快照是拿到写锁之后读的，锁在手里时别的写者不能改这个文件；同一个进程里改写日志（`rewritePrefix`、`retireInto`）要求这个会话没有打开着的句柄。只给一次，是因为之后的 `read()` 要反映这个句柄自己写进去的内容。`append` 在排队之前就同步丢掉它，所以「先调 `append` 再调 `read()`」读到的仍是文件。
- **为什么只读句柄不这样做。** 只读句柄不拿写锁，别的进程可以在它打开期间改写日志。它的 `read()` 原来就是每次重读，保持不变。
- **为什么索引由读文件的那一遍算。** 索引是字节位置，快照里只有解析后的事件，推不出来。读和扫原来各有一份找行尾的代码，现在共用 `collectRecordEnds`，两边对空行的处理不会走样；`JsonlEventHistory` 拿到别人给的索引时仍然核对条数和文件大小，对不上就报 `SESSION_CORRUPT`。
- **发布记录没有写。** 打开一个会话快了 3 到 170 毫秒，用户感觉不到。
- **反向核对。** 对这三个文件做了 8 处改坏：拿写锁之前总是整份读；探测总是说「以换行结尾」；`append` 不丢掉打开时的快照；第一次 `read()` 之后不丢掉；事件历史不用给它的索引；去掉空行那条规则；不核对索引和文件大小；只读句柄也用打开时的快照。每一处都让这个包的测试至少失败一条。其中第 2、3、8 处失败的只有这次新加的用例（只跑了这个包的测试，没有看别的包里有没有用例也会失败）。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Linux 上跑过。`open-reads.test.ts` 在 CI 的 Windows 任务里会跑（JSONL 包在「Windows session and plugin regression」里），进程级的 `session-open-scale.test.mjs` 只在 Linux 上跑。
  - 没有在真实用户的数据目录上量，用的是合成的会话。
  - 用时只在这台 4 核的云端机器上量过，文件都在页缓存里。冷盘上少读三遍省得更多，没有量。
- **行为上的变化**：
  - 可写句柄的第一次 `read()` 返回的是打开时读到的内容，不是调用那一刻重读的。有进程不守写锁、在这两步之间改了文件，原来第一次 `read()` 会读到改后的内容，现在读不到；下一次 `append` 照旧发现文件被别人改过并拒绝写。
  - 可写句柄在第一次 `read()`、第一次 `append` 或者关闭之前，一直拿着打开时读到的全部事件。`SessionStore` 打开后马上调 `read()`，产品代码里这段时间很短。
- **遗留**（都在 `docs/exec-plans/perf-backlog.md` 的 S11）：
  - 第 1 遍，等 S8 合并后从摘要里查所有者。
  - 第 6–11 遍合成一遍，两种做法要用户定。
  - 10,000 条事件的会话打开要 1.6 秒，读只占小头：两处折叠投影合计 0.81 秒，从文件读回更早的事件 0.27 秒，两遍整份读 0.15 秒（改之后采的一次 CPU profile）。
- **顺带看到、没有动的**：`RuntimeSessionController.#openCold` 在 `liveModel(session)` 之后失败时（父会话读不出来、恢复写盘失败），这个会话在 `#models` 里的那一项没有拿掉，下一次打开会接着用它。是读代码看到的，没有复现出问题。

### 📁 Files Modified

- `packages/session/session-persistence-jsonl/src/storage.ts`
- `packages/session/session-persistence-jsonl/src/jsonl-reader.ts`
- `packages/session/session-persistence-jsonl/src/event-history.ts`
- `packages/session/session-persistence-jsonl/src/test/open-reads.test.ts`
- `packages/session/session-persistence-jsonl/README.md`
- `scripts/test/session-open-scale.test.mjs`
- `scripts/perf-guards.json`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/exec-plans/perf-backlog.md`
