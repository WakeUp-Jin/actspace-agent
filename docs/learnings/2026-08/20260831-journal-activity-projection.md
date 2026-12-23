# 从 Session Journal 重建事件级活动视图

## 这次学到的模式

用量页需要逐次解释模型调用。Journal 留下请求事实，统计服务从这些事实重建 `UsageActivitySnapshot`。同一批事实还能生成工具等其他统计，工具调用本身不占用模型请求的明细行。

## 为什么需要事件级投影

运行级聚合适合快速回答“这个 Agent Run 用了多少 token”，但无法准确回答：

- 一次重试链记录了几次请求尝试，哪些有返回用量的证据？
- 哪个请求拿到了 provider usage，哪个请求只能显示 unknown？
- 一次辅助请求属于哪个逻辑调用？
- 页面筛选或删除派生缓存后，能否回到同一个结果？

如果为 UI 另写一份可变 Usage 日志，就会产生第二个事实源，重启、崩溃和迁移时很容易分叉。事件级投影把“事实”和“查询形状”分开：Journal 负责恢复，projection 负责阅读体验。

## 核心实现

### 1. 主请求和辅助尝试各有稳定 ID

```text
${sessionId}:request:${requestId}
${sessionId}:auxiliary:${attemptId}
```

ID 不依赖数组下标、页面排序或生成时间，因此冷启动重放、分页和重渲染都能稳定关联行。

### 2. 终态选择要有优先级

[请求明细投影](../../../packages/stats/stats-read-model/src/usage-activities.ts)为主请求挑一个终态。`assistant/message` 有非空 usage 时优先，否则先找 `step/end`，再回退到助手消息。缺少用量时可取 `llm/retry` 上的记录。只有重试记录、没有终态的原请求记为失败。

辅助请求按 `attemptId` 关联开始和结束，取结束事件中的用量，尚未结束时显示运行中。

### 3. Retry 是多条请求，不是一次请求的覆盖更新

主链在同一 `stepId` 内寻找重试事件之后、尝试号吻合的下一次请求。辅助链按 `logicalRequestId` 关联。同链后继用 `retryOfRequestId` 指向前一次尝试。退避中取消可能根本没有后继，记录请求也不足以证明服务商收到了它。

### 4. 不完整数据必须显式表达

Token、成本和状态都可能缺失。投影使用 nullable 字段与 `costBasis`：

```text
costBasis = priced | estimated | unavailable
status    = running | success | error | aborted | unknown
```

请求可保留原币金额和定价依据，统计明细折成 USD。旧记录缺少依据时，零金额按未知处理，可用的正金额标为未经核实的估算。见[金额与依据](../../design-docs/model-context/agent-model-catalog-and-usage-cost.md)。

### 5. 水位让重建可验证

重建时核对每个会话的历史版本及 Journal 处理进度。缓存删掉后，同一批事实应得到相同的活动 ID。索引可能滞后，分页查询应核对其覆盖范围。

## 常见陷阱

1. **把 assistant 和 step/end 的 usage 相加**：这会把一次模型请求重复计数。必须先定义终态优先级。
2. **用 Agent Run ID 代替 request ID**：retry 和同一 Run 内的多次请求会被覆盖，调用次数失真。
3. **把未知成本当成 0**：`$0.00` 看起来很确定，会误导用户。缺失价格应显示 unavailable。
4. **用当前模型目录补写历史成本**：目录价格会变化，历史活动只能使用事件中携带的价格快照或明确标为 estimated。
5. **把筛选状态写入 Journal**。桌面只持久化部分统计偏好。模型、提供商和工作区筛选不持久化，详见[统计页规范](../../design-docs/frontend/front-统计页规范.md)。

## 自检问题

1. 如果同一 request 同时有 `assistant/message` 和 `step/end`，为什么只能选择一个作为 usage 来源？
2. 为什么 retry 的 successor 必须拥有新的 request ID，而不是修改原行的 attempt？
3. 删除 Usage 派生缓存后，哪些数据必须仍然存在，才能重建活动明细？

## 关联变更

- 设计与执行记录：`docs/histories/2026-08/20260830-1933-settings-center-redesign-spec.md`
- 当前规范见[用量统计](../../design-docs/model-context/agent-token-usage-and-context-state.md)和[统计页](../../design-docs/frontend/front-统计页规范.md)。
