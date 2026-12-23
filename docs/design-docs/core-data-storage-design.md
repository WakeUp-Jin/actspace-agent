# ActSpace 数据存储结构与职责

本文是存储归属、读写路由与资源边界的现行设计。决策依据（Q1–Q14）、运行态实现落点、SQLite 查询读模型与查询 Worker 见本文第 11–16 节。冷读优化与产品级验证单独列明，不以架构确认代替验收。

## 结构总览

图只表示存储归属与依赖。会话的完整内容可能分在 `sessions/`、`artifacts/` 和 `host-uploads/`，三者都在服务的数据根目录。未提交的粘贴图片另见[目录布局](core-directory-layout.md)。

```mermaid
flowchart TB
    subgraph FACT["会话事实 · 磁盘保存 · 必须保留"]
        J["Session JSONL<br/>会话头、消息、工具事件<br/>业务状态变更、压缩记录"]
        A["托管附件与元数据<br/>正文、归属、大小、摘要"]
        J ---|记录引用| A
    end
    subgraph MEMORY["运行内存 · Agent 工作时使用"]
        R["近期事件缓存<br/>最近一部分原始事件正文"]
        S["当前业务状态<br/>对话 Surface、待办、任务、权限"]
        C["当前模型上下文<br/>提示词、规则、技能、摘要、路径披露"]
        W["待落盘事件<br/>已接纳但尚未确认保存"]
    end
    subgraph QUERY["查询缓存 · 可删除后重建"]
        Q["SQLite<br/>会话列表、搜索、用量统计<br/>上下文历史与追赶游标"]
    end
    subgraph GLOBAL["全局配置 · 独立保存"]
        G["应用与模型配置<br/>跨会话领域记录、专用凭据存储"]
    end
    FACT -->|恢复或按需读取| MEMORY
    FACT -->|按需生成查询数据| QUERY
    GLOBAL -.->|提供运行配置| MEMORY
```

投影是由事件计算出的状态。例如日志保留“新增待办 A、完成待办 A”，内存保留“A 已完成”。近期事件缓存、当前业务状态、模型 Context 和待落盘队列不是同一份数据，也不能使用同一套淘汰规则。

## 1. 核心约束

> Session 的 JSON/JSONL 与配套内容构成完整的会话事实来源。运行内存、SQLite 查询索引和投影检查点均为可重建的派生层；清除这些派生数据后，系统仍能从权威数据恢复约定的会话信息，不丢信息、不改变业务含义。

任何属于会话、需要跨重启保留、不能可靠地从已有事实推出的信息，都必须进入 Session 持久记录。SQLite、运行内存和检查点不能拥有独有的持久会话事实。模型执行从内存 Session/Context 取输入，不等待历史索引；必要的 Session 持久化屏障仍然保留。

跨会话记录按所属领域判断能否重建。连接服务的 `peer-calls.sqlite` 直接保存跨服务调用状态和收据，不能从 Session 重建。凭据独立保管，不复制进聊天日志。完整备份的取舍见第 3 节。

允许临时流式状态和计算中间结果只存在内存；它们不能被标记为已经可靠保存。完整恢复是恢复已确认持久化的业务状态，不保证崩溃前最后一个未提交字符仍在，也不重跑历史工具的外部副作用。

当前实现依据：[存储与可观测性边界](core-storage-and-observability.md)、[Session 持久化契约](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)、[三类读模型](agent-plugin-runtime/agent-spec-runtime-projection.md)。Step 之间的 Context 更新见[上下文引擎规范](上下文管理引擎设计/agent-context-engine.md)，压缩见[上下文压缩](上下文管理引擎设计/agent-context-compaction.md)，披露见[渐进式披露](上下文管理引擎设计/agent-progressive-disclosure.md)，面板见 [front-Context面板规范](frontend/front-Context面板规范.md)。

## 2. 完整 Session 的边界

完整会话采用以下逻辑边界：

```text
Session 数据包
├── journal.jsonl     会话头、结构化事件及内容引用
├── artifacts/        会话托管制品和元数据
└── host-uploads/     经 Host 上传的附件、状态与待核对清单
```

这是逻辑边界，实际目录见第 3 节及[目录布局](core-directory-layout.md)。导出一份 JSONL 无法带走引用的正文。恢复前要核对日志、制品和上传状态是否属于同一份备份。

[任务入口](../../packages/host/agent-host/src/plugins/tasks.ts)先按 `submissionId` 持久化附件绑定，再接纳任务。确认后从 `host-uploads/unsettled.json` 移除待核对项，保留文件和绑定。服务启动时将尚待确认的绑定与账本核对。[上传维护](../../packages/host/agent-host/src/uploads.ts)定期检查待核对项，清理创建超过 24 小时的未绑定上传。创建中断而没有状态文件的目录按修改时间判断。已确认的附件不会因文件较旧就过期。

不要丢掉待核对清单。缺失、JSON 语法错误或版本、结构不匹配时会重新枚举符合上传 ID 格式的目录。编辑重发移除的任务已不在当前账本里，重新核对可能解除其附件绑定。见[存储遗留问题](../exec-plans/tech-debt-tracker.md)。

结构化事实进入日志，大内容由配套存储承接，日志记录稳定引用及完整性校验信息。需要保留的内容不能只引用可能被清理的临时文件。恢复、复制和分叉都必须覆盖所需内容及归属校验，不能因更换目录或原会话被删除而留下悬空引用。

不要求把用户整个 workspace 复制进 Session。若历史请求或工具结果需要保留某段当时的文件内容，应保存实际使用的内容或受管副本；仅保存路径、hash 或可被删除的外部版本号，不能保证恢复正文。凭据不属于历史请求正文的保留范围。

恢复一个会话需要完整 Session 数据包；恢复整个应用需要所有领域权威记录、受管内容及专用凭据存储。两者均不以 SQLite 查询索引仍然存在为前提。

## 3. 各存储角色

| 角色 | 保存什么 | 是否可能保存唯一一份数据 | 丢失后的处理 |
| --- | --- | --- | --- |
| Session 日志 | 消息、工具结果、状态变更、请求信息与内容引用 | 可以，是权威来源 | 真实数据损失，需备份保护 |
| Session 配套内容 | 图片、附件、完整大输出等 | 可以，是数据包的一部分 | 真实内容损失，不能当缓存清理 |
| 桌面端粘贴图片 | `<userData>/artifacts/composer-attachments/` | 提交前可能是本地唯一副本 | 清理前核对未发送草稿和仍引用文件的任务 |
| Host 上传 | `host-uploads/<id>/content`、`state.json` 和根下的 `unsettled.json` | 可以，正文、归属与绑定共同决定能否恢复 | 连同清单保留整个上传目录 |
| 服务与设备身份 | `host-auth/devices.json` 中的 Host 身份、已配对设备和令牌哈希 | 可以 | 与服务数据一起保护，按敏感信息管理 |
| 跨服务调用库 `peer-calls.sqlite` | 待发调用、投递进度、成员变更和权限收据 | 可以，[连接服务](../../packages/connections/connections/src/call-store.ts)直接更新记录 | 纳入一致性备份，不能靠会话或查询索引重建 |
| 全局领域记录、身份、凭据与装配配置 | 工作区、Space、服务设置和其他跨会话状态 | 可以 | 与会话及附件一起保护，按[安全约束](../SECURITY.md)限制备份访问 |
| 运行内存 | 当前状态、已加载内容、计算中间结果 | 不可以 | 从权威记录恢复 |
| SQLite 查询索引 | 检索文本、明细、统计、关联、分页索引 | 不可以 | 从权威记录及内容元数据重建 |
| 投影检查点对象 | 某个事件位置的 reducer 状态与版本；当前用于派生缓存，不新增独立 JSON 检查点文件 | 不可以 | 校验后使用；失效则丢弃重算 |

