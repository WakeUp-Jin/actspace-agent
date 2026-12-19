# web-tools

`@actspace/tool-web` 拥有 web、web_search、web_fetch 的工具定义、注册和 lifecycle。

公开入口：`.`、`./manifest`、`./plugin`。

Host port 为 `actspace.host.tools.web-tools`；factory 只创建本包资源。

对 Host 已提供处理函数的工具，插件在列出工具和执行前都会检查 `available`。启用搜索来源并允许联网搜索后，插件从下一步起向 Agent 和 Plan 展示 `web_search`。调用时读取最新凭据，缺少凭据时返回 `WEB_SEARCH_NOT_CONFIGURED`。Chat 的 `web` 同时提供搜索和打开网页，关闭搜索时仍可读取指定网址。

搜索或读页被主动取消后停止后续请求，不自动重试。读取中途断线可重试，响应超过 5 MiB 时立即停止读取。只有读取完成的页面才写入缓存。

`web` 的供应商输入 schema 使用普通 object，不在顶层使用 `oneOf` / `allOf` / `anyOf`，以兼容 Anthropic（包括经 OpenRouter 转发的请求）。`action=search` 必须提供非空 `query`，`action=open` 必须提供 `url`；这些条件由参数描述告知模型，并由 Node Host handler 在网络调用前校验。

详细契约见 [Tool 插件边界](../../../docs/design-docs/agent-plugin-runtime/agent-tool-plugin-boundaries.md)。
