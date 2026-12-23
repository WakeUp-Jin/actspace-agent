# SessionEvent 多 producer 共用 schema 的设计

关联 history：`docs/histories/2026-05/20260527-2105-kairos-project-summary.md`

## 背景

这篇复盘来自已退役的 Kairos。它和主 Agent 曾共用消息、工具及用量事件，单独记录定时唤醒和休眠。下文的下划线事件名只用于解释当时的取舍。

现在 [Journal](../../../packages/session/session-journal/src/journal.ts) 写入时校验事件来源，[Codec 注册表](../../../packages/session/session-journal/src/codec-registry.ts) 比对 `source.ownerPluginId` 和关键性。插件事件类型遵循 `plugin/<ownerPluginId>/…`，只有前缀或目录匹配不足以证明归属。当前约定见[Session 事件协议](../../design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md)。

## 为什么需要

直觉做法是给 Kairos 单独建一份 `KairosEvent` schema：

```ts
// ❌ 直觉错位
type KairosEvent =
  | { type: "tick_injected"; ... }
  | { type: "sleep_start"; ... }
  // ...
  | { type: "kairos_tool_call"; ... }   // 又得复刻一遍 tool_call
  | { type: "kairos_assistant_text"; ... };
```

这样会带来 5 个具体问题，我们正是因为想避开它们才选择共用 schema：

1. **聚合代码翻倍**：主 Agent 已经有 `createMessageBlocks(events)`、`getLatestContextSnapshot(events)` 这些聚合函数，新 schema 全部都要再写一遍 `createKairosMessageBlocks(events)`。每次新增 block 类型，两边都得改，必然漂移。
2. **持久化代码翻倍**：`session.jsonl` 的 `parseJsonl + writeAtomic + recovery` 这套基建已经为主 Agent 写过，独立 schema 等于再写一遍。
3. **工具调用结果归属混乱**：Kairos 用的 `read_file / bash / edit_file` 都是主 Agent 同款工具，工具自己 emit 的是 `ToolCallContent` / `ToolResultContent`。如果 Kairos 流是另一种 schema，工具就必须知道当前 caller 是谁、emit 哪种 event——工具不该有这种知识。
4. **前端表格组件不可复用**：MessageBlock 渲染流（thinking / assistant_text / tool_call / tool_result）是已经打磨好的；Kairos UI 想沿用就必须把 KairosEvent 转换回 MessageBlock，做无意义的两次映射。
5. **统计/计量层逻辑分叉**：`llm_usage` 是按 provider 计 token 用量的事实，Kairos 的 LLM 调用也产生这种事实。两种 schema 就要写两套 usage 聚合。

共用 schema 的代价只有一个：`SessionEventType` 的 union 长度会增加。这是个 cheap concern——TypeScript discriminated union 对几十个 case 都跑得很轻松，新增一个 case 时 exhaustive switch 会把所有消费点暴露出来，反而是好事。

## 旧案例中可复用的做法

### 1. 用事件类型区分语义

`type` 方便读者识别事件，也允许 TypeScript 按判别字段收窄载荷。把“发生了什么”和“谁有权写”分开验证。多个来源共享一套事实格式，不表示任意插件都能写核心事件。

### 2. 共用事件 + 专属事件的分工

```
共用事件（producer 都写）：
  user_message / assistant_message / thinking / tool_call / tool_result
  llm_usage / context_snapshot

Kairos 专属事件（只有 Kairos producer 写）：
  kairos_tick_injected
  kairos_sleep_start / kairos_sleep_end / kairos_sleep_interrupted
```

规律：**只要语义在主 Agent 那边也成立，就复用；只有产生条件独属于某 producer，才新建 type**。

例如 Kairos 的"我决定睡 60s"是主 Agent 完全没有的语义，所以 `kairos_sleep_*` 是独立的；Kairos 的"我说了句话"和主 Agent 的"我说了句话"是同一件事，所以共用 `assistant_message`。

### 3. 聚合器纯函数 + 单文件

`packages/shared/src/kairos-aggregator.ts`（历史：已随 Kairos 移除）是个纯函数：