完整备份要保留上表中无法从其他来源恢复的记录。只有来源完整且有重建路径的派生数据才可排除。查询索引可以承担历史列表、筛选和统计读取，业务操作不得靠直接修改索引保存状态。仅凭文件扩展名无法判断能否清理。

## 4. 哪些事实必须保存

| 类别 | 应保留的事实 | 可以派生的结果 |
| --- | --- | --- |
| 消息 | 用户输入、最终模型回复、需要保留的修改/替换 | 消息数、列表预览 |
| 工具 | 调用 ID、参数、结果、错误、时间与完整内容/附件引用 | 调用次数、累计耗时 |
| 执行过程 | Turn/Step 开始、结束、取消、失败及关联 ID | 当前状态、已完成轮数 |
| 用量 | 请求报告的 Token、费用及来源；估算费用所依据的价格与规则 | 总 Token、按天费用汇总 |
| 模型请求 | 模型身份、实际参数、上下文窗口、恢复与追溯所需的实际输入记录 | 模型使用分布 |
| 上下文管理 | 压缩结果及替换范围、补充内容、披露状态的恢复依据 | 面板统计、趋势、占用估算 |
| 会话功能 | 标题、置顶/归档、模式、待办、目标、委派等变更 | 列表展示、进度展示 |
| 恢复与关联 | 父子关系、分叉关系、已接纳消息的身份 | 关联查询索引 |

此表是完整性核对清单，不代表每项已有事件或接口，也不要求引入尚不存在的产品功能。

上下文状态必须能够由数据包恢复：摘要结果不能靠再次调用模型重新生成；活跃/睡眠路径若依赖不能稳定重算的决策，就记录该决策或状态变化。确定可重算的状态可以只保存输入事实和必要的语义版本，不要求每 Step 重复落一整份 Context。

费用以请求当时的结果和价格快照为准。区分服务商报告与估算，历史账单不随当前价格重算。字段和币种处理见[目录与费用](model-context/agent-model-catalog-and-usage-cost.md)。

历史请求的规则、工具定义和模型参数按[请求记录](agent-plugin-runtime/agent-spec-request-record.md)还原。会话查询用的 SQLite 索引只保存派生数据，不能用今天的配置填补缺失的历史依据。

## 5. 写入：接纳和可靠保存是两个阶段

```mermaid
flowchart TD
    A[业务产生事件] --> B[Session 串行接纳与增量校验]
    B --> C[更新 Journal 与有效 Surface<br/>推进 acceptedSeq]
    C --> D[进入待落盘队列<br/>达到预算时调用方等待]
    D --> E[发布已接纳事件通知<br/>当前读模型增量更新]
    D --> F[定时器、阈值或显式 flush 触发写入]
    F --> G[JSONL 追加并 fsync]
    G --> H[推进 durableSeq]
    H --> I[后续 append 或 flush<br/>释放超预算且已落盘的旧正文]
    G -- 失败 --> X[阻断后续写入并报告错误]
```

- `acceptedSeq` 是已接纳水位，`durableSeq` 是可靠保存水位。已接纳通知、实时展示和 append 返回均不能单独当作 fsync 确认；可靠保存由 awaited `flush` 屏障确认。
- 默认写入延迟定时器为 200 ms，队列预算为 128 条 / 256 KiB，显式 flush 可提前触发。背压计入待写和在途批次；200 ms 不是磁盘完成时限，单个大事件或未保存批次可超过预算。
- 涉及托管附件时，先保存正文、元数据并 fsync，再取得引用写入事件。附件成功而日志失败可能留下未引用内容；这不等于已实现通用垃圾回收。
- LLM dispatch、工具执行和后续安全边界继续等待各自持久化屏障；会话查询索引不参与这些完成条件，也不会因每条实时事件自动启动索引。
- Journal 校验或 Surface 发布失败回退本次接纳；事件已经接纳后发生持久化失败，则保留失败状态并阻断写入，不能把两种失败都描述成自动撤销业务。

Step 工具批次完成后的 Context 更新见[上下文引擎规范](上下文管理引擎设计/agent-context-engine.md)「每个 Step 的顺序」，自动压缩见[上下文压缩](上下文管理引擎设计/agent-context-compaction.md)。压缩改变后续模型输入，不删除旧日志；近期正文释放也不会代替模型上下文压缩。

## 6. 读取：执行、实时展示与历史查询分别路由

```mermaid
flowchart TD
    R[读取请求] --> T{用途}
    T -->|Agent 当前执行| M[Session / Context 当前内存状态]
    M -->|需要旧事件| J[Journal 范围读取]
    J -->|缓存缺失| F[Provider 按文件位置回读 JSONL]
    T -->|前端实时状态| V[运行时只读投影]
    T -->|聊天消息窗口| L{会话已打开？}
    L -->|是| J
    L -->|否| C[冷缓存 inspect 完整快照<br/>生成投影后截取窗口]
    T -->|列表、搜索、统计、上下文历史| Q[历史查询服务检查来源与水位]
    Q -->|已追上| DB[查询 SQLite]
    Q -->|落后且游标有效| B[从文件游标分批读取新增事件]
    Q -->|索引缺失或失效| BUILD[从事实文件重建相关索引]
    B --> DB
    BUILD --> DB
    RE[Agent 重启恢复] --> FULL[当前仍可 inspect 全量日志<br/>校验并重建运行内存]
```

Agent Loop 衔接上下轮、恢复会话时不依赖 SQLite 会话查询索引。前端按需读取数据，实时状态取内存，聊天窗口走 Session，列表/搜索/统计/上下文历史走查询服务。Context 面板没有实时实例时，允许显示最近请求并标记 last-request / stale。

查询服务以来源 stamp、codec/投影版本、水位与游标判断追赶或重建。打开的 Session 查询来源以 durableSeq 为上限。索引落后时可返回同步进度或带状态的旧结果，不能冒充完整统计；降级读取有预算限制，不保证任意规模都能立即回退成功。

当前 Journal 文件范围读取是 Host 注入的同步接口；查询索引的 `readEventBatch` 则由 JSONL Worker 分批读取。这是两个不同用途的端口。冷打开、冷会话浏览和全量导出仍可能完整读取日志；本轮没有新增文件检查点，也没有承诺所有读取都是增量或异步。

## 7. 模块分工

职责名称不代表需要新增同名服务或 package。

| 模块 | 职责 |
| --- | --- |
| 业务插件、Context Engine | 定义事实和事件；只更新受影响模块；需要保留的结果提交给 Session |
| session/journal | 接纳、校验、排序与会话语义 |
| session/persistence | 协调写入、持久确认、恢复和分叉 |
| session/storage、session/jsonl | 实际保存/读取、游标、租约及物理恢复 |
| Artifact Store | 内容持久化、完整性、会话归属与引用生命周期 |
| session/projection | 可复用的事实计算规则和投影语义 |
| 投影检查点对象 | 保存与恢复派生状态，不接受独立业务修改；当前没有新增文件写入器 |
| 历史查询服务 | 统一查询契约，选择内存、SQLite 或事实读取路径，报告完整性与进度 |
| SQLite 索引模块 | 查询表、索引及处理水位，不接受业务事实直接写入 |
| 前端 | 调用后端接口，显示结果、版本与同步状态 |

