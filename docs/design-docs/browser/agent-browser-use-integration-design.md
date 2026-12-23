# Browser Use 集成设计

> 插件状态：默认不加载，在 扩展 › 插件 中开启后重启生效。

## 当前状态

本文档定义 Browser 工具、Go Bridge 与 Chrome Extension 的当前集成边界。62 条 canonical command 由 Go registry 管理；capability ready 时注册 11 个工具，模型可见集合由 工具的模式声明、registry 和调用范围共同决定。连接、启动、打包的真实 Chrome 验收没有全部完成，缺口登记在 `docs/exec-plans/tech-debt-tracker.md`「Browser Use 遗留」。

## 设计决策

### 选定方案：薄集成 + 本机 IPC 长连接 + Go Bridge 承担高层逻辑

```
packages/browser/tool-browser       Go command engine          Injected JS          Chrome Extension
───────────────────             ─────────────────          ───────────          ────────────────
11 个稳定注册工具（模式过滤）    62 条 canonical registry   Locator Runtime      Native Messaging
approval + preview              CUA / DOM CUA / Locator    DOM 状态与读写        chrome.debugger
BridgeClient                    waits / events / sessions  TS 构建 + go:embed    Chrome APIs / cursor
```

### 否决方案及理由

| 方案 | 否决理由 |
|------|----------|
| 纯 CLI bash 调用 | 无状态、无事件、高延迟、输出解析负担 |
| MCP 接入 | Browser 使用专用 Host capability 与现有 Tool Runtime，无需增加一层协议转换 |
| TS 完全集成（重写 browser-client.mjs） | 3000+ 行侵入 v2 Runtime，浏览器逻辑和 Agent Runtime 边界混淆 |
| Codex 进程内插件模式 | 需要 Node REPL 沙箱环境，不适用于 actspace 的 TS 架构 |

### 核心设计原则

1. **Runtime 保持薄**：只维护工具定义、executor 入口和 socket 客户端。
2. **Go bridge 承担重逻辑**：62 条 registry、CUA、DOM CUA、Locator 注入管理、CDP 会话、导航等待和事件协调。
3. **Injected JS 只提供页面语义**：它是 ActSpace 自研 Locator Runtime，不复制 Codex、不依赖 Playwright 运行时，也不承载 session/权限或 Chrome API。
4. **Chrome Extension 做原语执行**：只直接调用 `chrome.debugger` 和 Chrome APIs，维护宿主权限与光标。
5. **注册态与调用门禁分离**：工具注册由插件持有；Agent mode 白名单与调用范围过滤可用工具，没有 Browser gateway 披露状态。
6. **长连接解决 CLI 缺陷**：一次连接整个 turn，支持事件通知和状态持续。

## 架构分层

### 层 1：Runtime 集成层

```
packages/browser/tool-browser/src/
  ├── definitions.ts       ← 9 个分类工具 + help + run
  ├── plugin.ts            ← 工具注册、permission 与 executor 入口
  ├── generated-actions.ts ← 从 Go registry 生成的 action metadata
  └── node-capability.ts   ← 本地 IPC、Turn 生命周期、action/batch dispatch
```

职责：
- 注册浏览器工具到 tool registry，遵守现有 approval/permission 流程
- 维护与 Go bridge 的本机长连接
- 发送版本化 JSON 请求，按 id 接收响应
- 管理连接生命周期（第一次调用时连接，Turn 结束时关闭）
- 提供 sessionId/turnId 上下文

不做：
- CDP 细节
- Locator runtime 实现与注入细节
- Tab Group 管理
- 导航等待编排

### 层 2：Go Bridge 逻辑层

```
browser-bridge/apps/cli/
  ├── main.go              ← CLI + native-host + socket server 入口
  ├── internal/commands/   ← 62 条 registry、校验和 dispatch
  ├── internal/cua/        ← 坐标操作编排
  ├── internal/domcua/     ← DOM snapshot/node_id 编排
  ├── internal/locator/    ← go:embed runtime 与 Locator 编排
  ├── internal/backend/    ← ExtensionBackend adapter
  ├── session.go           ← CDP attach 状态 + session 管理
  ├── events.go            ← 事件路由与广播
  └── command_router.go    ← browser_run 批处理与 preflight
```

