# 工具预览设计规范

这份文档约束工具事实到客户端预览的映射。持久字段以 Journal 契约为准，UI 字段不反向进入领域 ABI。

## 目标

工具执行事实和用户可见展示必须分层：

- `tool/call.data.args` 用于恢复和排查。写入时会遮盖 `computer_use.text` 和 `remote_hand.args`，不可假定这些字段可回放。
- `ToolUiPreview`：前端消息流使用的 view model，用于轻量展示工具动作。
- React 组件：只消费 `ToolUiPreview` / `MessageBlock`，不反推工具参数，也不直接暴露内部工具名。

新增工具时，必须先设计 `ToolUiPreview` 再接 UI。不要把 raw args 当作展示模型，也不要为了某个工具临时新增重复字段。

## 命名边界

- `toolName` 是能力标识，给 LLM、ToolRuntime、权限和日志使用。
- `ToolUiPreview.kind` 是展示语义，由 client 投影生成，供 renderer 使用；它不是 ToolDefinition 的注册字段。
- 用户可见动作词由 `ToolUiPreview` 字段和前端组件共同决定，不直接展示内部工具名。

示例：

- 工具名：`edit_file`
- 展示类型：`edit_diff`
- 用户可见：`Edit index.ts +3 -1`（折叠态摘要，点击展开 diff）

## 工具命名约定

工具对外的 `name` 和 `ToolUiPreview.kind` 都用 snake_case，例如 `read_file`、`edit_diff`、`web_search`；单词工具（`bash`、`grep`、`glob`）不加分隔符。这是本仓库的约定，不是供应商协议的要求。

## 通用展示原则