现有 UsageReadModelService 已涉及会话目录、Usage 和 Context 历史。名称与职责是否调整，待审计后决定。内存、SQLite、检查点应共享业务计算语义，避免各自维护一套不一致规则；具体代码复用方式仍待设计。

## 8. 现有实现的核对清单

下列是长期完整性与产品级核对清单，不能把已通过的包测试等同于清单全量或真实界面验收：

- SQLite 重建是否保持费用依据、请求去重、历史模型信息和其他业务含义。
- 会话功能是否存在只保存在索引、内存或旁路文件的权威事实。
- Context 的压缩、补充、活跃/睡眠状态是否具有完整恢复依据。
- 内存和历史投影的计算语义是否一致，检查点是否可安全失效重建。
- `artifacts/` 与 Session 日志分离时，完整保存、复制、导出、分叉和恢复是否覆盖所有引用。
- `global-usage-reset.json` 已退役：首次查询不再创建统计起点，旧文件保留但不参与统计。历史请求和 Token 以 Session Journal 为准。时间范围只在查询时应用，旧版截断与索引升级见[模型目录与费用设计](model-context/agent-model-catalog-and-usage-cost.md)。
- 暂存输入、临时输出与正式受管内容的转正、保留和清理边界。
- 无索引、索引落后、损坏及查询预算不足时，是否正确区分未完成和真实空结果。

后续验证应包含：保留权威数据，清空派生数据后重建，比较会话状态、请求证据、历史统计和内容引用；覆盖缺失附件与不兼容检查点。该验证是后续计划，不在本轮操作用户实际数据。

## 9. DeepSeek Harness 的参考作用

以下为外部参考快照（DeepSeek Harness 仓库提交 d743267388，仅静态核对，不在本仓库内；本地曾克隆到 `tmp/deepseek-harness`，该目录被 gitignore，新克隆没有）。借鉴它的 Session 持久化、内存投影、派生检查点和查询边界；不据此断言它全部业务存储符合本文的 JSON 权威来源原则。

- session-projection 按事件推进各 unit，未改变的状态可复用引用。
- projection cache 经 storage-domain 保存，cachedSnapshot 从内存表读取；base 配置每 200 事件/5000ms 节流，并有强制写入点。
- 普通冷观察与 Agent resume 仍有 handle.read(0, undefined)；检查点不等于消除了完整日志读取。
- 正常请求从 session.deriveMessages() 读取消息。
- base 默认 openAt: never 关闭 SQLite 全文搜索，精确读取仍可用。
- 通用 storage-domain 可以接 JSON 或 SQLite。ActSpace 的会话记录采用 JSON/JSONL 和配套内容，查询索引可重建，跨服务调用库另见第 3 节。

核对入口（快照 `packages/` 下的路径）：`api/session-controller/src/list.ts` 的 projectionsFor、`api/session-controller/src/index.ts` 的 projections 与 liveProjections、`session-query/session-query/src/observation.ts` 的 read 与 preparedProjections、`session-query/session-query/src/cold-read.ts` 的 readColdSessionLog、`session/session-projection-cache/src/index.ts` 的 cachedSnapshot 与 hydratePrepared、`core/agent-loop/src/index.ts` 的 resumeWith、`core/agent-loop/src/agent.ts` 的 buildRequest。

## 10. 交付边界

增量校验、持久写入背压、已落盘正文释放、当前业务投影和附件 fsync 已完成。

- Journal 默认近期正文预算为 512 条 / 4 MiB，只释放 durable 前缀；无历史回读能力的临时或内存后端不能丢掉唯一事实。
- 4 MiB 不是进程内存上限。当前 Surface、业务记录、去重 ID、文件位置索引和工具视图仍有各自开销。
- 冷恢复、冷会话分页、显式导出仍可全量加载；新文件检查点、物理分段和附件目录迁移均未实施。
- 完整附件备份/通用垃圾回收、全应用事实字段审计及真实 Provider、Electron、断电验证不因本轮存储测试通过而自动视为完成。

后续优化应根据冷读和恢复测量另行确定。Session 文件和附件保存完整会话事实，恢复会话无需查询索引。

## 11. 每轮变化：计算位置与持久化位置分别决定

“内存能不能处理”是资源问题，“重启后需不需要恢复”是持久化问题。内存计算便宜，并不意味着可恢复状态可以只保存在内存。

| 状态 | 计算/使用位置 | 持久依据 |
| --- | --- | --- |
| 流式回复草稿、临时 UI 进度 | 内存 | Q3：不承诺逐字符恢复；未提交部分不能宣称已保存 |
| 最终模型回复、工具结果 | 内存参与后续模型输入 | Session 事件及必要附件 |
| 请求身份、模型参数、用量、结束原因 | 内存推进执行和实时展示 | Session 事件；历史费用应有稳定依据 |
| 待办、目标、模式、会话级设置 | 内存中的业务投影 | Session 状态变更事件 |
| 活跃/睡眠路径、压缩替换与补充内容 | Context 内存状态 | 足以重建的事件、决策与内容引用 |
| 累计 Token、轮数、耗时 | 统一规则计算；实时可在内存累计 | 原始事件可重算；SQLite 保存查询结果 |
| 历史搜索、跨会话分页、大规模聚合 | 历史查询服务 | SQLite 派生结果及来源水位；原始事实仍在日志 |

```mermaid
flowchart TD
    A[模型调用 / 返回 / 工具批次产生变化] --> B[更新临时内存状态]
    B --> C{是否需要跨重启保留}
    C -- 否 --> D[仅作为临时状态使用]
    C -- 是 --> E[形成 Session 事件与内容引用]
    E --> F[日志与必要附件达到持久化边界]
    F --> G[推进已持久化版本]
    G --> H[更新受影响 Context 模块]
    H --> I[工具批次完整后检查压缩]
    I --> J[必要时压缩并保存结果，再进入下一调用]
    F --> K[历史查询按需追赶 SQLite]
```

图不要求每个字符单独落盘；具体确认时机见第 12 节 Q4；工具外部副作用还需要 Q10 的恢复规则。

## 12. 决策记录 Q1–Q14

本表保留各决策的原建议措辞作为依据。其中“需确认/另定”的扩展能力不等于已实现；具体代码落点、资源边界和验证结果见第 14 节。

