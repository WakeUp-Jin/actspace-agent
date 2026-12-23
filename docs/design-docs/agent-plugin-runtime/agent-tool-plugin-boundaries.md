# Tool 插件边界与 Todo 领域事件

已实现。

## 领域包

Tool Runtime 只拥有注册、参数验证、权限准入、prepared execution、调度、checkpoint 和有序结果提交，另外定义两份能力授予的形状（`src/host-ports.ts`）：`actspace.host.filesystem`（`FilesystemHostGrant`：工作区根、artifact 解析、ripgrep 路径）和 `actspace.host.process`（`ProcessHostGrant`：工作区根、临时目录、强制结束钩子）。具体工具定义、permission contract、Node 实现与清理逻辑由各工具包拥有。Runtime 的 Profile composition 依赖各包的 Static Manifest，公开 Runtime API 不再转导出具体 executor。

文件和 Shell 工具的实现随 Harness 产物打包（插件 `apply` 用授予里的根目录创建自己的 `node-ports`），Host 只保留能力门禁、审批和授予；授予是可选注入，没有时工具注册但返回 `CAPABILITY_UNAVAILABLE`。网页和图片工具仍由 Host 端口构造实现（凭据和模型绑定在 Host）。

主 Agent 按 `listRegisteredDefinitions()` 绑定插件归属并校验完整性。每一步由 `ToolRegistry.listDefinitions()` 过滤工具。Host 通过可选端口 `actspace.host.tool-policy` 查询内存中的 `tools.disabledTools`，禁用项从下一步起隐藏，按名调用也由 `capture()` 返回 `TOOL_NOT_FOUND`。重新开启无需重建 Run。旧设置名 `edit_file_diff` 同时禁用 `edit_file`。

`browser` 禁用所有 `browser_*` 工具。浏览器权限检查逐项检查单条和 `browser_run` 批量命令，拒绝已禁用的工具类别及 `browser_capability_download`、`browser_capability_file_upload`、`browser_capability_clipboard_write` 对应的动作，完全访问模式也遵守这些开关。

`deep_search`、`read_document` 在没有对应 Host 端口时不注册。它们和 `web_search`、`generate_image` 通过端口的 `available()` 提供额外的可见性判断（`ToolExecutorRegistration.visible`），返回假或抛错时从模型列表隐藏。列清单时不检查凭据，执行时读取最新连接。详见 [DeepSeek 深度搜索与文档解析工具](../tool-system/agent-deep-search-and-document-parsing.md)第 5 节。

| 包 | 工具 | Host 侧 |
|---|---|---|
| `@actspace/tool-fs-read` | read_file、list_directory、present | 授予 `actspace.host.filesystem`（可选） |
| `@actspace/tool-fs-search` | grep、glob | 授予 `actspace.host.filesystem`（可选） |
| `@actspace/tool-fs-write` | edit_file、write_file、delete_file | 授予 `actspace.host.filesystem`（可选） |
| `@actspace/tool-shell` | bash | 授予 `actspace.host.process`（可选）、`actspace.host.background-tasks`、`actspace.host.session` |
| `@actspace/tool-background-tasks` | task_list、task_output、task_stop | `actspace.host.background-tasks` |
| `@actspace/tool-web` | web、web_search、web_fetch | `actspace.host.tools.web-tools` |
| `@actspace/tool-image-generation` | generate_image | `actspace.host.tools.image-generation` |
| `@actspace/tool-image-inspection` | inspect_image | `actspace.host.tools.image-inspection` |
| `@actspace/tool-deep-search` | deep_search | `actspace.host.tools.deep-search`（可选） |
| `@actspace/tool-document` | read_document | `actspace.host.tools.document`（可选） |
| `@actspace/tool-computer-use` | computer_use | `actspace.host.tools.computer-use`（仅本机 Desktop 明确开启的主 Agent，见[操控电脑](../tool-system/agent-computer-use.md)） |
| `@actspace/tool-todo` | todo_read、todo_write | Session / Projection 服务 |

`browser-tools` 保留原有 Browser Bridge Host 边界。文件工具之间不复用注册、permission audience 或 Host factory；小型路径校验 helper 保存在各自包内，均复用 Tool Runtime 的 canonical resource 契约。

