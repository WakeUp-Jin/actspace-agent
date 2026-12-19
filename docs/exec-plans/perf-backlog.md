# 性能待办

性能与内存优化任务的总表。每次实机采样（[内存采样工具](../tools/heap-monitor/README.md)）发现的热点都先登记在这里，确定方案后再开执行计划。写代码时遵守的规则见 [性能与内存约定](../coding-standards/perf-memory-conventions.md)。

**怎么用：** 想知道「还有什么性能任务」，先看这张表。状态有四种：

- **待查**：知道有分配，还不知道来源。
- **待拍板**：来源清楚，方案还要用户定。
- **进行中**：已经开了执行计划。
- **已完成**：写明提交号。

一项做完，就从「待做」移到「已完成」，写上实测前后的数字。第三轮（P1–P4）2026-11-09 完成，实机对比待用户按[内存采样工具](../tools/heap-monitor/README.md)重跑一轮后补数字：尽量复现 run8 的工作量（多会话、开自动审查、有子 Agent、会话超过 512 条事件），用 `analyze.mjs` 看 `reviewSessionAction`、`contextInput` / `resolve`、`getSubagents` 处理函数、`readEvents` / `snapshotSessionJson` 这四项的分配。

## 待做

数字来自 run8（2026-11-07，约 800 秒，4 个会话，约 242 次请求，约 340 次自动审查），是采样期间这一项累计分配了多少 MB。run8 的工作量和之前几轮不同，只按单个函数对比。

**进程一列写的是录制时的进程。** run1–run8 都录在 2026-12-13 之前，当时 Agent 循环、模型流式解析和会话读写都在 Electron 主进程里。服务边界（#153）之后这些代码跑在主进程拉起的本机服务进程里，下表写「主进程」的 P10、P5、P6、P9 现在都在服务进程。采样工具现在录不到服务进程，见[内存采样工具](../tools/heap-monitor/README.md)的「录不到的部分」；重跑对比之前要先补上这一块。

| # | 进程 | 热点 | run8 分配 | 状态 | 方案 / 下一步 |
|---|---|---|---|---|---|
| P10 | 主进程 | **工具参数流式片段整段重解析**：pi-ai 每收到一个工具参数片段，就对已收到的全部参数做一次 `parseStreamingJson`（含 `repairJson`），参数越长越慢，是 O(n²)（`openai-completions.js`；`anthropic-messages.js`、`openai-responses-shared.js` 同样如此）。我们的适配层（`packages/llm/llm-pi-ai/src/pi-ai-stream.ts`）只用 `delta`，不用这份中间结果 | 约 1.9 GB（2026-11-07 用 `analyze.mjs` 复查 run8 时发现） | 待拍板 | 建议在现有 `patches/@earendil-works__pi-ai@1.5.0.patch` 里去掉片段时的解析，只在工具调用结束时解析一次；要先确认 pi-ai 自己的 `partial` 消息有没有别的读者 |
| P5 | 主进程 | `inspect` / `readModel` | 约 350 MB | 待查 | 第三轮做完重跑后，用 `callers.mjs` 查调用方。2026-11-10 的线索见下面「P5、P6 的线索」 |
| P6 | 主进程 | `sharedView` / `assertJson` | 约 295 MB | 待查 | 同上 |
| P7 | 渲染进程 | 每个实时事件都重算整份聊天投影：`selectChatSession` / `projectChatWindow` / `applyLiveEvent` | 约 175 MB | 待查 | 查是否能只更新受影响的消息 |
| P8 | 渲染进程 | `toolPreview` | 约 91 MB | 待查 | 查是否每帧重算 |
| P9 | 主进程 | 统计页的回退读取对每个会话调 `inspectSessionEvents` 后再过滤。录制时的 `usage-source-cache.ts` 已随统计页重做删除，现在的入口是 `packages/stats/stats-read-model/src/plugin.ts` 里的 `inspectSessionEvents` | 未单独测 | 待查 | 低频（统计页），先确认现在还有哪些调用、触发频率多少 |

### P5、P6 的线索（2026-11-10）

做「打开中的会话读一屏」（见已完成表最后一行）时顺带量的。单机、合成会话、归档在内存里、不含文件解析，时间只看量级。这两处那一次没有改。