| 编号 | 决策问题 | 已接受方向及原讨论依据 |
| --- | --- | --- |
| Q1 | “内存处理不了就用 SQLite”是否允许 Agent 内部执行读 SQL？ | 会话执行链路不依赖 SQLite 查询索引。大历史通过分批日志读取、内存淘汰与文件检查点解决；SQLite 承担产品历史查询的大计算。若要例外，必须明确调用范围及查询索引不可用时的行为。 |
| Q2 | “业务设置用 Session”是否包含用户全局设置？ | 会话设置如模式、目标、模型覆盖进入 Session；应用默认模型、工作区登记、跨会话任务等保存为独立领域 JSON/JSONL。会话记录实际使用的有效配置，凭据仍走专用存储。不要把全局设置绑在某个偶然会话上。 |
| Q3 | 完整恢复需要保留最终结果，还是每个流式片段和历史请求精确正文？ | 建议保留已接受消息、最终结果、工具完整输出、失败/重试的必要事实和实际请求内容依据；逐字符流式片段默认不保证。历史还原目标是还原已保存输入输出与状态，不保证外部模型再次调用得到相同结果。精确请求范围需确认。 |
| Q4 | 用户消息何时算发送成功？落盘失败后还能否进入下一步？ | 区分已接纳和已保存。可可靠恢复的发送确认应在持久化后；持久化失败不进入依赖该事实的下一步，可展示未保存草稿并重试。流式输出可批量提交，频率通过测量确定。 |
| Q5 | 修改会话设置或全局默认值，在当前 Step、下一 Step 还是下一 Turn 生效？ | 当前在途请求固定配置，后续请求按明确规则生效并记录实际选择；安全相关撤销单独定义及时生效规则。会话覆盖优先于全局默认，历史记录不随今日默认改变。 |
| Q6 | JSON 投影检查点现在启用，还是仅预留？保存什么？ | 先统一检查点契约与兼容校验，是否启用及阈值由冷恢复测量决定。需要备用加速就必须实际写入；只预留接口不提供恢复收益。执行恢复所需检查点不能只能从 SQLite 取得。 |
| Q7 | Context 已压缩、前端历史已走 SQLite 后，运行时是否仍随完整历史增长？ | 结论：先消除全量重复校验和计算，再释放已持久化旧事件正文；保留当前状态、未完成事务和近期窗口，完整历史通过文件范围读取。模型 Context 压缩独立；不改变日志格式、分段或删除历史。 |
| Q8 | 前端能否先显示落后的历史统计？ | 可以，但标明统计截至位置、同步中、部分结果或失败；新产生的内容由实时投影显示。SQLite 不可用时有界降级或重建，不能返回伪完整的零值。 |
| Q9 | 附件共享、分叉、导出、删除如何保持完整？ | 保证逻辑数据包闭合，可使用独立存储加引用收集；分叉不能因父会话删除丢内容。暂存转正式后才写可靠引用；垃圾回收需识别所有有效引用和在途写入。具体去重/复制与物理目录另定。 |
| Q10 | 工具已执行但结果未落盘，重启后如何处理？ | 记录调用身份及可恢复状态；恢复历史不自动重放外部副作用。不确定的调用明确标记，由工具按幂等查询、补结果或人工处理恢复，不能默认再执行一次。 |
| Q11 | Agent 能否显式调用“搜索历史会话”工具，间接使用 SQLite？ | 作为可选工具可以单独讨论；必须区分工具能力失败与核心执行失败。保守基线暂不新增此例外，也不让工具索引结果自动成为下一轮的完整会话来源。 |
| Q12 | 跨会话操作、父子会话、全局任务由谁拥有事实？ | 每项事实确定一个所有者，其他地方保存稳定引用。跨领域操作记录操作 ID 和恢复依据，不以两处独立写成功作为隐含原子性保证；避免为了全局查询把可变事实复制到每个 Session。 |
| Q13 | 旧版本日志、缺失附件、索引独有旧数据如何迁移？ | 先审计和备份，显式版本化；无法恢复的信息标为缺失，不编造历史。只有确认无独有事实后才允许丢弃旧索引。损坏日志与损坏缓存分别处理。 |
| Q14 | 哪些文件进入完整备份？哪些可以清理？ | 按第 3 节的存储角色逐项判断。保留 `peer-calls.sqlite` 等独有事实，排除派生索引前确认来源完整。带正文的缓存仍需限制访问并按保留期限清理。 |

### Q7 澄清：压缩、历史查询与运行时成本是不同问题

Q7 的出发点：模型 Context 由压缩控制，前端历史由 SQLite 查询，统计应增量，因此需要说明剩余问题。这个目标分工成立，但不能据此判定当前实现的全部运行成本已与历史长度无关。

| 对象 | 随历史增长意味着什么 | 本项是否要求新设计 |
| --- | --- | --- |
| 模型实际 Context | 压缩后只使用保留内容与摘要，不等于完整日志 | 不另设计一套；沿用已确认的 Step 安全点压缩方向 |
| 前端历史 | SQLite 可加速分页/筛选；接口分页与前端渲染范围仍需正确实现 | 沿用历史查询方向，不把 SQLite 当无限量前端渲染的替代品 |
| 磁盘 Journal | 完整历史随事件追加增长，即使旧内容不再进入模型 Context | 正常保留事实；本项不提出删日志或强制分段 |
| 运行时全量事件与计算辅助状态 | 即便模型只用小 Context，程序可能仍保留并扫描完整历史 | 这是本项真正需要审计和测量的范围 |

实施前的静态证据（以下描述保留作为问题来源，不再代表重构后实现）：

- `packages/session/session-journal/src/journal.ts` 的 `#events` 保留事件数组，与 `#surface` 分开。`append()` 构造 `nextEvents = [...this.#events, event]`，调用全量 `validateSessionEvents` 并计算有效事件；`events` getter 还复制一次数组。数组复制不表示每次深拷贝全部历史正文，但仍随事件数量增加引用复制与遍历工作。
- `packages/session/session-journal/src/invariant-validator.ts` 的 `validateSessionEvents()` 遍历所给事件序列。把前端查询迁至 SQLite 不会自动消除这一执行写入路径成本。
- `packages/session/session-projection/src/facts.ts` 的用量总数使用增量替换公式，但 `selected` 保存按请求记录、`requests` 保存关联；更新中存在对象展开和 `Object.values(selected).some(...)`。因此“总数增量”不等于“所有中间状态和每次更新都固定成本”。
- `packages/core/runtime/src/session/session-controller.ts` 已对 live model 应用水位后的事件，但读取 `journal.events` 的数组复制和 Journal 自身成本仍独立存在。

这些是代码形态证据，不是性能测量；尚未证明在用户当前数据规模下构成可感知瓶颈。

建议把 Q7 收窄为：保持 Context 压缩、SQLite 历史查询和完整 JSONL 事实源；另行测量长会话的运行时内存、每次追加/校验、统计辅助状态与冷恢复成本。根据证据决定是否做增量校验、受控历史保留或按需恢复，不提前批准新文件格式、分段和迁移。Q7 已确认并实施，结果见第 14 节。

## 13. 产品级完整性核对与验收边界

增量运行态重构已完成。更广的产品级核对仍按事实清单推进：业务字段 → 唯一写入者 → JSON/JSONL 事件或领域记录 → 所需正文 → 内存计算 → 可选 SQLite 投影 → 恢复方式。

下列是完整性验收目标，不能全部标记为本轮已验证，也不授权操作真实用户数据：

- 会话查询索引不可用时，Agent 仍能创建、恢复并继续执行会话。正常上下轮读取不访问该索引。
- 仅保留权威文件和受管内容，重新建立内存、索引、检查点后，状态和历史查询含义一致。
- 会话查询索引延迟或失败只影响相关查询，不吞掉已保存消息，不阻塞无关执行。连接插件依赖的调用库有独立的恢复要求，见第 3 节。
- 检查点失效、日志损坏、附件缺失分别有明确行为。
- 中途崩溃不导致重复工具副作用、错误发送确认或分叉附件丢失。
- 使用当前配置重建旧数据时，不改变历史模型、费用及请求证据。

