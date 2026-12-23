# 工具卡片怎样区分执行结果、模型输出和展示目标

合并自六篇，涵盖工具预览类型、高风险工具审批、来源与展示目标、完成态、模型回填及临时状态。早期使用 `previewKind`、`ToolResult.structured`、`createToolUiPreview` 和 `attachmentAnalyses`。下面保留事故经过，现行入口见第 1 节。

## 1. 谁决定工具卡片的种类

- 当前 [ToolDefinition](../../../packages/core/tool-runtime/src/definition.ts) 规定工具名、参数、效果、模式及结果版本。预览类型见 [ToolUiPreview](../../../packages/util/shared/src/session/tool-preview.ts)。
- [客户端投影](../../../packages/client/client/src/sessions/tool-card.ts)根据工具名、远端来源、阶段、参数和结果选择展示。远端工具按原工具名映射，路径不自动作为本地工作区链接。电脑操控还要核对 renderer 标识、版本和属性。
- 旧版尝试把 `previewKind` 放到工具定义里，防止能执行却只有通用文本的工具漏掉展示适配。无论映射放在哪一层，注册新工具时都要核对流式、运行、完成和历史四种状态。

## 2. 模型回填与 UI 事实

工具一次执行产出两类消费者不同的数据：`modelOutput` 塞进 LLM 上下文，允许摘要/截断/压缩；UI 事实（diff 全文、additions/deletions、后台 taskId）必须精确完整。事故：edit 工具 diff 超过截断阈值，`modelOutput` 被压缩成摘要，前端此前从回填文本里数 `+`/`-` 行算统计，压缩后统计归零、展开看到摘要而不是 diff。根因不是压缩策略错，而是 **UI 把“允许失真”的字段当事实来源**；且只在“恰好超过阈值”时出现，小用例很难复现。

- 旧版让调度器在成功、失败、无输出和压缩后都保留结构化结果。测试要让输出超过截断阈值，这样才看得出中间层有没有丢掉 UI 需要的数据。
- 当前 `write_file` 和 `edit_file` 完成时从结果详情读取增删行数，成功后的 diff 仍取自模型输出文本。验证时分别核对数字和预览内容，不能凭行数正确就断言 diff 完整。

## 3. 运行态预览必须补齐完成态

旧版事故。`tool_started.preview` 表达“正在做什么”，`tool_finished.preview` 表达“做完后发生了什么”（diff、数量、状态这类只能执行后确认的字段）；两者来自同一套 typed preview 契约。事故：`write_file` 的 running preview 正确（`tool_call_streaming` 从 partial args 提取 `path/content`，`tool_started` 用完整 args 补 `streamingContent`），但普通工具的 `tool_finished` 没带最终 preview（只有 SubAgent 带 `uiPreview`），前端只能把 running preview 标完成，`diff=""`、`additions=0` 的半成品被当最终态，出现空白 diff 框。

当时的修复是让事件桥接层在 `tool_end` 用工具执行记录里的原始 args 与结果文本重新生成 preview：`event.result.subagent?.uiPreview ?? createToolUiPreview(previewKind, args, output, summary, ok)`，实时事件与最终持久化事件共用同一规则。前端组件不应从 raw args/toolName 反推结果——缺 final preview 时修 bridge 契约，不在 renderer 临时补；session 恢复 selector 也要保留同样字段，否则实时与恢复展示不一致。陷阱：只测 running 不测 finished；只修持久化不修实时（刷新后正常、运行中闪烁/空白）；只在前端兜底（每个工具长出自己的猜测逻辑）。

## 4. 来源（provenance）与目标（target）

每条跨层事实携带两个明确维度：
1. **来源**。普通用户输入、后台通知与工具结果应保留各自的事件来源。不要根据 XML 或界面上的文字反推，详见[Inbox 消息展示](inbox-claim-surface-projection.md)。
2. **Target**：结果是内联摘要、bounded disclosure、工作区文件 Tab、图片 artifact Tab，还是子 Agent 面板——由 typed preview 决定，不由组件名或字符串格式隐式决定。

实时和历史都要验证展开入口与结果摘要。工作区文件走[桌面契约](../../../packages/util/shared/src/desktop-bridge/contract.ts)的 `workspaces.readFile`，按授权路径读取，避免用 `window.open` 直接打开本地绝对路径。详情应能点开，不能只靠悬停。

## 5. 高风险工具：审批状态进入展示契约（`delete_file`）

旧版用单独的确认块承载审批，工具行负责显示进度和结果。当前由客户端生成 `kind: "delete"` 的预览。测试时要区分“准备删除”“等待确认”“已拒绝”“执行失败”和“已删除”。审批通过只能说明允许继续，恢复时要用实际请求状态和工具结果确认结局。

## 6. Runtime-only 状态 vs persisted payload

旧版图片预分析曾把“正在分析”的提示做成临时工具行，只持久化分析结果。今天仍可用这个例子检查设计。先明确哪些数据只服务当前交互，哪些参与恢复，再分别验证断线、重连和历史回放。图片工具的现行调用见[图片检查](../../design-docs/tool-system/agent-image-inspection-tool.md)。

## 自检

1. 给一个工具加专用卡片时，怎样核对工具定义、客户端映射和展示类型？
2. 哪些结果只有执行结束后才知道？同一次工具调用的实时预览与历史预览是否一致？
3. 用户点审批后 IPC 失败或请求已过期，UI 会误报成功吗？
4. 你的前端展示字段中间经过几层可能改写它的处理？

来源：`docs/histories/2026-05/20260525-1240-tool-preview-kind-contract.md`、`.../2026-06/20260602-1412-delete-file-tool.md`、`.../2026-06/20260602-0132-attachments-turn-contract-tests.md`、`.../2026-07/20260703-0937-write-tool-finished-preview.md`、`.../2026-07/20260705-1522-user-message-clamp-diff-preview-write-approval.md`、[20260913 工具结果交互与后台通知修复](../../histories/2026-09/20260913-1540-tool-result-interaction-fixes.md)。