文件工具呈现工作区内文件时使用以 `/` 分隔的相对路径，保留获准的工作区外绝对路径。grep 用 ripgrep 的空字符分隔文件名和行号，只格式化文件名，不改命中正文。grep 和 glob 区分无匹配和搜索失败。展示格式不参与权限判断。

## 启动与生命周期

1. Profile / Bundle 组合各插件 manifest，Patch 可以禁用或移除一个工具 entry。
2. Boot 根据组合准入发现 codec，包含启用且未跳过的条目和内置 `actspace.context`。此后还会合并实际禁用列表。禁用工具行为时，其 codec 仍可能参与旧日志解码。
3. checked-in `cordis.yml`（由插件清单 `PLUGIN_CATALOG` 生成）与可信 transport inventory 校验一致，再由 Include 的启动 patches 将禁用结果应用到真实插件树。
4. `todo-projection` 在共享投影服务登记贡献。创建读取用的 registry 时应用这些贡献。注册与释放规则见下文。
5. 工具 Behavior 创建资源（文件 / Shell 用能力授予自己建 Node 实现，网页 / 图片从专用 Host port 取），注册工具，并在 Context effect 清理时 drain/dispose registrations 和这些资源。注册失败回滚本次已注册项。

Host 和 codec 变更需受控重启。有租约的 Harness 不可卸载，符合条件的工具可在原地替换后于后续步骤生效，见[组合规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。

## 权限和 Scope

带审批代理的 Host 在 [Boot](../../../packages/core/runtime/src/startup/boot.ts) 设定可复用授权的受信任集合，显式传入的集合优先。默认匹配下列三元组，版本均为 1。

| 工具域 | audience | permissionDomain |
|---|---|---|
| 读文件 | `actspace.filesystem-read` | `filesystem-read` |
| 搜索 | `actspace.filesystem-search` | `filesystem-search` |
| 写文件 | `actspace.filesystem-write` | `filesystem-write` |
| 读文档 | `actspace.document` | `document-read` |
| Bash | `actspace.shell-tools` | `bash` |

读文件与读文档的授权互不通用。旧聚合插件的授权不能匹配新插件。

首次检查 `ToolPreparedEnvironment.allowedToolNames` 越界返回 `TOOL_SCOPE_DENIED`，子委派策略单独拦截时返回 `SUBAGENT_TOOL_BLOCKED`。两条路径在日志端口可用时记录 `permission/scope-denied`。后续复查可见集合或当前模式失败时返回 `AGENT_MODE_DENIED`。这些拒绝都发生在工具体执行之前。找不到注册项时另报 `TOOL_NOT_FOUND`。顺序见[工具 ABI](agent-spec-tool-runtime-abi.md)和[准备执行流程](../../../packages/core/tool-runtime/src/prepared-execution.ts)。

## Todo 事件断点

- owner：`actspace.todo`。
- type：`plugin/actspace.todo/todo-write`。
- eventVersion：1；criticality：required。
- `@actspace/tool-todo` 的 `todo-tools` 提供 TodoService、工具 schema 和 codec，`todo-projection` 负责 `todos` 投影。
- Todo item 按 `todoId + revision` 合并；替换列表对遗漏项写 cancellation delta。
- Core Journal 只有 14 个核心 Codec。旧 `todo/write` 没有兼容 Codec，也不做转换或数据迁移。
- 旧 required Todo 事件产生 `UNKNOWN_REQUIRED_CODEC`，Session accessState 为 browse-only；新 Todo 插件不会解释旧事件。

[共享投影服务](../../../packages/session/session-projection/src/plugin.ts)按 Contributor ID 管理持有者。重复注册要求各方都带 `harnessId`。跨 Harness 共享一个 ID 时，投影键和 `stateVersion` 必须匹配。最早仍在持有的注册提供实现，释放后顺延。不同贡献不能在同一 registry 覆盖相同的投影键。

`applyContributors` 默认封存已有贡献，之后仍允许新 ID 注册。封存前登记的实现会在封存后保留供读取，晚注册的贡献随最后一个持有者释放而移除。Contributor 不另建快照服务或投影缓存。

## 后续边界

当前唯一主形态具有 Chat / Plan / Agent 三种模式；工具集合通过形态贡献、模式白名单和委派上限收窄，详见[形态与模式](../agent-runtime/agent-forms-and-modes.md)。真实 Provider、Chrome、Electron packaged lifecycle、签名和公证需要各自的外部验收，本轮自动化结果不代表这些门禁通过。