```ts
export function aggregateKairosEvents(events: SessionEvent[]): KairosEventRow[] {
  // 按 type switch，分支里复用主 Agent 的字段提取逻辑
}
```

主 Agent 那边 `createMessageBlocks` 也是纯函数。聚合器纯化的好处：

- 前端可以无视环境（Electron / 浏览器 mock / vitest 测试）直接调。
- 单元测试只测 fixtures → 期望输出，不需要 mock IPC。
- 不同视图（Kairos 表格、主聊天卡片）从同一份 events 派生不同 row 类型，事实只有一份。

### 4. 分开存储与共享格式

旧实现将日记和主会话分目录保存，仍能复用解码和统计。合并展示时要保留各自的顺序与关联键。按时间排序适合浏览，不足以恢复因果关系。

## 核心要点

1. **多 producer 共用 schema 的前提是 schema 本身 producer-agnostic**：用 `id / sessionId / turnId / timestamp / type / payload` 这种通用元数据，不要塞"主 Agent 专属"的字段。
2. 新增来源时，优先复用已有消息语义，单独登记专属事件及其 codec。逐一检查写入、重放、投影和统计。
3. **discriminated union 的 exhaustive switch 是免费的回归保险**：每次扩展 type 时，TypeScript 会把所有没处理新 case 的 switch 标红。这就是 schema 的"自带 lint"。
4. **共用 schema 不等于共用 producer 行为**：Kairos 和主 Agent 走的是独立的 controller、独立的事件 sink、独立的存储路径。共用的只是事件的"形状"。

## 常见陷阱

### 陷阱 1　由存储路径猜测来源

移动、导入或分叉都可能改变文件位置。应验证事件信封和登记的所有者，避免再往业务载荷里塞一份可能相互冲突的来源信息。

### 陷阱 2：聚合器塞进 controller / state hook 里

```ts
// ❌ 把派生塞到副作用层
useEffect(() => {
  bridge.onEvent((ev) => {
    setRows((rows) => deriveRowsImperatively(rows, ev));
  });
}, []);
```

为什么不好：派生逻辑被埋在副作用里，单测不容易、回放/重排序不容易、想加新视图就要再写一遍 imperative 派生。

正确做法：派生永远是 `events => rows` 的纯函数，存 `events`、用 `useMemo` 派生 `rows`。

### 陷阱 3：把 producer 专属逻辑塞进共用事件的 payload

```ts
// ❌ 共用事件里塞 Kairos 才用得到的字段
type AssistantMessagePayload = {
  content: string;
  // ...
  kairosTickId?: string;   // 主 Agent 永远不写
};
```

为什么不好：schema 变成"有时是这种形状、有时是另一种"，TypeScript 收窄能力骤降。

正确做法：如果 Kairos 真的需要"这次 assistant_message 是哪个 tick 产的"，那应该用 `turnId` 字段（共用语义：哪个 turn / tick）承载，而不是新加 `kairosTickId`。`turnId` 在主 Agent 那边是 turn-NNNN，在 Kairos 那边是 tick-NNNN——同一字段不同的取值空间，但语义一致。

## 自检问题

1. 为定时巡检新增事件时，哪些事实能复用？哪些必须由插件登记专用类型？要同时测试所有者不符、重复登记和恢复。
2. 如果共用事件突然出现一个 Kairos 真的需要、但主 Agent 不可能用到的字段，该怎么办？答：先怀疑这个字段是不是真的不可复用——往往主 Agent 后续也会需要。如果确认 producer 专属，要么扩展该字段在 payload 里的 union 形状（用 discriminator），要么新建一个 Kairos 专属事件 type。绝对不要给共用 payload 加"可选 Kairos 字段"。
3. 这种模式有什么不适合用的场景？答：当不同 producer 的事件**消费方完全不同**（不会有任何统一视图、统计、回放需求）时，强行共用 schema 反而是反模式，每个 producer 走自己的 schema 更清爽。共用 schema 的价值就在"消费侧需要看到统一事实"——比如 Kairos 的 KairosPage 想看 `assistant_message`、用户的 Workbench 也想看 `assistant_message`，那共用就值。