职责：
- 暴露本地 IPC 服务，在 Unix 使用域套接字，在 Windows 使用命名管道
- 实现高层命令（`click`、`fill`、`navigate` 等），包含重试、等待、错误包装
- 管理 CDP attach/detach 状态
- 将 extension 推送的事件路由到正确的客户端
- 作为 Chrome Native Messaging Host 与 extension 通信
- 保持 CLI 子命令可用（向后兼容）

不做：
- 直接调用 Chrome API（那是 extension 的事）
- 工具权限判断（那是 Runtime 的事）
- 模型可见 summary 生成（那是 Runtime 的事）

### 层 3：Injected Locator runtime

职责：
- 源码位于 `browser-bridge/apps/cli/internal/locator/runtime-src/`，TypeScript 构建产物位于相邻 `generated/runtime.js`。
- 由 Go 使用 `go:embed` 打入二进制，并通过 `Runtime.evaluate` 注入页面；用户运行时不需要 Node。
- 提供结构化 css/role/text/label/placeholder/test-id Locator、accessible name、隐式 role、open Shadow DOM、单 Frame context 内的定位和 strict match。
- 提供可见、启用、可编辑、稳定、viewport、hit-test/receives-events 检查及页面内 deadline 自动等待。
- 提供文本/属性读取、fill/select/check、DOM snapshot、clipboard 等既有页面内 DOM 语义。
- 参数必须通过 JSON 编码传入，不执行模型提供的任意 JavaScript。

不做：
- Playwright 私有 selector 字符串逐字节兼容，或 browser/context/page 生命周期。
- Frame tree、跨域/OOPIF 的 frameId/sessionId 映射与 CDP execution-context 路由；该部分由 Go/Extension primitive 边界实现，不进入页面 Runtime。
- Chrome API、session、权限或 Agent 产品编排。

### 层 4：Chrome Extension primitive 执行层

```
browser-bridge/apps/chrome-extension/
  ├── src/background.js    ← Service Worker（命令处理）
  ├── src/cursor-overlay.js ← 由扩展注入的光标渲染脚本
  └── manifest.json
```

职责：
- 接收 Go bridge 的 primitive RPC 请求
- 调用 Chrome API（`chrome.tabs`、`chrome.debugger`、`chrome.history`、`chrome.tabGroups`、`chrome.downloads`）
- 管理 Tab Group（创建、命名、颜色、deliverable 分组）
- 通过 CDP 向受控页面注入光标脚本
- 推送 CDP 事件和下载通知给 Go bridge

不做：
- 高层 command registry、selector 编排、导航等待和重试
- Agent 产品的 Session / 审批语义；Extension 仍按 sessionId + turnId 维护 Browser ownership 与 Tab Group，拒绝跨 Session 占用冲突。

## 通信协议

### Runtime ↔ Go bridge

每个 Chrome 扩展实例启动独立的 Native Host，在当前用户私有目录发布实例 ID、版本和通信地址。Unix 使用独立域套接字。Windows 使用当前用户专用的本地命名管道，Go 助手先验证实例文件与管道的所有者及访问控制列表，再通过 `native-instances --json` 报告在线实例。Windows 创建选择请求时由助手返回 `nonce`，枚举实例时返回 `selectionHash` 供客户端核对选择结果。

本机 Host 的 `BrowserBridgeService` 检查实际响应的实例标识与版本，完成只读探测后绑定一个目标。没有新实例时 CLI 保留默认地址。多个在线实例不能隐式选择。已选实例掉线时等待原目标恢复，切换资料需要在目标 Chrome 点击扩展图标。

Runtime 不额外启动 `abb serve`。Chrome Extension 负责拉起 Native Host；同一 Session Turn 的 Browser transport 复用已验证的目标端点。测试可通过 `ABB_SOCKET` / `ABB_SUPPORT_DIR` 隔离路径。

