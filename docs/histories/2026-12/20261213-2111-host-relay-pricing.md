## 2026-12-13 21:11 | 中转模型费用与 Host 进程测试

### 执行环境

Codex（GPT-6），本地工作区。

### 用户诉求

让中转连接的倍率和手填价格用于费用估算，修复本分支的进程测试失败。

### 改动和原因

- Host 此前只按端点和 API 模型查价，漏掉了设置页已经算好的有效单价。现在默认模型、轻量任务和自动审批都使用选中模型的价格、来源与倍率。参考价只乘一次，手填价保持原值，未知缓存价与零价分开处理。
- 准备请求时生成价格快照，重试沿用原快照。后续模型设置变化只影响新请求。不重算历史费用，不调整外部引擎计费。
- 恢复自动起名后，标题请求会抢先消耗进程测试里为主任务准备的模拟响应。给按请求顺序判断进度的停机、子任务、工具审批和回执恢复测试指定会话名。保留原有超时和业务断言，自动标题仍有独立生命周期测试。

### 验证和边界

修复前复现了模型费用缺失、子任务数量异常和等待审批超时。用模拟流式回复验证了输入、输出、缓存读写、手填价、倍率、重试、目录别名、未知与零价。运行了实际 Host 子进程和本地模拟模型测试。没有访问真实中转服务或核对供应商账单。

### 关键文件

- `packages/host/agent-host/src/node-ports/model-connection.ts`
- `packages/host/agent-host/src/node-ports/model-router.ts`
- `packages/host/agent-host/src/node-ports/llm-adapter.ts`
- `packages/util/shared/src/model-pricing.ts`
- `packages/host/agent-host/src/test/model-pricing.test.ts`
- `scripts/test/host-{lifecycle,subagent-drain,tools,receipt}-process.test.mjs`
