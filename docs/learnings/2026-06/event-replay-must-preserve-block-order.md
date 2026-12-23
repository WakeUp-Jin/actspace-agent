# 事件回放要保留消息块顺序和工具配对

> 提炼自 `docs/histories/2026-06/20260610-0820-fix-history-replay-order-and-review-image-preview.md`

## 是什么

把消息拆成事件流（thinking / tool_call / assistant_message / tool_result）落盘，再从事件流重建 LLM 消息时，**重建结果必须和原始消息的内容块顺序一字不差**。否则上下文在"内存直连"和"落盘重建"两条路径下行为不一致——这类 bug 只在第二轮对话才爆发，第一轮永远正常。

## 为什么需要

早期实现的落盘顺序是 `thinking → tool_call → assistant_message(text)`，重建代码顺着事件流拼出了 `[thinking, toolCall, text]`；而流式组装的原始消息是 `[thinking, text, toolCall]`。

这个失真碰上了 provider 的硬约束：当时使用的 DeepSeek 兼容端要求 **`tool_use` 必须是 assistant 消息的末尾块**，下一条消息紧跟 `tool_result`。text 排在 `tool_use` 后面直接 400：

```text
messages.1.1: `tool_use` ids were found without `tool_result` blocks immediately after
```

当时每轮都从旧会话文件重建上下文。上一轮用过工具，第二轮就失败，用户只看到第一条消息有响应。当前应对照 `assistant/message` 的内容块、工具调用与结果，以及[上下文引擎](../../design-docs/上下文管理引擎设计/agent-context-engine.md)转换后的实际模型输入。不能把旧的落盘顺序当成现行协议。

## 怎么想

- 展示顺序、落盘顺序和模型的块顺序可以不同。重放必须保留原始消息结构、调用 ID 和结果的配对关系。
- **修在数据保真层，不修在协议适配层**。也可以在 Anthropic converter 里强行把 tool_use 挪到末尾兜底，但那样掩盖了"重建失真"这个真问题；恢复原始顺序后所有 provider 路径天然正确。
- **双路径一致性测试**：凡是"内存直连 + 落盘重建"双路径的数据，回归测试应断言 round-trip 后的块顺序逐项相等，而不只是"角色对、条数对"。

## 常见陷阱

- 第一轮对话永远测不出这类 bug——必须带着"上一轮用过工具的历史"测第二轮。
- 错误信息指向 provider（"少了 tool_result"），但 tool_result 其实在场，只是同一条 assistant 消息里 tool_use 后面多了 text 块。排查时对比 cache-audit / 请求快照里的实际块序比读报错文案有效得多。
- 同一输入通过一个适配器，不代表换一个协议或兼容端仍会通过。把复现用的块序列留作回归样本。

## 自检问题

1. 你的事件 → 消息重建函数，输出顺序是跟着事件流走，还是跟着原始消息结构走？
2. 如果第二轮对话才出错、第一轮永远正常，你会先查哪一层？