当前实现未新增数据库或文件检查点写入器，也未移动附件目录。真实 Provider、Electron 和断电验证未执行。

## 14. 运行态实现落点与边界

| 模块 | 当前职责与实现 |
| --- | --- |
| Journal | `SessionEventValidator` 增量校验；失败只撤回触及的关系、事务与 seq；Surface 在事务完整后更新。普通追加不重放旧事件。去重 ID 保留，已结束 request/tool/inbox 的过程记录释放。 |
| JSONL provider | 文件仍为原 `journal.jsonl`；物理句柄不常驻全量正文，也不在每批追加重编码全历史。`JsonlEventHistory` 保留字节位置，用固定 fd 回读范围；索引不另存权威数据文件。 |
| Session Persistence | accepted 与 durable 分离。默认 200 ms 延迟定时器、128 事件 / 256 KiB 写入预算，生产者等待慢磁盘；失败保留 blocked 状态。达到 durable 边界后允许 Journal 释放旧正文。 |
| Journal 近期窗口 | 默认最多 512 条、序列化正文预算 4 MiB；仅淘汰 durable 前缀。未保存事件及校验器里的未完成事务仍保留；临时 Session 或没有历史读取能力的 provider 不丢弃唯一事实。 |
| 当前业务状态 | `journal.project()` 首次分批重放，此后只处理水位后事件。Inbox、Todo、Workspace、权限和消息去重采用当前投影；Task 更新从已有快照归并新增事件。 |
| Context | Reducer / Disclosure 按序号范围迭代；Supplements 缓存当前状态并保留重锚需要的最后持久版本。压缩摘要从当前 Surface 定位，无需每 Step 扫全部历史。 |
| Runtime Projection | 完成定义注册后 `seal()`，不留第二份完整重放正文；仅保留 512 条事件指纹用于重复投递核对，超出证明范围明确要求 resync。未完成投影事务仍留存。 |
| 实时统计 | `providerUsage` 投影的 `stateVersion` 为 3。按请求处理用量、重试和辅助尝试，Step 收尾释放关联缓存。已知零费用与未知费用分开处理。详见[Runtime 投影](agent-plugin-runtime/agent-spec-runtime-projection.md) |
| 前端查询 | 保留现有 SQLite 查询协议。`flush` 不再主动全量重建冷历史缓存；实时数据来自 live model；打开会话的窗口从 Journal 按范围读取，投影缓存按[会话存储规范](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)第 5 节刷新。SQLite 查询时按来源水位追赶，实时事件不强制触发索引。 |
| 附件 | `artifacts/` 的制品和元数据有独立归属及摘要校验。另保留 `host-uploads/` 下的上传正文、绑定和待核对清单。见第 2、3 节。 |

### 历史读取契约

- `readEvents(start, end)` 是显式、可能触发文件 I/O 的完整范围读取，end 不包含在范围内；缺失或不匹配报错，不把近期窗口伪装成完整历史。
- `iterateEvents()` 每批最多 128 条，供冷初始化或增量调用方使用；Host 文件读取每页约 256 KiB，单个大事件可以超过页预算。
- `eventsAfter()` 返回指定水位后的事件；`latestEvent()` 使用事件类型的轻量 seq 索引。旧 `events` getter 仅作兼容完整读取，生产热路径已迁移。
- JSONL 回读目前是 Host 注入的同步范围读取，避免改写现有同步业务接口；频繁当前状态使用内存投影，冷恢复/显式历史读取可能占用 Host 线程。不能宣称这是异步流式冷启动。

### 不应夸大的结论

4 MiB 约束的是近期事件的序列化正文，不是 JS heap 或进程总内存。当前 Surface、业务记录、去重 ID、字节索引和前端工具视图仍可能随有效业务规模增长。未启用压缩时，Surface 自然也会增长。显式全量导出/检查、现有冷打开 `inspect()` 仍可临时加载完整日志。当前没有增加文件投影检查点，也没有改变物理日志格式或保证所有历史操作 O(1)。

十万条普通事件验证覆盖增量校验次数、文件完整回读、近期正文上限、关闭重开和 seq 连续性；它不是十万次真实模型/工具调用的内存基准。增量校验次数的用例在 `packages/session/session-journal/src/test/incremental.test.ts`。

## 15. SQLite 查询读模型

### 要解决的问题

使用统计、历史搜索和过去会话查询最终可能面对百万行甚至千万行数据。改版前的实现以 JSON 数据为基础，在分页请求时会重新扫描、过滤、排序和聚合全部候选行，再截取当前页。分页只减少 IPC 返回量，没有减少计算量，因此数据增长后会出现 CPU、内存和响应时间一起上升的问题。

目标是同时保留两件事：

- Session 文件仍然是用户可以检查、备份、迁移和恢复的可读事实源。
- 会话查询库只承担可重建的查询读模型，让筛选、排序、分页、全文搜索和聚合不再扫描完整 JSON。

会话查询库可以重建。请求和历史会话取自 Session。重建 Harness 统计还需要主目录中 `harness/stats/YYYY-MM.jsonl` 和 `archived-sessions.jsonl` 等运行时与归档记录，清理查询缓存时必须保留它们。

### 核心决策

整体存储归属见本文前 10 节。本节只说明查询加速，不代表所有前端读取都经过 SQLite；实时状态与聊天窗口路径见第 6 节。

#### 事实层与查询层

以下相对路径都在主目录下（位置规则见[目录布局设计](core-directory-layout.md)）：

```text
sessions/<session-id>/journal.jsonl         <- 结构化会话事实，可读、可重放
artifacts/                                  <- 被 Session 引用的正式正文与元数据
host-uploads/                               <- 上传正文、任务绑定与待核对清单
cache/usage-read-model.sqlite               <- 派生查询索引，可删除、可重建
```

Session Journal 继续负责 Agent Loop、恢复、上下文、轨迹详情和持久化语义。SQLite 保存用于查询的结构化字段、聚合结果、搜索文档和每个 Session 的同步水位。

SQLite 文件不可直接当作 JSON 打开，这是数据库文件的正常属性；用户仍可直接查看原始 JSONL。为了保持可理解性，系统还应提供导出 JSONL、索引状态和重建入口，不能让 SQLite 成为唯一可解释的副本。

#### 写入与查询水位

会话事件沿 Session 持久化路径写入。Agent 写入无需等待 SQLite。使用统计、历史查询和后台统计任务按需同步，首次打开或重建可能需要分批读取。

服务比较每个来源的 `throughSeq`、物理 `stamp` 和 `codecSetDigest`。已打开会话受 `durableSeq` 限制。来源未变时复用索引，游标有效时只读取落后部分。日志被替换、截断、同水位内容变化或 codec 集变更时重建该会话。提交成功才推进水位。Provider 游标是实现内部令牌，调用者不解释字节偏移。

### 各个读取场景的归属

