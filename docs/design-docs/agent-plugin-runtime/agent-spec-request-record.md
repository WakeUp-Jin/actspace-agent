# 请求记录：只在变化时写完整内容，估算全部从日志推算

> 管每次模型调用在日志里留下什么（`request/header`、`request/system-prompt`、`request/tools`、`request/context`），以及上下文 token 估算从哪里来。流式输出见[流式输出只走实时通道](agent-spec-live-assistant-stream.md)，事件词汇见[事件模型](agent-spec-dsh-event-model.md)，投影架构见[Runtime Projection](agent-spec-runtime-projection.md)。

## 1. 为什么这样记

早期每次请求都把发给模型的全部输入原样存进 `request/context`，它占了日志的大部分体积。对话因此存了第二份（模型请求本来就由上下文引擎从对话事件重新拼出），不变的提示词和工具每次重写，估算数进了日志还与面板口径不一致，长会话的快照会超过单条记录 1 MiB 的上限而写入失败。

## 2. 原则

凡是发给模型的东西，都能从日志重新拼出来，而且每个组成部分只记一次：**变化时写一份完整、自包含的内容，不变就不写。** 不记差异（要维护 diff/apply 两套逻辑），也不只引用上一份（只加载后半段日志时找不到那一份）。token 估算不进日志，由投影从日志推算。

- 系统提示词不进对话，单独记在 `request/system-prompt`。
- `request/header` 每次都写。它带 `requestId`，轨迹、用量统计、崩溃恢复、日志校验（每个请求必须有 header）都靠它把事件按请求对上。

## 3. 一次请求写哪些事件

顺序固定，都写在 `request/header` 之后、`request/context` 之前：

```
request/header          每次写
request/system-prompt   本次提示词与日志里最近一条不同时才写
request/tools           本次工具与日志里最近一条不同时才写
request/context         每次写
```

- 「不同」按内容 digest 比较，比较对象是**日志里**最近一条同类事件，不是内存。所以进程重启、恢复会话后，只要内容没变就不会重写。子 Agent 有自己的日志，第一次请求时照常写。
- 重试（`loop.ts` 的 `llm/retry` 之后）也走同样的规则，通常不会多写。
- 关系校验（`invariant-validator.ts`）：`request/system-prompt` 和 `request/tools` 只能出现在「已打开、还没写 `request/context`」的请求里，`requestId` 必须相同。`request/context` 仍是每个请求一条。
- `AgentLoop` 的 `contextSources` 是必填项，测试夹具默认带对话和工具两个透传来源。

## 4. 提示词与工具事件

### 4.1 `request/system-prompt`

```
{ requestId, turnId, stepId, digest,
  sections:    [{ owner, id, order, content, provenance? }],   // 系统提示词各段
  modelFacts:  [{ owner, id, order, content }],                // 模型事实（含技能目录）
  contributorProvenance: [...] }                               // 提供方来源
```

- 只存结构化的一份。拼好的文本由 `@actspace/shared` 的 `renderSystemPrompt(sections, modelFacts)` 推出，引擎和轨迹共用。
- `digest` 是上面三项的内容 hash。

### 4.2 `request/tools`

```
{ requestId, turnId, stepId, digest, tools: LlmToolDefinition[] }
```

### 4.3 读取规则

某次请求生效的提示词和工具，是 **seq 不大于该请求 `request/context` 的最近一条** `request/system-prompt` / `request/tools`。所有读取方都用 `@actspace/shared` 里的同一个函数取，不各写一套。

## 5. `request/context` 只留每次都会变的小字段

```
{ requestId, turnId, stepId, snapshot: {
    schemaVersion: 3, sessionId, logicalAgentScopeId,
    contextRevision, throughJournalSeq, surfaceGeneration, turnId, stepId,
    systemPromptDigest, toolsDigest,
    prepared, requestOptions, contextModel,
    compositionDigest, hostCapabilityDigest } }
```

准备请求时已选定安装的，`prepared.modelIdentity` 只记录 `providerId`、`connectionId` 和 `modelKey`。辅助请求在开始和结束事件中带相同的公开字段。旧会话可缺省，无价格时不据当前设置补写。

