# Token Usage 与 Context Projection

> 当前 v2 设计与实现事实。v1 的 `context_snapshot`、独立 Context state 文件和可变 conversation 持久化不再使用。

Session、Surface 和 request snapshot 的规范分别见：

- [`agent-spec-request-record.md`](../agent-plugin-runtime/agent-spec-request-record.md)（请求记录与上下文估算，以它为准）
- [`agent-spec-session-core-persistence-separation.md`](../agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)
- [`agent-spec-session-format-v1.md`](../agent-plugin-runtime/agent-spec-session-format-v1.md)
- [`agent-context-engine.md`](../上下文管理引擎设计/agent-context-engine.md)（上下文怎样组装）

## 目标

Actspace 需要分别回答三类问题：

1. **模型实际消耗了多少**：来自 provider / adapter 返回的 usage；
2. **某次模型请求实际组装了什么**：对话来自 Journal 的对话事件，系统提示词与工具来自当时生效的 `request/system-prompt` / `request/tools`，其余配置来自 `request/context`；
3. **用户当前在 UI 中看到什么**：来自 Journal 折叠出的 Runtime Projection（上下文估算是 `contextEstimate`）。

这三类数据有关联，但不能合并为一个可覆盖文件。

## 唯一持久事实

持久会话的请求与用量事实写在以下 Journal 中。投影缓存和查询库可以重建。

```text
sessions/<sessionId>/journal.jsonl
```

## Request Snapshot

主请求通过请求头、可复用的提示词和工具记录、`request/context` 小快照关联到当次模型输入。记录的写入条件、读取规则、结构和估算算法统一见[请求记录](../agent-plugin-runtime/agent-spec-request-record.md)。快照可以证明准备时使用的 Surface、模型和策略，不能单独证明请求已到达供应商。任何记录都不得包含密钥、认证头、Cookie 或代理凭据。

## Request Model Facts

按当次请求记录的路由、模型、重试策略和上下文容量解释历史。后续目录刷新、设置修改和模型删除不改写过去的请求。缺失或无效的窗口按未知处理，保留 Token 统计，不用固定容量代替。

主请求按请求身份关联 `assistant/message` 与 `llm/retry`。`step/end` 只有 Step 身份，归到该 Step 最后一个请求。已有 `assistant/message` 用量时优先采用它。读取辅助请求时关联 `llm/auxiliary-start` 与 `llm/auxiliary-end`，缺失终态时保留未知。所有权和跨版本语义见[事件模型](../agent-plugin-runtime/agent-spec-dsh-event-model.md)。

## Usage 与成本

usage 以一次 provider request 为粒度，而不是一次 Agent Run 或 Session 的粗粒度计数。默认 Loop 将 usage 写在 `assistant/message`、`step/end` 和失败尝试的 `llm/retry` 中，聚合器按请求身份去重。当前字段包括：

```text
inputTokens
outputTokens
cacheReadTokens
cacheWriteTokens
reasoningTokens
cost
costCurrency
source
costProvenance?
```

规则：

- provider 有精确值时保存精确值；
- `source` 表示 Token 来源，`costProvenance.basis` 独立表示费用来源，不把 SDK 估算误标成真实扣款；
- provider 未返回某字段时允许为 unknown / null，Projection 不应凭空补出精确数字；
- 费用保留当次可用的价格快照与倍率。`source: "configured"` 可能来自已合并的目录或服务商价，不能单凭此项推断手填或原始目录来源。历史无依据的零值按未知展示，不用新价重算。
- 缓存读写独立计费。清空手填单价后，新请求可回到参考价与倍率规则。缺少可用价格和实付依据时仍保留 Token。见[价格规则](agent-model-catalog-and-usage-cost.md)。
- retry 的每次真实 request 都有独立 request ID、snapshot 和 usage，不能把多次尝试覆盖为一条。

辅助请求按 `attemptId` 独立计量，归属真实发生的工作：图像识别和自动审核保留 Session、Run、Turn、Step 与父工具身份；标题仅归属 Session，压缩归属 Session 并可关联实际 Turn。后台请求计入会话及全局请求数、Token 和费用，但不生成或增加 Run。回复轮尾仅累加所属真实 Run 中已终结辅助尝试的已知 Token，包括失败或取消前已报告的消耗。显式零值保留，全未知或尚未终结的辅助尝试不伪造零值，Activity 与轨迹仍保留其未知状态。辅助用量不得重复加入主请求的 `step/end`，也不得生成额外助手气泡或 Context 内容。费用是否已知由独立的成本来源决定，业务解析失败不能抹去已经发生的模型用量。