| 场景 | 首选来源 | 说明 |
| --- | --- | --- |
| Agent Loop、恢复、上下文组装 | Session | 保持后端语义不变，不能因为 UI 索引损坏影响 Agent 运行 |
| 使用统计页面 | SQLite | 结构化筛选、排序、分页、聚合；查询前按来源水位同步 |
| 历史搜索、查询过去会话 | SQLite + FTS5 | 先返回匹配的 Session 摘要和游标；选中某个会话后再从 Session 读取详情 |
| 轨迹详情 | Session | 轨迹需要更完整的事件信息；SQLite 可以保存检索所需的摘要或定位信息，但不取代详情事实源 |
| 轨迹列表/跨会话筛选 | SQLite 可选 | 如果当前页面和轨迹使用同一批 Journal 事件，可以复用索引；详情仍回到 Session |
| SQLite 不可用或同步失败 | 受控 Session fallback | 只允许有限、可取消的降级读取，并把“索引不可用/正在重建”报告给 UI |

历史页面可以把单页上限从当前很小的页面值调大，但“直接全部返回”只适用于会话摘要、日期、模型、计费和命中片段等轻量行。不能把千万条事件正文一次复制到 IPC 和渲染进程；选中会话后再读取详情，仍然是必要的边界。

### SQLite 读模型的内容

[SQLite schema](../../packages/stats/stats-read-model/src/usage-read-model-schema.ts) 当前为 `PRAGMA user_version = 20`。它与 Session 事件版本、请求快照和实时投影版本分别维护。

- `session_catalog` 保存标题、工作区、置顶与归档、会话种类等摘要。`agent_run_count` 按 `turn/end` 累加。
- `usage_activity` 保存主请求和辅助请求的时间、身份、模型、用途、用量、费用和状态。工具调用不单独占请求行，归入相应的 Harness 统计。标识和计量见[请求活动](model-context/agent-token-usage-and-context-state.md)。
- 小时、日和全量汇总支持聚合查询，滑动窗口在边界小时回查明细。`usage_run_cardinality` 由汇总代码维护，不能据此推断界面提供独立的旧版统计接口。
- `usage_search_dimensions` 和 `search_documents` 按模型、服务商、连接和用途复用搜索内容。
- `session_search` / `session_excerpt_search`：标题、每条 user/assistant 消息的前 512 字符，处理字符串和 text block，脱敏后索引。它是历史片段搜索，包含已被上下文压缩替换的历史消息；不是完整正文搜索。
- `usage_projection_*` 保存增量关联所需的精简事实，主请求按 Step、辅助请求按 `logicalRequestId` 关联，支持跨批次重试和终态处理。
- `index_state` 分别维护 Usage 和会话目录的已提交水位。重建进度由 `read_model_builds` 维护。
- `context_*`：Context 面板的上下文历史，按需逐 Session 建，水位独立。只存每次请求的模型与分类合计、最近两次请求的非对话明细、事件、会话统计和 命令统计，不存对话、工具结果和请求体；边界见 [front-Context面板规范](frontend/front-Context面板规范.md) §5.2 和 §6.3。

WAL、单 Worker 写连接、独立 SQLite owner lease、application id、schema 版本和文件权限 0600 均已接线。摘要行标记为 browse-only，不对整份 Session 的关系完整性作承诺；打开会话时仍由原 Session 恢复路径决定写入权限。

### 三种查询流程

#### 使用统计

```mermaid
flowchart TD
    U[Usage 页面筛选与分页] --> M[服务的 stats-read-model 插件]
    M --> C{核对来源与索引水位}
    C -->|相同| Q[SQLite 结构化查询 + rollup]
    C -->|落后| D[读取落后 Session 的增量]
    D --> T[事务更新 activity/rollup/index_state]
    T --> Q
    Q --> P[只返回当前有限结果集]
    D -->|数据库错误| B[尝试重建，单个来源失败另行隔离]
    B -->|重建成功| Q
    B -->|重建失败| F[受控 Session fallback + 明确状态]
```

#### 历史搜索

FTS5 对标题和有限消息片段进行词项、短语搜索。历史查询返回会话摘要与 `nextCursor`，不提供正文命中位置。用户打开会话后再按会话 ID 读取详情。

FTS5 的限制必须在产品行为中体现：默认 tokenizer 适合词项/短语搜索，不等同于任意子串搜索；统计条件仍用普通索引列，不能把所有条件编码成全文查询。

#### 索引损坏或版本变化

```mermaid
flowchart TD
    S[打开查询服务] --> V{schema/application_id/owner 合法?}
    V -->|是| R{水位落后或来源变化？}
    V -->|否| N[持有 owner lease 后删除派生库并重建]
    N --> B[从各自来源重建投影]
    R -->|否| Q[直接查询]
    R -->|是| I[增量同步]
    I -->|成功| Q
    I -->|失败| B
    B -->|成功| Q
    B -->|失败| F[Session fallback + 错误状态]
```

Fallback 是正确性保险，不是常态路径。它必须限制最大读取量、支持取消，并告诉用户当前结果可能较慢；不能静默把全量 JSON 扫描放回每一次分页请求。

### 实际查询链路与验收状态

桌面主进程将 `usage.getActivity` 转发给服务。`stats-read-model` 插件负责读取来源描述符、比较水位和请求事件批次，Storage Provider Worker 负责物理读取和 JSONL 解析，Query Worker 负责 SQLite 投影、检索与聚合。桌面端只收有界结果。批次、队列和失败处理见第 16 节。

只浏览历史时更新目录和搜索片段，无需追赶全部请求明细。用量查询、Space 及 Harness 统计的后台同步也可触发请求索引更新。Context 历史按需建立独立的会话水位。

Workspace admission 继续从 Session 事实恢复；启动时只按批读取 workspace 相关字段，不完整重放 transcript/Usage，也不把 SQLite 当权限事实源。Provider 支持按事件类型过滤返回，但 cursor 仍跨所有物理事件推进。

百万行 Worker 热查询达到初始目标。真实 Journal 一次追加 1,000 行没有达到 250 ms 目标（2026-10 实测 p95 约 358 ms，5,000 行约 1.75 s），用户已接受这个限制；日常一次追加 1–5 条的 p95 约 8 ms。510 万条规模（L）的完整统计验收由用户取消，没有通过记录；M/L/XL 不能用小数据结果替代。

### 一次性实施的验收边界

该改动按一个完整变更集实现，不拆成先写入、再读取、再 Worker 的长期迁移。必须同时满足：

1. Session 写入、flush、revision 语义保持兼容，Agent Loop 的读取路径不改为 SQLite。
2. Usage、历史搜索和过去会话查询通过同一查询服务完成按需同步、游标分页和结构化过滤。
3. SQLite 删除、损坏、schema 变化、Worker 重启后可以从 Session 重建。
4. 增量同步只处理落后的 Session；无变化查询不重新扫描全部数据。
5. 轨迹详情仍能从 Session 得到完整内容；索引中的摘要丢失不影响打开会话。
6. JSONL 仍可直接查看和导出；会话查询库是本地派生文件。
7. 通过小数据、十万行、百万行规模的查询/重建基准，并验证 IPC 返回量有界。

不在这次范围内：把 Session 迁移为 SQLite、把完整 transcript 复制进 SQLite、修改 Work/WorkHub 的持久化协议、让 Agent Loop 依赖 FTS5、或为了“全部返回”取消 IPC 和 UI 的结果上限。

### 当前实现补充