快照里不存对话、工具、提示词、模型事实和估算明细，每条约 1–2 KB，不需要裁剪逻辑。

## 6. 上下文估算：只从日志推算

### 6.1 一套算法

[共享估算器](../../../packages/util/shared/src/token-estimate.ts)统一上下文面板、输入框圆环、Harness 统计、压缩判断和容量检查的文本计量。

- 文本：所有字符一律 4 个算 1 token（`Math.ceil(length / 4)`）；非字符串内容先 `JSON.stringify`。
- 结构开销：每一项（一段系统提示词、一个工具、一条补充、消息里的一块）加 4 token，每条对话消息再加 4 token。没有整组开销。
- 与服务商报告的输入 token 相比，偏差在百分之几以内。纯中文文本会少算更多，这一点接受。

估算算法变化时更新版本号，避免把不同口径的结果混在一起。

### 6.2 估算明细的定义只有一份

「哪些内容算一项、属于哪个分类、key 是什么」只定义在 [context-entries.ts](../../../packages/util/shared/src/context-entries.ts) 的纯函数里，输入是：

- 系统提示词各段、模型事实；
- 工具；
- 补充上下文；
- 对话；
- 哪些消息是压缩摘要。

分类有六个：系统提示词、规则、技能、工具、对话、压缩摘要。引擎（面板「当前」、自动压缩）和日志折叠（§6.3）都调用它，所以两边的数字一定相同。

### 6.3 上下文估算投影

会话投影 `contextEstimate` 按类别增量计量，避免每个事件都重新估算全部消息。状态构成以[估算实现](../../../packages/util/shared/src/context-estimate.ts)为准。

状态：

- 系统提示词、规则、技能、模型事实、工具的逐项估算（key、分类、标题、估算）。这些项来自最近一条 `request/system-prompt` / `request/tools`，平常几十项。
- 补充上下文的逐项估算，按 `owner/id`。
- 对话的两个合计：`conversation` 和 `summarizedConversation`。
- 上下文窗口沿用最近一次有效值。请求头直接读 `data.contextWindow`，上下文事件读 `data.snapshot.contextModel.contextWindow`。

折叠：

| 事件 | 处理 |
|---|---|
| `request/header` | 更新请求 ID，窗口有效时更新窗口 |
| `request/context` | 有模型键时更新模型快照，缺少有效窗口时保留原窗口 |
| `request/system-prompt` | 系统提示词、规则、技能、模型事实各项整体换成新的 |
| `request/tools` | 工具各项整体换成新的 |
| 追加对话节点（user / assistant / tool 结果等 surface `append`） | 这个节点的估算加进 `conversation` |
| 补充上下文增删 | 增加或删除对应项 |
| 压缩替换（`surface/replaced`，`kind: "replace"`） | 按事件里的被替换估算（§6.3.1）从两个对话合计里减掉，再把摘要节点的估算加进 `summarizedConversation`。本轮被压缩后又重挂的输入按消息序号计回对话，配对的 Skill 正文保留一次。重复压缩不叠加，轮尾移除临时重挂部分。fork 的合成轮尾将它们交给子会话首轮 |
| 其他 | 返回原状态 |

对外提供：当前总数、六个分类合计、上下文窗口、非对话项的明细。每个事件只做一次增量计算，不重算整段对话。

#### 6.3.1 被替换部分的估算写在替换事件上

- 压缩在写 `surface/replaced` 时，在 `data` 里带上：
  - `replacedTokens: { conversation, summarizedConversation }`：被替换范围按当前算法的估算，按节点是否是之前的压缩摘要分开记；
  - `estimatorVersion`。
- 这两个数由压缩代码在提交时用同一个估算函数算出，见 `context-engine/src/compaction.ts` 的 `replacedEstimate`。
- 新写的 `surface/replaced` 必须带这两个字段，codec 校验。目前只有压缩会产生 `replace`；以后新增替换来源也必须带。
- 投影遇到替换事件时，减去这两个数，两个合计都不低于 0。
- 已接受的代价：日志里存了被替换部分的估算数。以后换算法，这个数仍是旧算法的结果，压缩之后的合计会有偏差。`estimatorVersion` 用来识别这种情况。

