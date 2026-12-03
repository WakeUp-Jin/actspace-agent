# Space 会话工具

Harness 插件 `tools.space` 提供 `message_agents`、`add_member` 和 `suggest_keep`。工具调用同时检查会话文件头和 Space 当前成员关系；Worker 直接调用协调工具也会收到明确的权限错误。

工具注册表由整套 Harness 共享。`context.source.space` 按每个请求过滤工具：普通会话没有 Space 工具、提示和补充信息；Worker 只看到消息工具；协调 Agent 看到全部三种工具。源由 context.assembly 按 Agent scope 创建，系统段按角色输出，Space 名字/说明/成员列表用 version 缓存，补充上下文去重和压缩后重挂复用 context engine。

`texts.ts` 是交给批 I 统一编辑的文字草稿。看板、派活、订阅工具由批 F 扩充本包。