- **每次读都把整份会话快照校验一遍（P6）。** `SessionController` 每次读都调 `SessionReadModel.snapshot()`，`sharedView` 对整份 surface 和工具视图走一遍 `assertJson`。10k 事件约 12.8 毫秒，20k 约 24.7 毫秒（每轮 30 次工具调用时约 59 毫秒），40k 约 125 毫秒，其中约 90% 是 `assertJson`。和读的窗口多大无关。
- **打开后第一次读要回放读模型（P5）。** 10k 事件 / 1,668 次工具调用约 0.41 秒，20k / 3,334 次约 1.26 秒，20k / 8,850 次约 7.6 秒，40k / 17,670 次约 35 秒，按工具调用次数是平方增长。CPU 采样：`applyTool`（`durable-session.ts`，每个 `tool/call` 对全部工具过滤再排序）约 36–39%，投影注册表的 `immutableState`（每次得到新数组都把全部子项走一遍）约 26–36%，排序的比较函数约 12–14%。
- **可以试的方向：** 按状态对象缓存已经校验过的视图，状态没变时重复读直接返回；`assertJson` 跳过已经校验并冻结的子树；工具状态按顺序追加时不重新排序；surface 和工具状态换成追加时不复制整个数组的结构（要动投影状态的版本和检查点）。
- **还没有规模测试的整份读：** `SessionController` 的 `inspectEvents`、冷会话的读模型、`export`、打开中的会话第一次建读模型。这几处没有登记到 `scripts/scale-test-coverage.json`，各自的触发频率还没有逐个确认。

### 启动（2026-12-19）

加启动预算（[性能与内存约定](../coding-standards/perf-memory-conventions.md)第 10 条）时量的。Host 用全新的数据目录、假模型启动一次，到报告就绪为止加载 1,323 个模块文件：自己的代码 6.6 MB，第三方代码 18.6 MB（79 个包）。4 核的云端 Linux 机器上约 3.0～3.5 秒，就绪时常驻内存约 280～320 MB。第三方代码的 97% 在 S1～S3 三项的依赖里（79 个包里的 70 个；其中 `ws` 132 KB Host 自己的服务端也用）。下表的耗时和内存是在一个空的 Node 进程里单独 `import` 这个包量的，只看量级。预算把现在的数锁住了，下面几项做完后要跑 `--tighten` 收紧。

| # | 进程 | 启动时加载了什么 | 量到的数 | 状态 | 方案 / 下一步 |
|---|---|---|---|---|---|
| S1 | Host | **TypeScript 编译器。** `packages/composition/cordis-adapter/src/plugin-artifact.ts` 校验插件制品时用它解析每个模块、核对 import，Host 每次启动都要校验内置插件的制品（68 个模块，约 2 MB） | 一个文件 8.7 MB，占第三方代码的 47%；约 330 毫秒，常驻内存约 +70 MB。解析制品的耗时没有单独量 | 待拍板 | 两个方向：制品目录按内容哈希命名，校验过的哈希记下来，没变就不再解析，编译器改成用到时再加载；或者换一个只做词法分析的小解析器。这段校验是安全边界，换解析器要用户定 |
| S2 | Host | **飞书 SDK**（`@larksuiteoapi/node-sdk`，连带 `axios`、`protobufjs`、`lodash.*`、`qs`、`form-data` 等）。`packages/im/im-feishu/src/service.ts` 在文件顶部 import，没有配置飞书也会加载 | SDK 一个文件 6.0 MB，连同依赖 7.0 MB（48 个包）；约 220 毫秒，常驻内存约 +60 MB | 待拍板 | 改成第一次建立飞书连接时再 `await import()`。它同时登记在共享模块表（`shared-modules.generated.ts`）里，要确认自写插件那边的用法 |
| S3 | Host | **邮件收发**（`imapflow`、`nodemailer`，以及 `imapflow` 带进来的 `libmime`、`iconv-lite`、`encoding-japanese`、`socks`、`pino` 等）。`packages/im/im-email/src/service.ts` 在文件顶部 import，没有配置邮箱也会加载 | 2.4 MB（21 个包）；约 115 毫秒，常驻内存约 +40 MB | 待拍板 | 同 S2：第一次连接邮箱时再加载 |
| S4 | 渲染端 | **首屏入口 chunk。** 设置、扩展、Space、轨迹、Markdown 编辑器、数学公式、Mermaid 已经按需加载，剩下的都在入口里 | 入口 JS 2,035 KB（gzip 后约 603 KB），CSS 252 KB | 待查 | 加 `--sourcemap` 构建一次，看入口里各个依赖占多少，再决定拆什么 |
| S5 | Host | **启动时的工作量和数据量的关系没有测过。** 预算量的是全新的数据目录，会话多、会话长的时候启动要读多少文件没有规模测试 | 未量 | 待查 | 合成 100 个和 1,000 个会话的数据目录各启动一次，数启动期间读的文件数和字节数，写成规模测试 |