协议版本为 `0.2.0`。请求含 `id/method/params`，响应按 `id` 对应，带 `ok` 和 `result` 或 `error`。这是自定义封包。页面内的 Locator Runtime 单独维护版本，见[命令实现](agent-browser-use-command-implementation.md)。帧格式如下。
```
[4 bytes: uint32 payload length, little-endian]
[N bytes: versioned JSON payload, UTF-8]
```

请求使用 `agent_browser_bridge.*` 命名空间，例如：

```json
{
  "protocolVersion": "0.2.0",
  "id": "1",
  "method": "agent_browser_bridge.command.execute",
  "params": { "category": "tabs", "action": "list", "params": {} }
}
```

transport 连接后先发送 `agent_browser_bridge.session.start`，参数为 `sessionId` 和 `turnId`。响应按 id 关联；事件由 Go 编排层消费。TS Socket 客户端的帧上限为 16 MiB。

### Go bridge ↔ Chrome Extension

传输：Chrome Native Messaging（stdio 版本化 JSON envelope）

沿用现有 `agent_browser_bridge.*` 协议命名空间。

## 工具暴露设计

### 当前目标工具清单（11 个稳定注册工具）

| 工具名 | actions 范围 |
|--------|-------------|
| `browser_cua` | screenshot/click/double_click/move/scroll/type/keypress/drag/download_media |
| `browser_dom` | snapshot/click/double_click/scroll/type/keypress/download_media |
| `browser_locator` | click/fill/press/select/read/state/wait/screenshot/element_info 等 |
| `browser_navigation` | goto/back/forward/reload |
| `browser_tabs` | create/close/list/selected/name_session/finalize |
| `browser_user` | open_tabs/claim_tab/history |
| `browser_wait` | load_state/url/timeout/file_chooser/download |
| `browser_io` | files/download_path/clipboard read/write |
| `browser_debug` | logs |
| `browser_help` | list/search/describe action schema、risk、backend、status |
| `browser_run` | 结构化 actions 批处理，逐 action 校验并整批 preflight |

`browser_run` 的模型结果必须包含每个已执行 action 的真实返回值，而不只列 action 名称。DOM snapshot、Locator 分页列表、tabs 列表与短状态结果分别复用单 action 的格式化和输出上限；截图只返回完成摘要，不在批处理文本中展开 base64。

62 条叶子能力以 `category + action` 进入 Go registry，不平铺成 62 个模型工具。

### 可见集合与注册生命周期

桌面启动时提供 `browser` 能力，独立服务器保持原有能力范围。插件开关默认关闭，启用并重启后，`plugin.ts` 在宿主端口就绪时注册 11 个工具。插件卸载时注销工具。默认 Harness 传入 `disposeHost: false`，共享端口由 Host 管理。工具定义声明只在 Agent 模式可见，Chat 和 Plan 不包含它们。连接与注册独立，执行时仍需已验证的扩展和对应的操作许可。

## 连接生命周期

### Turn 级连接管理

```
Turn 开始
  │
  ├─ 模型第一次调用浏览器工具
  │    └─ Socket transport connect() → 建立 socket 连接
  │       └─ 发送 agent_browser_bridge.session.start { sessionId, turnId }
  │
  ├─ 后续浏览器工具调用
  │    └─ 复用同一连接
  │
  └─ Turn 结束
       └─ Browser transport dispose()
            └─ 关闭 socket，Host 按连接清理 ownership
```

### 惰性连接

每轮首次调用浏览器工具时核验已保存的目标，使用最新端点建立连接，无需用户先打开扩展页。后续调用复用连接，并检查是否仍允许操作。没有浏览器调用的轮次无需连接。工作区通过 `session/event` 监听 `turn/end`，按会话和轮次释放连接，覆盖完成、失败和取消。分叉保留的同名轮次不会关闭父会话的连接。

### 断线重连

执行中断线时，调用可能报告结果未知或连接丢失。失效的 transport 会清理，写操作不会自动重放。后续调用可按需新建连接，本机 Host 重新探测已绑定目标，无需等待新 Turn 或重组 Runtime。

### 安装升级与状态探测

Chrome Native Messaging host 可能长期占用已注册的 `abb`。在「扩展 › 插件」准备更新时，先停用仍在线的扩展。更新后重新验证真实连接。