- 工具日志行优先短、轻、可扫读。
- 文件路径在 workspace 内显示相对路径，越界路径保留绝对位置；组件按自身布局折叠，不丢失定位信息。
- 预览不能替代执行参数，持久化事件和运行日志各自遵循脱敏规则。
- 网络 URL 和搜索 query 本身通常是任务语义，可以保留完整参数。
- 如果某个字段可能很长，优先由组件做视觉截断，不改变原始事实字段。
- 展示文案使用产品动作词：`Read`、`Grep`、`Glob`、`Listed`、`Searched`、`Fetched`、`Edit`、`Write`、`Ran`。
- 工具名到展示语义的映射集中在 Client preview builder；renderer 通过 `ToolUiPreview.kind` 消费。未知插件可用 generic fallback，不能承诺所有工具名都有专用卡片。
- 运行中的视觉、文案、四个生命周期阶段和事件契约见[中间消息区规范 - 运行中态](../frontend/front-中间消息区规范.md#运行中态)。`tool_finished` 是单个工具调用的完成事实，renderer 按 `toolCallId` 立即切换终态，不等同批的其他工具，也不为动画延长 running。
- **子智能体更新**由 Client 把活动投影到父工具预览，仍用 `tool_call_streaming` 更新同一条目。`subagent_event` 只为兼容读取保留，桥不保证发它。历史通过工具事实和子会话引用重建。

## 实时链路与结果顺序

工具参数走 `tool-call-delta`，与正文 `assistant-delta` 分离。准备完成、开始执行和结果提交对应 prepared、started、finished，拒绝或提前结束可能跳过 started。Client 的 `FixedRendererStreamAdapter` 生成流式预览，通用会话更新不转发参数原文。

实时适配器与历史 Client 投影共用 `packages/client/client/src/sessions/tool-card.ts` 的纯 preview builder。参数阶段只显示稳定占位；prepared 一次补齐，finished 覆盖结果。正文中的合法 JSON 保持原文。

ToolRuntime 并行 body 结束后立即提交结果；OrderedToolCommitQueue 保留调用顺序，后发先完成的结果仍等待前序提交，不等整批 body 完成。Renderer 收到单个 finished 立即收尾，也允许 finished 直接创建工具条目，迟到的参数、进度和审批不能回退终态。

Read/List/Grep/Glob/Search 等轻量组件在失败时保留动作、目标和明确的终态标记（failed/denied/aborted），错误诊断放在可展开详情中，不能替代工具身份；使用 danger 主题 token，长诊断允许换行。失败的 Read 不打开文件，失败详情不复用之前的成功预览。Bash 保留 denied/cancelled，Write/Edit/Delete 使用已有 failed/denied 组件并保留错误说明。

服务恢复时按 `tool/recovery-outcome.outcome` 区分 `not-started`（未执行）和 `outcome-unknown`（已开始，结果未知）。Bash 和 PowerShell 保留命令和独立状态，未执行时带 `notExecuted: true`。其他工具用通用行显示工具名和中文结论。恢复事务提交后客户端重新取已提交快照，不根据断线、过期的审批或模型侧提示推断结果。

## 内置工具规范

### `read_file`

- `ToolUiPreview.kind`: `read`
- `ToolUiPreview.filePath`: workspace 内相对路径，例如 `src/package.json`；越界保留绝对路径
- 展示：`Read package.json`
- 带行范围时展示：`Read package.json 1-80`
- 组件可折叠长路径，但不把 Client 已保留的定位信息改成仅 basename。

### `read_document`

复用 `read` 这种预览，多一个 `document` 字段。展示规则见[文档解析](agent-deep-search-and-document-parsing.md)第 9.2 节。

### `list_directory`

- `ToolUiPreview.kind`: `directory_list`
- `ToolUiPreview.path`: workspace 内相对路径，例如 `apps/desktop`
- 展示：`Listed desktop`
- 根目录可以展示 workspace 或 repo 名。
- 组件可折叠长路径，但不把 Client 已保留的定位信息改成仅 basename。
- 完整的 `(empty directory)` 输出是空目录哨兵，摘要计数为 0；真实同名文件有 `[file]` 前缀，仍计为一项。没有输出或失败时计数保持未知，不能用诊断行数虚构结果数。实时与历史投影复用此语义。

### `grep`

- `ToolUiPreview.kind`: `grep`
- `ToolUiPreview.pattern`: 正则 pattern。
- `ToolUiPreview.scope`: 搜索范围（目录或 include glob）。
- 展示示例：`Grep ToolUiPreview in src/**/*.ts`。

### `glob`

- `ToolUiPreview.kind`: `glob`
- `ToolUiPreview.pattern`: glob pattern。
- `ToolUiPreview.scope`: 搜索根目录。
- 展示示例：`Glob **/*.ts in packages/core/runtime`。

### `edit_file`

- `ToolUiPreview.kind`: `edit_diff`
- `ToolUiPreview.filePath`: workspace 内相对路径，例如 `src/index.ts`
- `ToolUiPreview.additions` / `deletions`: 结构化修改统计。
- 流式阶段（dispatched → argsProgress → executing）Client 投影 `tool_call_streaming` + `tool_started`，prepared 前路径保持占位，完整参数到达后一次更新实际路径，前端 `MessageBlock.status` 一直是 `running`，渲染为单行 + shimmer 闪光，生成时每秒至多显示一次 `new_string` 的字符量（不包含 `old_string`），prepared 显示「准备保存」，executing 显示「正在保存」，不显示 chevron、增删统计或 content 预览。
- 为什么不流式 content：edit 的 diff 需要「文件原内容 + old_string 定位 + new_string 替换」三者全齐才能生成有定位的 unified diff，LLM 流式只能拿到 old/new 两段无上下文文本，强行展示会误导用户。共享 preview builder 在执行前不伪造 diff；参数扫描器只累计新内容字符数。
- 流式 `tool_finished` 后切换为 `status: completed`，渲染折叠态 `Edit index.ts +3 -1 ›`，点击展开完整 diff。
- `new_string: ""` 的长期语义是删除唯一匹配文本内容，不是删除文件；多处匹配仍必须提供更多上下文或显式 `replace_all`。
- 删除整行时，如果 `old_string` 恰好从行首匹配且匹配后紧跟换行，executor 会连同该换行一起删除，避免留下空白行；行内文本删除不得吞掉后续换行。
- `ToolUiPreview.additions` / `deletions` 必须只统计 unified diff hunk 内的真实 `+` / `-` 行，不统计 `---` / `+++` 文件头，也不能漏算内容本身以 `---` 或 `+++` 开头的变更行。
- diff 和统计由 `packages/fs/tool-fs-write/src/node-ports.ts` 生成；统计经 `tool/result.data.detail` 中 label=`result` 的结构化值进入 `packages/client/client/src/sessions/tool-card.ts`，diff 文本来自该结果的 `modelOutput`。
- `ToolUiPreview.status`: `pending` / `running` / `completed` / `failed` / `denied`（与 `delete` 一致）。失败/拒绝时错误说明放 `errorMessage` 字段，**不**复用 `diff` 字段承载错误文本。
- 工作区外写入是否进入审批由[权限模型](../execution-safety/agent-tool-permission-model.md)、资源范围和已有授权共同决定。进入人工审批时用 `FileDiffBlock` 展示待处理状态、请求 ID 和原因，拒绝后标记未执行。
- 前端使用 `FileDiffBlock` 折叠式组件，与 `write_file` 共享同一组件，无 icon，左边缘与 Read / Grep 等工具行对齐。

### `write_file`

- `ToolUiPreview.kind`: `write`
- `ToolUiPreview.filePath`: workspace 内相对路径，例如 `src/config.ts`
- Host 不发送 `streamingContent`；参数生成期间通过 `generationProgress` 每秒至多更新一次 `content` 的字符量（Unicode 码点），不统计路径或 JSON 编码字符；prepared 后一次显示完整路径。
- prepared 显示「准备保存」，executing 显示「正在保存」；finished 补齐 diff、additions/deletions，并可展开结果。无增量时显示「正在生成」，不伪造计数。
- diff 由 `createUnifiedDiff` 生成，带上下文行；新建时原内容按空字符串算。
- 磁盘写入仍在 tool execute 阶段原子写入（tmpfile → fsync → rename），**不**在 LLM 流式期间写盘，避免半文件出现或 LLM 重试导致脏写。
- diff/统计来源、`status` / `errorMessage` 语义、workspace 路径边界检查与 `edit_file` 一致（见上）。
- 前端复用 `FileDiffBlock` 折叠式组件（与 `edit_file` 共享），用 `MessageBlock.kind` 的 `write_diff` 区分标题动作词（`ToolUiPreview.kind` 是 `write`，两层类型不要混用），无 icon。

### `delete_file`

- `ToolUiPreview.kind`: `delete`
- `ToolUiPreview.filePath`: workspace 内相对路径，例如 `notes.md`。
- `ToolUiPreview.status`: `pending` / `running` / `completed` / `failed` / `denied`。
- 权限语义：默认 `ask`，即使目标在 workspace 内也必须用户确认；只允许一次性 `Delete`，不提供 `allow_similar`。
- 流式阶段只展示轻量工具行 `Delete notes.md` + shimmer；审批 pending 阶段切换为独立 `DeleteFileBlock`，展示目标文件、reason、`Skip` 和 `Delete`。
- 审批通过后同一条工具消息回到 running，完成后展示 `Deleted notes.md`；拒绝后展示 `Denied delete notes.md`。
- session 恢复只恢复最终事实态（completed / failed / denied）；pending 审批依赖运行态 pending approval 事件恢复，不从历史里猜测。
- 展示路径遵守 workspace 相对路径规则；完整参数保留在 Journal `tool/call.data.args`。

### `bash` 与 `pwsh`

- `ToolUiPreview.kind`: `bash`
- 折叠态使用 `commandPreview`。
- 展示：`Running pnpm test`、`Ran pnpm test`、`Denied rm -rf ...`。
- 完整 `command` 只在展开态展示。
- 执行环境只在运行中用图标显示在主行（沙盒是打勾的盾牌，真实环境是划掉的盾牌）；完成后主行不显示，只在详情里写 `# environment: 沙盒` 或 `真实环境`。pending 审批显示计划环境。这些可选字段只有明确事实来源时才使用；Client builder 不从 summary 重建 sandboxed/exitCode，缺失时不推测。
- 主行只呈现状态动作和命令，耗时、退出码和完整错误保留在详情。Client 按命令类型生成 Bash 或 PowerShell 标题，不从 summary 反解析元数据。未执行时不展示遗留输出或成功退出码。
- 审批 pending 时 badge 表示计划执行环境，最终 preview 以 executor 返回的实际环境覆盖；权限拒绝使用 `notExecuted: true` 展示 `未执行`。
- hard reject 的模型回填必须明确说明「执行前拒绝、没有创建审批请求」，不能只返回含糊的 dangerous 文案让模型误以为仍可审批。

### `web_search`

- `ToolUiPreview.kind`: `web_search`
- 支持两种模式：`query`（关键词搜索）和 `url`（读取网页）。
- `ToolUiPreview.mode`: `query` 或 `url`。
- 行文案直接用工具的 summary（`displayText`），例如 `Web search completed for <q>`、`Fetched <url> locally`；客户端不另加前缀。
- 不在工具日志行里展示搜索结果正文、来源摘要或页面摘要；完整输出保留在 `tool/result.data.modelOutput` 与输出引用中；Client 的 `contentPreview` 只是有界展示摘要，不是另一份事实源。

### `deep_search`

`ToolUiPreview.kind` 是 `deep_search`。展示规则见[深度搜索](agent-deep-search-and-document-parsing.md)第 9.1 节。它展开时列出引用来源是另行约定的样式，`web_search` 一节「不在工具行里展示来源」的规定不变。

### `generate_image`

- `ToolUiPreview.kind`: `image_generation`。
- running 与 completed 都使用 Read 同级的单行工具日志，不使用图标、外围卡片或聊天区缩略图。
- 参数顺序为动作词、size、数量、prompt preview；整行使用视觉截断，完整参数仍保留在 tool call 与 preview 契约中。预览类型里有 `model` 字段，但投影不填它，行上不会出现模型名。
- `TurnOutputArtifacts.tsx` 汇总已完成或部分成功的生成图片及其他工具的图片产物，按引用去重。工具行反映单次执行状态，产物栏按轮次展示图片。
- 点击图片经桌面桥读取所属 Host 的会话产物。UUID 形式的引用显示图片名，悬停也不显示本机绝对路径。菜单的本机和远端分流见[图片生成](agent-image-generation-tool.md)第 12 节。
- 错误在工具行内提供有界详情，不能只靠悬停查看。Host 图片生成端口将非法响应归一为 `IMAGE_GENERATION_INVALID_RESPONSE`，不得把原始 HTML 正文写进 Journal。

### `agent`

- `ToolUiPreview.kind`: `agent`
- 对外工具名是 `agent`，用户可见名是 `Agent`。
- `ToolUiPreview` 必须是 `AgentToolPreview`，字段见 `packages/util/shared/src/session/tool-preview.ts`；执行中可带最近活动和 `transcriptRef`，完成态带摘要、统计和 `transcriptRef`。
- 展示：主消息流渲染为可点击 `AgentRunBlock`，而不是普通单行工具日志；点击打开右侧 SubAgent transcript panel。
- 本地 `agent` 工具用 `agent_preset` 区分 `explore` 和 `general`。[委派工具](../collaboration/agent-subagent-runtime.md)使用子智能体事实关联活动。按名称的分支用来读 `delegation/*` 记录，`agent` 在缺子会话数据时也走这条回退。
- 执行中只聚合活动和模型等有界信息。完整记录由 `transcriptRef` 定位，主消息流不内联整份子会话。
- 主 Session 持久化 `tool/call`、`tool/result` 和委派关联；Client 重建最终 preview。子 Session 保存自己的 transcript，不展开复制到父 Journal。
- 同步委派的 `modelOutput` 给主 Agent 提供状态、记录路径和有界结论，不保证包含统计。完整记录通过相应入口另读。

## 新增工具检查清单

- 工具声明、执行器与权限契约放在对应 `packages/<能力>/tool-<名>/`，在 manifest/组合中接入。
- Journal `tool/call`、`tool/result` 保留执行事实；Client `packages/client/client/src/sessions/tool-card.ts` 统一生成 `ToolUiPreview`，`chat.ts` 负责历史消息投影。
- 实时投影由 `packages/client/client/src/live/stream-adapter.ts` 实现，子任务活动在同目录 `subagent-activity.ts` 聚合。Desktop 的 `apps/desktop/src/main/runtime-v2/fixed-renderer-stream-adapter.ts` 仅从 `@actspace/client/live` 转导出适配器。
- 参数生成、prepared、running 和 finished 使用同一展示语义；终态不可被迟到进度覆盖。Renderer 消费 typed preview，不解析原始参数 JSON。
- 流式文本保持独立；需要参数生成进度时使用明确字段，不另造事件总线，不把部分参数当作执行结果。
- 验证实时展示、持久化恢复、失败/拒绝、迟到事件和产物访问；不能只测正常完成截图。

权限决策由工具权限契约和 Host 审批服务负责，展示层不决定授权。默认组合对内置工具的审批策略见[权限设计](../execution-safety/agent-tool-permission-model.md)；删除与越界行为须以实际策略为准。