- Provider 轻量描述符只含需要的 Header 字段、完整前缀序号和物理标记。JSONL 实现按需读取头尾，长行或不完整尾部可能需要进一步回读，不能按文件长度估算单次开销。
- 全局会话列表（`sessions.list` 等）的摘要是另一份派生数据，存放在 `cache/session-summaries.json`，和 Journal 的版本指纹配对，规则见[存储规范](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md#5-冷读与缓存)。它和 SQLite 读模型互不依赖，各自从 Journal 重建。
- 标题和片段搜索只作用于本机索引。片段最长 512 字符；它不承诺覆盖消息全部正文，点击会话读取原始详情。会话搜索中未加双引号、以汉字结尾的词允许匹配词首（例如「队列验收」匹配「队列验收一」），双引号内仍按完整词或短语匹配。统计页筛选不变。搜索结果每页 50 条、上限 500，翻页替换结果列表。
- 首次同步、重建、查询与 fallback 状态可见；取消 SQL 查询通过终止查询 Worker 实现，Provider 批读和同步在批次边界检查取消。SQLite 所有者租约防止另一个 Worker 删除活动库。
- Flush 不再主动初始化没人读取的全局摘要缓存；已有缓存仍在 flush 后更新。Journal append/fsync、checkpoint 和 Agent 读取协议保持不变。
- 未打开的其他进程文件以完整前缀供查询，不把它当作跨进程 fsync 确认。文件被替换、截断、同水位 stamp 改变时重建对应 Session。
- 全量查询摘要的复杂度主要取决于不同维度组合数；极高基数与按会话标题筛选仍可能更慢。

#### 后台历史恢复边界

`session_catalog.has_pending_tasks` 来自 Worker 对任务 accept/claim/cancel/finish/recover 事件的增量投影；`catalog_pending_tasks` 只保存尚未完成任务的 id/run id/state，不保存任务正文，不参与调度。侧栏仅用这个提示决定是否补齐后台任务徽标，选中会话、实时事件和确有待处理任务时仍走原 Session 读取与恢复。继承的其他 Session 任务不计入提示。旧调用方没有该字段时保持原行为。

真实 Electron 压测还修复了子智能体恢复扫描：没有 delegation/requested 的父会话直接返回；其余会话通过 Provider Header lineage 排除无关文件，匹配的子会话依然完整校验后才允许恢复写入。该优化不引入 SQLite 恢复依赖。

#### 查询补充

[请求查询](../../packages/stats/stats-read-model/src/usage-activity-query.ts)支持时间范围、状态、模型、服务商和全文检索。兼容入参 `kind` 不提供工具行过滤。请求明细支持游标和偏移量，历史搜索另用游标。全局结果可以复用汇总表，按工作区或部分标题筛选时还会用临时聚合表。

## 16. SQLite 查询 Worker：兼容性、资源和使用边界

这里的“Work”按 Worker 理解，即 Electron/Node 的 `worker_threads`，不是 WorkHub 或多智能体 Work 功能。WorkHub 的兼容性另行讨论，不属于本次 SQLite 读模型方案。

### 结论

`stats-read-model` 在服务进程中管理协议、来源同步与查询生命周期。查询 Worker 按需启动，独占 SQLite 写连接，只接收服务送来的有界数据。桌面主进程不读 Session 批次。

这样做的理由是 SQLite 本身可以很快，但同步的 Journal 解析、FTS5 批量导入、重建和聚合会占用 CPU；同步的 SQLite 查询 API（例如 `DatabaseSync`）还可能直接阻塞 JavaScript 线程。若等到百万行再补 Worker，通常会把 UI 卡顿、取消、重启和打包路径问题一起推迟到风险最高的时候。

### 执行边界

```mermaid
flowchart LR
    UI[桌面查询] --> IPC[桌面主进程]
    IPC --> S[服务 stats-read-model]
    S --> R[Runtime Session reader]
    R --> P[Provider Worker]
    P --> J[Journal]
    R -->|有界事件批次| S
    S --> W[Query Worker]
    W --> DB[(SQLite)]
    W -->|有界结果| S
    LOOP[Agent Loop] --> J
```

服务按查询水位取回事件，Query Worker 校验 schema、初始化 WAL、维护增量索引和 FTS5，负责事务、聚合和分页。Agent 执行和恢复始终通过 Session 读取事实。

Worker 不负责：

- 接管 Session 的写入或 flush。
- 修改 Agent Loop 的恢复、上下文和轨迹事实读取。
- 自动重放不确定的副作用。
- 把完整 Journal 或无限结果集复制给渲染进程。

### 什么时候必须使用 Worker

实现上统一使用 Worker；下面的数值是容量和路由的经验阈值，用于压测、限流和是否允许服务主线程内联小查询，不是 SQLite 的硬上限：

| 信号 | 建议处理 |
| --- | --- |
| 任何全库重建、FTS5 批量导入、跨 Session reconciliation | 始终在 Worker |
| 索引行数超过约 50,000，或索引文件超过约 20–50 MB | 始终在 Worker，结果分页 |
| 单次查询 p95 超过 16 ms，或同步/聚合超过 100 ms | 保持 Worker，增加取消和进度状态 |
| 单次导入超过 1,000–5,000 行 | 分批事务提交，避免一次构造巨型数组 |
| 低于上述规模 | 仍可走同一 Worker；只对测试或极小查询允许内联适配器 |

16 ms 是保持交互流畅的帧预算参考，100 ms 是用户明显感到等待的参考；它们需要在目标设备上用真实数据校准，不能当作承诺的绝对性能。

### 内存与 CPU 影响

Worker 有独立 V8 isolate，SQLite 连接、页缓存、WAL 和排序还会增加原生内存开销。评估时同时观察堆和进程 RSS。

- 按会话、按下表规定的物理批次读取，处理完即释放对象。
- 查询只选择页面需要的列；详情正文按 Session id 回读。
- SQLite 使用事务和索引完成过滤/排序，返回结果硬上限和字段大小上限。
- FTS5 导入不建立无限大的临时 JS 数组，使用批量绑定。
- 同一时刻只允许一个 rebuild；普通查询可以排队但不能无限堆积。
- 提供取消信号；页面关闭时取消未开始的查询，重建则在安全批次边界停止。

验收时分别记录目标平台构建下 Worker 常驻 RSS、重建峰值 RSS、CPU 时间和查询 p95。

### 兼容性与打包约束

`worker_threads` 是 Node/Electron 内置能力，不需要部署外部服务，也不改变 Session 文件格式。主要兼容性风险在工程集成：

1. Worker 脚本必须有稳定的构建产物路径，开发环境和打包后的 `asar`/resources 路径都要能定位。
2. Worker 与服务主线程之间只传可结构化克隆的数据，不传数据库连接、文件句柄或巨型对象。
3. SQLite 文件只能由一个 Worker 拥有写连接；其他查询通过消息进入同一 Worker，避免多连接同时迁移 schema。
4. 数据库使用 WAL 和明确的 schema/application id；版本不匹配时关闭旧连接并重建，不在未知 schema 上继续写。
5. 应用退出时先拒绝新任务，再等待安全批次完成并关闭 SQLite；不能强杀后假设 revision 已推进。
6. Worker 崩溃最多自动重启一次并重新校验索引。重启失败时进入可见的 Session fallback；不自动重放 Agent 或 Work 的副作用。

已有的重型 diff/大 JSON 处理 Worker 经验可以复用这套边界：Worker 崩溃只影响派生查询，重建最多自动尝试一次，事实数据不被 Worker 修改。

### 查询、失败和恢复状态

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Checking: query request
    Checking --> Querying: source unchanged
    Checking --> Reconciling: source changed
    Reconciling --> Querying: transaction committed
    Reconciling --> Rebuilding: database failure
    Rebuilding --> Querying: rebuild success
    Rebuilding --> Fallback: rebuild failed
    Querying --> Idle: bounded result returned
    Fallback --> Idle: bounded Session result + visible status
    Reconciling --> WorkerRestart: worker crash
    WorkerRestart --> Checking: one restart succeeds
    WorkerRestart --> Fallback: restart fails
```

失败路径必须区分三件事：

- 查询没有命中：正常空结果。
- 索引暂时落后：等待同步或显示同步状态。
- 索引损坏/Worker 失败：重建，失败后才降级 Session。

这能避免把“当前没有数据”和“查询系统坏了”混成同一种空白页面。

### 验收和基准

Worker 相关验收至少覆盖：

- 来源未变时不会重新读取完整 Session。
- 增量事件、Session 修改和删除都能推进或重置正确水位。
- FTS5 词项/短语搜索、结构化时间/模型过滤、cursor 翻页结果稳定。
- SQLite 删除、损坏、schema 版本变化可以重建；重建失败会进入可见 fallback。
- Worker 崩溃、重启、取消和应用退出不会损坏 Session，也不会误报索引已同步。
- 10 万、100 万和更大合成数据下，测量重建时间、峰值 RSS、CPU 时间、查询 p95、IPC 返回字节数。
- Agent Loop 在 Worker 停止、SQLite 删除和索引重建期间仍能从 Session 正常恢复和继续运行。

最终是否进一步细调阈值，应以这些基准结果为准；阈值只影响性能策略，不改变 Session 是唯一事实源这一决策。

### 当前实现对照

以下区分实际限制和本节前面的压测参考。来源见 [查询服务](../../packages/stats/stats-read-model/src/usage-read-model.ts)、[事务同步](../../packages/stats/stats-read-model/src/read-model-sync.ts)及 [Worker](../../packages/stats/stats-read-model/src/usage-read-model-worker.ts)。

| 对象 | 上限或策略 |
| --- | --- |
| 来源描述符 | 每批 128 个，最多 2 MiB。Provider Worker 缓存最多 10,000 项、16 MiB 编码量 |
| JSONL | 每批最多 256 个物理事件，目标 256 KiB，单行最多 1 MiB。允许预读下一批 |
| 增量关联 | 每批脏组键、单组关联事件分别限 10,000 项、8 MiB。超限回滚，不推进水位 |
| 写入与清理 | 活动行删除每批 500 条。重建清理及发布按 256 条推进。发布仍以单会话为原子事务 |
| 查询 | 通用队列和 Harness 前台请求各限 8 个。Worker 连续 60 秒无进展则超时 |
| 返回 | 单次结果最多 1 MiB。历史搜索和请求明细最多 500 行，请求明细服务端默认 10 行 |
| Context 历史 | 最多 16 个会话，按消费者续 20 秒需求租约。连续失败后等显式重试 |
| 历史与 Usage 降级 | 各限 1,000 个会话、5,000 个事件、8 MiB。历史按序列化输入计，Usage 按精简状态计，包含元数据 |

等待者取消只释放自己的需求。还有消费者时共享任务继续，否则在批次边界停止并保留游标。实测结果和未通过的规模见第 15 节。

#### SQLite 临时存储的读写策略

本机诊断发现，逐行触发器的临时数据落盘造成大量系统调用；只增大 SQLite 页缓存没有明显收益。Worker 在新的有界追加事务前使用 `temp_store=MEMORY`，保持 WAL 和原来的持久化事务不变。写入与水位仍一起提交。

查询前切回 `temp_store=FILE`，让大排序、DISTINCT 和标题 TEMP 聚合可以落盘；切换会删除 TEMP 表，必须同时失效标题聚合缓存。已有会话的替换、全局删除和 catalog 更新也使用 FILE。已经由历史查询同步过相同 revision/stamp 的 catalog，不阻止第一次 Usage 追加使用 MEMORY。

依据：[SQLite 临时文件](https://www.sqlite.org/tempfiles.html)、[temp_store PRAGMA](https://www.sqlite.org/pragma.html#pragma_temp_store)。这是临时表/索引策略，不是把事实数据库改成内存数据库，也没有关闭事务安全措施。

批内request/run/group关联缓存各最多256项，key/value超过1024字符不缓存；超出缓存的关联仍按原SQL读取。缓存只减少同一批里的重复查询，不替代SQLite持久关联，也不跨revision复用。

### 历史查询的 Session fallback

数据库重建一次仍失败时，在上表限额内使用请求级临时 SQLite。服务按 Session 批读，Worker 复用目录或请求投影、FTS 和分页逻辑。临时库不申请磁盘 owner 租约，完成或异常都关闭。超过限额、SQLite 驱动不可用或查询失败时显式报错，不恢复全库来兜底。

历史查询返回 `readModel.status=fallback`。Usage 降级时 `harnessUnavailable` 表明工具、命令、Skill 和子智能体统计可能缺失，不可把缺失当作零。

目录同步的逐会话指纹由服务保存。每次查询仍核对 Provider 来源，查询 Worker 重启后重新检查。同步预读失败、投影失败或取消时清理在途批次，不推进未提交的水位。

#### 查询目录与失败隔离

Runtime提供`SessionQueryCatalog { sources, failedSessionIds } | null`：逐会话描述符错误不阻断健康会话，null表示Provider未实现可选加速能力。启动workspace admission仍从Session事实恢复并逐会话隔离失败，不能从SQLite授予工作区权限。源读取/缺失codec错误按Session隔离，历史保留failed计数，Usage标识failedSources；SQLite执行错误仍走重建与回退。

codecSetDigest单独持久化，变化时不论revision增长与否都重建该Session。时间字段写入SQL前归一化UTC。页面在解码前按原始字节预算截断拒绝；水位列表仅是最多500项的诊断样本，`sourceWatermarksTruncated`指明不完整，全量来源数与SQL聚合不受影响。

#### 原生 SQL 退出与大 Session 替换

同步 SQL 可能在请求 `terminate()` 后继续运行。查询服务等旧 Worker 退出后才启动替代者，避免争用所有者租约。超时本身不能证明 SQLite 损坏，先保留派生库并报告重试。分块心跳也不保证能在长发布事务中插入其他查询。

隔离源失败会同时失效该 Session 的 Usage、catalog缓存及目录fingerprint；源恢复且revision不变也会重新读取。Provider没有可选批读能力时，历史/正文继续原能力，Usage明确不支持有界查询，不返回假零统计或删除其健康派生行。

### Context 联合实施

Context、Usage 和目录共用查询 Worker，各自维护水位。Context 只请求当前会话的描述符，面板当前值来自只读投影，无需等待全局用量同步，见[Context 面板](frontend/front-Context面板规范.md)第 6 节。

`user_version` 不匹配时重建派生库和索引，按需导入各来源。相同 schema 下重建使用独立构建表，正式行与关联索引在事务提交后一起生效。查询与重建性能仍需分别验证。
