## [2027-01-02 16:20] | Task: 修复摘要输入超限与主请求恢复

### 🤖 Execution Context

- **Agent ID** `actspace.main`（上下文与压缩）
- **Base Model** GPT-6.3 Astra
- **Runtime** ActSpace，Node.js 24

### 📥 User Query

> 修复长会话手动和自动压缩超限，以及压缩失败后主会话难以继续的问题。保留原对话，避免重复执行工具。

### 🛠 Changes Overview

- 压缩器从对话生成专用文本，排除推理块及其中重复的签名、回放数据，旧摘要只取正文。保留工具结果、用户文字和普通附件引用。
- Host 将目标模型输出上限提供给准备好的请求。压缩器扣除提示、输出和安全余量，按工具批次分组，对超长条目按 Unicode 码点切分，滚动继承前段摘要。服务商拒绝时有界缩小未完成的片段。
- 协调器按 Surface 现有索引识别旧摘要，用替换代数和条目数检查并发变化。所有片段完成后只提交一次。自动压缩失败时按会话退避，手动压缩仍可立即执行。
- 主请求在本地超限或服务商明确拒绝且没有可观察输出时，每步最多恢复一次。保留最新输入或尾部工具批次，在原 Step 重组请求。
- 补修超限恢复中途取消时主请求用量丢失。主循环使用已有的中止结算路径，一次记录服务商返回的用量，保留零值，不给未知用量补零。新增 6 项用例，补修前 4 项取消场景失败，补修后主循环 125 项全部通过。

### 🧠 Design Intent (Why)

主模型按协议回放的数据在摘要模型中会变成普通文本。主模型输入实耗、本地估算和摘要模型预算不能互换。每次请求的额外恢复判断是常数工作量，只有实际压缩才遍历选区，避免逐条读取归档或为比对重复序列化整段对话。

### Unverified & Leftovers（未验证与遗留）

- 本地模拟与回归覆盖 88 组重复回放、数百万字符、低输出上限、截断、取消、失败后重试、避免重复工具调用。四个相关包 290 项及 Host 路由、目录、计价 16 项通过。性能守卫和 lint 通过。
- 未调用真实模型、未操作现有会话、未做 Electron 实机验收。可在隔离环境用合成长对话补验供应商实际分词、长摘要质量和 UI 提示。未知窗口采用临时分段预算，无法保证任意输入都能压完。达到分段或缩减上限会保留原对话并停止。

### 📁 Files Modified

- `packages/context/context-compaction/src/` 的输入投影、摘要器、选区与回归测试
- `packages/context/context-engine/src/compaction.ts`
- `packages/core/agent-loop/src/loop.ts` 及内存测试
- `packages/llm/llm-service/src/adapter.ts`、`packages/llm/llm-service/src/auxiliary-text.ts`
- `packages/host/agent-host/src/node-ports/model-router.ts` 及测试
- 上下文压缩、上下文引擎、LLM 重试规范和压缩包说明