#### 6.3.2 对话的逐条明细按需现算

投影不保存逐条对话的估算。

- 面板「当前上下文」需要对话明细时，用 §6.2 的同一个函数对当前对话现算一次：
  - 引擎在线时，用引擎实例的内容；
  - 引擎不在线时，用日志折叠出的当前对话（`SessionSurface`），加上投影里的系统提示词、工具和补充项。
- 只在打开面板、翻页时算，不在每个事件上算。

### 6.4 各功能读什么

| 功能 | 来源 |
|---|---|
| 输入框圆环、Web 端百分比 | `contextEstimate` 投影。只有这一个来源 |
| 面板「当前上下文」总数、分类 | 优先使用 `contextEstimate`。缺失时取最近一次请求并标为 `stale`，两者都没有则标为 `unavailable` |
| 面板「当前上下文」明细 | 非对话项来自投影；对话项按需现算（§6.3.2） |
| 面板明细的预览、全文 | 按 key 向引擎实时实例读取（`readContextEntry`）。引擎不在线时没有预览 |
| 对比上一次请求 | 非对话项：SQLite 历史投影在每个 `request/context` 时存下当时的非对话明细，只保留最近 2 次。对话项：seq 在上一次请求的 `request/context` 之后的标为新增；之后被压缩掉的部分由压缩事件标记，不再逐条对比 |
| 趋势图 | 同一个历史投影每次请求记一行：总数、六个分类，外加已有的实际用量 |
| 「工具清单已变化」事件 | 第一条之后，每出现一条 `request/tools` 就记一次 |
| 「模型已切换」事件 | `contextModel` |
| Harness 统计：分类、逐项、估算误差、技能目录、工具曝光 | 同一个折叠在每次请求时的结果；技能目录从 `request/system-prompt` 的模型事实读 |
| 自动压缩触发、容量检查 | 引擎实时内容 + 统一算法（§6.1） |

服务里统计插件的 SQLite 上下文历史（`packages/stats/stats-read-model/src/context-history-projection.ts`）和 Harness 统计（同目录 `harness-stats-projection.ts`）调用和投影**同一个折叠函数**，不读日志里的估算数。估算口径变化时，两处 SQLite 的 projector 版本号都要更新，让已有索引重建。

## 7. 其他读取方

- **轨迹：**
  - 系统行和工具 Schema 读 §4.3 生效的那一条。
  - 「已加载 / 已更新 / 已移除」上下文记录（`context-sections.ts`）比较相邻两条 `request/system-prompt`。
  - 「原始内容」显示 `request/context`，加上当时生效的提示词和工具。
- **历史窗口（`slimHistoryWindow`）：**
  - 加载历史窗口时（初始至多 20 轮，还受事件和字符配额限制），把窗口起点之前最近一条 `request/system-prompt` 和 `request/tools` 一起带上，否则轨迹的系统行显示不出来。
  - 不裁剪 `request/context`：它已经足够小。
- **context-disclosure 插件：** 从 `request/system-prompt` 的 `contributorProvenance` 判断 disclosure 是否启用，读取规则同 §4.3。
- **用量统计与会话列表**。除 `prepared.route`、`prepared.model` 外，[用量活动](../../../packages/stats/stats-read-model/src/usage-activities.ts)还会读取可选的 `prepared.modelIdentity`，用来区分提供商、连接和模型。
- **崩溃恢复（`recovery.ts`）：** 只看 `requestId`。
## 8. 旧会话

旧格式缺字段按无记录处理。不写回退或迁移代码，代码不碰主目录里的用户会话。

## 10. 排除的方案

- **同一个 `request/context` 里省略不变字段，用 digest 标记：** 同一事件会有两种形状，每个读取方都要分开处理。
- **估算明细每次存进日志：** 估算数和真实内容成了两份，换算法时旧数字不会跟着变。
- **投影保存逐条对话估算，压缩时自己减：** 投影状态随消息数增长，还会写进投影缓存。所以改成在替换事件上记录被替换部分的估算。
