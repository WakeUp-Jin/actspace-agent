# 子会话保留完整过程，父会话只接收交付结果

早期实现把子智能体过程写到单独的 sidecar 文件。现在完整记录在子会话内，现行协议见[子智能体运行时](../../design-docs/collaboration/agent-subagent-runtime.md)。这次改动保留了两个目标，既能回看过程，又能控制主上下文的成本。

关联 history：`docs/histories/2026-06/20260603-0804-agent-subagent-runtime-closeout.md`、`docs/histories/2026-06/20260604-0145-subagent-transcript-ui.md`

## 1. 拆分“主 Agent 需要知道什么”和“人类需要回看什么”

子智能体隔离探索时会产生整套事件：收到的 prompt、thinking、读文件、grep、最终报告、usage、错误。全部写进主 session 的问题：
- **上下文污染**：主 Agent 下一轮把子智能体的全部工具轨迹当成自己的历史，token 膨胀、推理焦点变散。
- **角色混淆**：历史恢复时主消息流混入子智能体内部 user/tool/assistant 事件。
- **恢复脆弱**：主 session selector 要同时理解两套事件语法，长期变成高耦合分支。

普通委派单独创建会话，头部 `lineage.origin` 为 `delegation`，记录父会话和调用。分叉委派还会继承父会话的一段历史。子智能体之后的新消息与工具记录留在自己的 Journal 中，父会话只接收完成任务需要的结果和关联信息。

- 同步等待期间，调用方取消会传给子智能体。转到后台后由[后台任务](../../design-docs/collaboration/agent-background-tasks.md)登记、通知和停止。复验时要在转交前后各取消一次，检查是否重复交付。
- 通过会话与调用标识定位详情，不能接受界面传入任意文件路径。也不能拿子会话当主会话恢复并续发用户任务。
- 需要人回看全过程时，按需读取详情。把过程塞进 `modelOutput` 会让主模型重复承担输入成本。

## 2. 详情页展示时加一层薄 UI adapter

raw event 对排障有价值，但不是用户界面语言。直接展示 JSON 参数、时间戳、边框卡片会造成：同一 Agent 行为在主消息区是 `Thinking / Read / Glob`、打开详情却变成调试面板（视觉分裂）；弹窗自己实现一套标题/状态/错误/工具摘要规则、长期与主区漂移；内部 prompt、raw tool name、完整参数成为噪音。

详情页把子会话的记录转换为主消息组件的输入。`tool/call`（参数）与 `tool/result`（输出）按 id 配对，展示成 `Read App.tsx` 这类主流工具行：

```ts
{ kind: "read", filePath: "App.tsx", displayText: "Read App.tsx", status: "completed" }
```

把推理、工具摘要和最终报告分别映射到已有组件。这个例子描述展示语义，实际字段见[工具预览规范](../../design-docs/tool-system/agent-tool-preview-design-guidelines.md)。

陷阱：
- 详情加载失败时保留主会话已收到的结果，单独提示详情不可用。
- 工具行只需短摘要，长输出留给明确的展开路径；
- 内部 prompt 不混进过程日志，需要确认任务时放顶部独立区；
- 最终 assistant report 单独收在底部，避免“日志中途突然插入结论”；
- 优先消费已有投影，避免直接显示工具参数、私有输入或原始错误。

核心判断：主界面已有成熟组件语法时，详情页适配回那套语法，而不是再做一套 raw event UI。

## 自检

1. 这份数据刷新后还要恢复到主消息流吗？不要就可能不属于主 session。
2. 主 Agent 下一轮需要完整过程，还是只要摘要和引用？
3. 详情能否仅凭经过校验的身份和关联键读取？
4. 详情页是否在复用主消息区的组件语言？