Durable Session projection 聚合：

- input；
- output；
- cache read；
- cache write；
- total；
- 可确认的 USD cost。

### 请求活动与页面偏好

[请求投影](../../../packages/stats/stats-read-model/src/usage-activities.ts)为主请求生成 `<sessionId>:request:<requestId>`，为辅助尝试生成 `<sessionId>:auxiliary:<attemptId>`。每次重试都有独立身份。`usage_activity` 只存请求行，工具、命令、Skill 与子智能体统计另取 Harness 投影，不能把一次工具调用当作一次模型请求。

桌面主进程把 `usage.getActivity` 转发给服务。服务管理查询、同步和有界回退，见[存储设计](../core-data-storage-design.md)第 15、16 节。查询不会修改原始用量。

`client-settings.json` 的 `activity.usage` 持久化以下六个字段。其他筛选条件只影响查询，不能改变历史聚合口径。

| 范围 | 字段 |
| --- | --- |
| 时间范围与页签 | `range`、`activeTab` |
| Token 与时间视图 | `tokenView`、`timeView` |
| 趋势与热图 | `trendMetric`、`heatMetric` |

- 清理或重建 Usage 派生数据不得删除 Session Journal、会话历史、设置或凭据。
- 页面筛选状态可以改变查询参数，但不能回写 Journal 中的 usage，也不能用 Context estimate 修正 provider usage。

## Context Projection

`contextEstimate` 从 Journal 折叠出当前有效上下文的估算。它用于面板和历史展示，不能改写历史请求的实际消耗。新旧估算可能因算法版本不同产生偏差。系统提示词、规则、技能、工具、对话和摘要各项的定义见[请求记录](../agent-plugin-runtime/agent-spec-request-record.md)第 6 节。

面板展示、全文读取、历史统计和未知值格式见[Context 面板](../frontend/front-Context面板规范.md)。逐条会话明细按需分页。界面要能处理未知分类。

## Context assembly 所有权

[上下文引擎](../上下文管理引擎设计/agent-context-engine.md)维护来源排序、补充内容、冻结时机和转换边界。主循环派发前的容量检查使用当次准备的消息、工具、选项和模型限制，不能只查最近一轮的用量。

## Compaction

每个 Step 的回复、工具批次和检查点完成后都可以判断自动压缩，即使当前回合还未结束。手动 `/compact` 作为队列任务执行。具体触发条件、提交和失败处理见[压缩规范](../上下文管理引擎设计/agent-context-compaction.md)。

压缩改变之后请求可见的上下文，旧 Journal 行和已经发生的用量仍保留。

## 当前不提供的能力

以下仍是未来产品方向，不得写成当前事实：

- 用户直接增删改某个 Context entry；
- 把 entry 编辑结果保存到独立可覆盖文件；
- 跨 Session 的长期记忆自动注入；
- 可持久化的 Context pin / exclude 控制面；
- 独立于 Journal 的 Cache Audit sidecar。

如果未来实现这些能力，必须先定义新的 Journal event 或明确的派生存储失效规则，不能恢复 v1 的“双真相”结构。

## 代码事实入口

- `packages/session/session-projection/src/facts.ts` 聚合 `providerUsage`。
- `packages/core/runtime/src/projection/durable-session.ts` 注册 `contextEstimate`。
- `packages/stats/stats-read-model/src/usage-activities.ts` 和 `usage-activity-query.ts` 负责请求活动的投影和查询。

## 验收

- 请求和用量在 `sessions/<id>/journal.jsonl` 中可追溯。
- 每次主请求 dispatch 前存在关联同一 requestId 的 `request/header` 与 `request/context`；提示词或工具变化时，两者之间有同一 requestId 的 `request/system-prompt` / `request/tools`；
- 每次真实 provider request 的 usage 不被其他 request 覆盖；
- 单靠 Journal 可重建持久事实支持的估算与历史，非会话条目预览和全文另验在线实例。
- 删除派生 UI 状态不会影响 Session 恢复；
- secret-like 字段无法进入 request snapshot；
- Compaction 后旧 Journal 行仍保留，后续请求只消费新的有效 Surface。

### 小于 1% 的显示边界

已知容量时保留浮点占用率。内容非空且比例大于 0、小于 1% 时显示 `<1%`，例如 0.42%。不能先向下取整。容量未知时按[Context 面板](../frontend/front-Context面板规范.md)的空值规则显示。
