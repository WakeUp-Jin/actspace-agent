# Agent 模式必须是能力边界，而不是 Prompt 标签

## 是什么

产品模式决定哪些上下文和工具可以进入模型请求。对照[形态与模式](../../design-docs/agent-runtime/agent-forms-and-modes.md)检查真实工具集合。Chat 可能有 Web 与生成图片等工具，Plan 也能维护 Todo 或协作。不能从标签推断“没有工具”或“所有操作只读”。

## 为什么需要

提示词解释目标和输出形式，运行时限制可见能力及执行权限。只有提示词要求先调查时，模型仍可能尝试调用已暴露的写工具。

## 怎么做

1. 从已加载的 Harness 读取工具定义，核对每项的 `modes`。缺少目标模式的定义不会自动加入该模式。
2. [模式策略](../../../packages/core/agent/src/agent-mode-policy.ts)还限制 `custom.*` 工具只能在 Agent 模式可见。
3. 结合会话身份、插件开关、工具开关和模式裁剪上下文。能看到的工具执行前仍受[权限策略](../../design-docs/execution-safety/agent-tool-permission-model.md)约束。
4. 在[默认装配测试](../../../packages/core/runtime/src/harness/default-harness.test.ts)里核对集合，再覆盖关闭可选插件、切换模式和拒绝执行。

## 核心要点

- UI 模式必须随 IPC 一起传到可信运行时，不能只保存在 renderer。
- 权限应在能力创建阶段裁剪，越靠近调用时才判断，越容易出现旁路。
- 只读委派与 Plan 分开测试。新增工具时明确声明允许的模式和副作用。
- 上下文注入也要跟随能力裁剪，例如无 Browser 工具时不能继续宣称 Browser 可用。
- 同时验证工具快照和实际调度结果。一次对话没有调用工具，不能证明该工具不可用。

## 常见陷阱

- 只改 placeholder 或 system prompt，实际仍注册全部工具。
- 依据工具的 `isReadOnly` 字段自动开放 Plan；新工具的元数据一旦标错就越权。
- 关闭工具后仍注入对应运行时说明，造成模型不断尝试不可用能力。
- renderer 传入完整 Skill 路径或权限信息，导致可信边界倒置。

## 自检问题

1. 如果新增一个默认 `isReadOnly: true` 的工具，Plan 是否会自动获得它？为什么？
2. Chat 模式除了工具 definitions，还需要清理哪些会误导模型的运行时上下文？
3. 为什么可以由界面提交 Skill 身份，却要由可信运行时重新查找和加载正文？