安装流程必须遵守：

1. 将新二进制复制到安装目录下的唯一临时路径。
2. 在临时路径执行 `abb help`，验证退出码和 CLI 标识。
3. 验证成功后用 `replaceExecutable` 重命名替换。Unix 旧进程可继续使用旧文件。Windows 遇到特定文件占用或权限错误会有限重试，最终失败时报告错误。
4. 验证失败时删除临时文件并保留上一版可用二进制。

扩展身份必须遵守：

- unpacked extension manifest 必须包含固定公开 `key`，确保不同本机路径加载时扩展 ID 不变。
- Go CLI 的默认 extension ID 必须与 manifest key 计算结果一致，并通过测试机械校验。
- Native Messaging manifest 的 `allowed_origins` 必须包含该固定 ID；`doctor` 发现漂移时直接报告 origin mismatch。
- 从旧仓库路径迁移到主仓库路径时需要重新加载扩展并重新注册 host，但不应再产生新的随机 ID。

状态探测必须遵守：

- 同一仓库路径同一时刻最多运行一组 `doctor` / `capabilities`，并发请求复用同一个 Promise。
- renderer 必须等上一轮探测结束后再安排下一轮，不能用固定间隔制造重叠子进程。
- 探测失败后短暂退避；超时错误需要保留 PID、信号或 stderr，不能统一伪装成“二进制无效”。
- 安装或重新注册 native host 成功后，立即失效错误缓存。

## 事件处理

### 事件使用场景

| 事件 | 用途 |
|------|------|
| Page.loadEventFired | click/navigate 后等待加载完成 |
| Page.navigationBlocked | 检测安全策略拦截 |
| Runtime.consoleAPICalled | 收集页面日志 |
| Runtime.exceptionThrown | 检测页面错误 |
| onDownloadChange | 追踪下载进度 |

### 事件消费模式

事件主要在 **Go bridge 内部** 被消费（用于编排等待逻辑），不需要全部转发给 Runtime。

当前 TS Socket 客户端按请求 id 接收响应，忽略无 id 帧；下载结果和失败由 action 返回值交给 Runtime，不承诺额外推送通路。

## 用户可见性设计

### 光标可视化

Chrome Extension 通过 CDP 在受控页面上渲染虚拟光标。

- Go bridge 通过 `agent_browser_bridge.backend.cursor.move` 请求扩展移动光标
- Extension 注入 versioned `cursor-overlay.js`，并通过 `Runtime.evaluate(awaitPromise=true)` 等待 `moveTo()` 完成
- 首次出现从 viewport 中心开始，后续操作沿用当前页面内的上次位置
- overlay 使用紧凑短尾的黑色实心箭头、半透明细白描边和柔和蓝色光晕，箭头尖端就是真实 CDP 坐标；轨迹使用距离相关时长与轻微二次贝塞尔弯曲
- 可视光标到达目标后，Go 才继续发送 `mouseMoved` / `mousePressed` / `mouseReleased`
- click 在箭头尖端显示短促反馈环；drag 的可视光标与 CDP path 点同步推进

显示规则：
- 第一次 CUA 操作时淡入，页面内后续操作保持连续位置
- 页面刷新或旧 runtime 存在时，Extension 通过 runtime version 检查重新注入
- `prefers-reduced-motion` 开启时取消轨迹动画，但仍保持坐标与点击顺序正确

### Tab Group 管理

```
Chrome 标签栏：
┌─────────────────────────────────────────────────────┐
│ [用户的 tab] [用户的 tab]                            │
│                                                     │
│ ┌─ Research (蓝色) ──────────────────────┐           │
│ │ [example.com] [docs.example.com]       │           │
│ └────────────────────────────────────────┘           │
│                                                     │
│ ┌─ ✅ actspace (蓝色) ─────────────┐                │
│ │ [Final Report]                     │                │
│ └────────────────────────────────────┘                │
└─────────────────────────────────────────────────────┘
```

