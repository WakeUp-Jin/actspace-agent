# 计量按最细粒度的模型调用记录：不按渲染消息，也不依赖业务解析成功

合并自：渲染出来的一条消息不一定是计费边界、请求计量为什么要先于业务解析落盘。

关联：[`20260725-2106-turn-usage-cost-visibility.md`](../../histories/2026-07/20260725-2106-turn-usage-cost-visibility.md)、[BUG-045 工程修复](../../histories/2026-10/20261022-0746-acceptance-small-fixes.md)

## 1. 事实按 LLM call 细分，视图后聚合

用户看到的一条最终回复，不对应供应商的一次模型调用：

```text
LLM call 1 -> thinking + tool call ; tool result
LLM call 2 -> tool call           ; tool result
LLM call 3 -> final reply
```

只取最后一条回复上的用量会丢掉前两次调用。主请求按 `requestId` 区分，辅助调用按 `attemptId` 区分。有重试时，旧请求在 `llm/retry` 上结算，等待后写 `llm/retry-started`，接着才会有新请求。

- [聊天投影](../../../packages/client/client/src/sessions/chat.ts)从 `step/end`、`llm/retry` 和辅助终态生成 `llm_usage`。这个名称属于展示层，不能直接拿它检索原始 Journal。
- [统计投影](../../../packages/stats/stats-read-model/src/usage-activities.ts)另读 `assistant/message` 等事件。同一份用量可存在多处，按请求归并，不能把消息和 Step 各计一次。失败、取消或缺失用量时，分别看供应商实际返回的值。折算和历史记录见[用量与上下文状态](../../design-docs/model-context/agent-token-usage-and-context-state.md)。

陷阱：把 Assistant message 数量当 LLM call 数量；失败重试没正文就丢 usage；各页面各写一遍汇率换算导致口径漂移；为方便 UI 把完整价格快照复制进每条消息。

## 2. 计量先于业务解析落盘

一次请求有两个结果：供应商是否执行并产生用量；应用是否理解并接受回答。审核模型已返回 30 Token 但 JSON 格式错误，不代表这次请求免费。计量若放在 `parseReview(await complete())` 成功之后，解析异常会跳过计量；把未知 usage 补成 0 也错——0 是明确无消耗，未知是没取得供应商数据。

顺序：持久化请求开始事实 → 派发请求 → 消费流时累计供应商实际返回的 usage → 流结束/失败/取消后持久化结束事实 → 才解析业务结果。持久化异常必须可见，不能把没记下来的请求当正常成功；取消也可能已有部分计费。

标题等辅助用途可以归属会话，有关联运行时才使用真实运行身份。按请求汇总 Token 和费用，按 Run 汇总运行次数，两者分别核对。

## 3. 统计规则变化时重建旧数据

游标只说明读到了哪里。解码或折算规则变了，从旧游标继续读会让同一份报表混入两种口径。规则变更时要让旧投影失效，并保留重建所需的请求事实。[统计读模型](../../../packages/stats/stats-read-model/src/usage-read-model.ts)检查编解码摘要、日志位置和来源标记。需要重建时按会话分批重读，完成后才发布结果。

## 自检

1. 工具循环中间的模型调用、没有可见正文的失败调用是否进入统计？
2. 解析失败后还能查到真实 usage 吗？未知与明确 0 能区分吗？
3. 后台请求（标题、审核）会凭空增加 Run 数吗？
4. 消息尾栏、每日统计和会话统计用的是同一折算规则吗？带着旧游标升级时能自动重建并核对历史合计吗？