## 已完成

| 轮次 | 内容 | 效果（实测） | 提交 |
|---|---|---|---|
| 第一轮 | 流式增量不写日志、只走实时通道；投影注册表不再每个片段深拷贝请求上下文；删掉没有调用方的事件缓冲 | run1 一次运行主进程分配约 11.5 GB，其中 58% 来自每个片段深拷贝约 0.9 MB 的请求上下文 | `c6538dd7` |
| 第一轮 | 请求记录只在变化时写完整内容 | run4 日志 8.57 MB → 1.60 MB | `c6538dd7` |
| 第一轮 | 子 Agent 运行时主进程不再整份重读日志；回复渲染共用一个高亮器 | run6 主进程每分钟 2～3.4 GB 分配，渲染进程高亮 1.8 GB | `0e0070a3` |
| 第二轮 | 对话内容只存一份，surface 只做标记 | — | `cd0ff335` |
| 第二轮 | 上下文引擎直接用日志视图 | `stateDigest` 239 → 87 MB，`toLlmInput` 156 → 31 MB，对话 `cacheKey` 133 → 约 0 MB（run7 → run8） | `015b273f` |
| 第二轮 | 流式 Markdown 解析降频、处理器常驻 | 渲染进程 Markdown 约 722 MB → 约 48 MB（run7 → run8，run8 时长是两倍） | `297e170c` |
| 第三轮 | P1 自动审查：审查上下文按会话增量折叠（`journal.project`），审查后的检查改 `eventsAfter`；审查语义不变（压缩后仍交原始消息） | 规模测试：第二次审查从归档读的事件数 1k / 10k 都 ≤ 16（旧实现 1008 / 19008）；实机待重跑 | `12810fea` |
| 第三轮 | P2 每次请求查压缩摘要：surface 替换条目记 `compactionId`，`contextInput` 直接从 surface 取 | 规模测试：两次请求之间归档读取 1k / 10k 相同（旧实现 337 / 1533）；实机待重跑 | `1a300840` |
| 第三轮 | P3 子 Agent 面板：按会话常驻折叠状态，只折叠 `inspectSessionEventsAfter(throughSeq)` 的新增事件 | 规模测试：连续轮询 10 次，第二次起归档读取为 0（旧实现 4392 / 85428）；实机待重跑 | `8f1e6d4b` |
| 第三轮 | P4 读旧事件：只校验、深冻结，不再 `snapshotSessionJson` 深拷贝 | 规模测试：读 1k / 10k 条 `snapshotSessionJson` 调用 0 次；实机待重跑 | `45b675b1` |
| 第三轮 | 配套：`pnpm check:scale-tests` 规模测试覆盖检查，hot-path-reads 基线收紧 | — | `d8fe2499`、`24910abc` |
| 审查修复（2026-11-10） | 打开中的会话读一屏、翻页、展开工具详情：会话控制器给每个打开中的会话就地维护轮次、请求、工具调用的位置索引（`history-index.ts`），只读窗口内的事件；子 Agent 一次运行收尾不再从头遍历日志 | 规模测试：1k / 10k 事件的会话，读一屏、翻页、展开工具详情从归档读的事件数相同。旧实现第一次读把归档过两遍（多读 944 / 9,944 条），展开工具详情读 944 / 9,944 条而不是 2 条。合成的 10k 事件会话上每页序列化 320 次 / 141 KB → 240 次 / 102 KB | `2229a9b7`、`06ffe517`、`2831bf67` |