规则：
- session tab group 使用固定蓝色
- 未显式命名时 group 标题为 `ActSpace`；`name_session` 可设置更具体的会话标题
- Agent 创建/claim 的 tab 自动加入 group
- `finalize_tabs` 时：
  - `deliverable` tab → 移入 "✅ actspace" 固定分组
  - `handoff` tab → 留在 session 分组
  - 其余 → 关闭
- 连接结束释放 ownership，不自动关闭或 ungroup 用户页面；页面清理由显式 finalize 负责。

### 工具预览与结果

预览遵循 [工具预览规范](../tool-system/agent-tool-preview-design-guidelines.md)，优先展示动作、目标与状态。`node-capability.ts` 将实际结果转为 `modelOutput`，文本脱敏并限制总长度 100K；DOM snapshot 单项限制 50K，命令帮助限制 20K。截图创建 Session-owned image artifact，返回 artifact 引用，不在文本中展开 base64。

这些结果会随 `packages/core/agent-loop/src/loop.ts` 的普通 `tool/result` 事件进入 Session Journal。预览简短不等于正文未持久化；当前没有 Browser 专属的 ephemeral-result 通路。

## 安全约束

### 权限分层

`packages/browser/tool-browser/src/plugin.ts` 的 `browserPermission` 读取 Go 命令库生成的元数据，按以下顺序处理。

1. `browser_help` 读取说明。工具参数校验可能先以 `INVALID_ARGUMENTS` 拒绝枚举之外的动作。进入权限判断后逐项解析，未知动作返回 `BROWSER_COMMAND_UNKNOWN`。`browser_run` 还会逐项检查分类工具开关，遇到关闭的工具返回 `BROWSER_TOOL_DISABLED`。
2. 按命令的 `effect` 检查能力。触发下载、上传文件、写剪贴板分别检查 `browser_capability_download`、`browser_capability_file_upload`、`browser_capability_clipboard_write`。任一对应开关关闭就拒绝调用，返回 `BROWSER_CAPABILITY_DISABLED`。单次、批次和 `full-access` 都经过这一步。`wait.download` 监听下载，`io.download_path` 查询下载路径，二者的 effect 分别为 `download_observe` 和 `filesystem_metadata_read`，不受 `download` 开关控制。
3. 全部只读则允许。含写动作时，`default` 和 `auto-review` 进入[权限模型](../execution-safety/agent-tool-permission-model.md)的审批流程。批内有高风险动作就按高风险处理，其余写操作按中风险处理。`full-access` 略过这一步审批。
4. Go 继续检查参数、后端能力和 Session 对标签页的操作权。批处理 preflight token 绑定参数、Session、Turn 并校验有效期，不能替代审批。连接 Chrome 不会给会话授予后续所有写操作的权限。

审批卡片只提供“拒绝 / 允许”两个动作。状态必须依次展示为“等待浏览器授权 → 执行中 → 完成/失败”，不得在工具开始时提前显示 `Completed`。

### 配置与持久化边界

插件开关决定是否加载工具。工具和能力开关由工具注册表提供给上面的权限判断。「扩展 › 插件」中的「开始连接」授权本机组件准备和目标绑定。

当前没有独立远程站点策略。浏览器输出经过通用脱敏后仍可能包含页面私有内容，且会持久化；文档不能承诺“历史仅含占位符”或“恢复时必须重新读取”。截图 artifact 的保留和读取遵循 Session artifact 契约。

## 与现有文档的关系

- [Browser Use 索引](agent-browser-use-index.md)提供职责图与阅读路线。
- [命令面](agent-browser-use-command-surface.md)按分类列出命令与参数。
- [命令实现](agent-browser-use-command-implementation.md)说明 Go、扩展和页面运行时的分工。
- `docs/design-docs/tool-system/agent-tool-preview-design-guidelines.md`：工具前端预览契约。浏览器工具的预览需遵守。
- `docs/design-docs/execution-safety/agent-权限设计规则和原则.md`：权限分层基础。浏览器工具的 approval 需遵守。

## 维护规则

- 新增叶子命令时先更新 Go canonical registry，再通过生成检查同步工具 action 和文档状态。
- 如果架构边界发生变化，先更新 `docs/design-docs/browser/agent-browser-use-index.md`，再同步本文档。
