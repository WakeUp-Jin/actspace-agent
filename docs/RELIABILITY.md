# 稳定性与可运维性

> 状态：当前 v2 运行质量基线。历史 v1 Session、Trace sidecar、Kairos 和旧 Agent Core 的可靠性约定不适用于本页。

## 启动与数据目录

Desktop 启动必须初始化：

- 主目录 `<dataRoot>`（默认 `~/.actspace/`；`ACTSPACE_HOME` 可显式覆盖，命令行另有 `--data-dir`，优先级更高）：Desktop 与 CLI 共用；旧变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 设置了会报错，不会悄悄换位置；
- `<dataRoot>/sessions/`：持久 Session 目录；
- `<dataRoot>/cache/`：可整个删掉、会自动重建的数据（用量数据库、会话列表摘要）；删掉之后第一次列会话要把每个会话的日志重读一遍；
- `<dataRoot>/tmp/`：可再生的临时文件与工具输出；
- 桌面端目录（Electron `userData`，默认 `~/Library/Application Support/ActSpace/`，`ACTSPACE_DESKTOP_DATA_DIR` 覆盖）：只放窗口位置、本地更新、远程 Host 这类桌面外壳自己的状态；
- 开发态仓库 `logs/` 或安装态桌面端目录的 `logs/`：本地排障日志。`desktop-v2.log` 启动时超过 5 MB 就滚动成 `.log.1`。

Windows 在选定桌面端目录后用 Electron 单实例锁保护该目录。重复打开同一应用会恢复并聚焦原窗口，保留当前会话和未发草稿。第二个进程直接退出，不再注册快捷键或启动 Host。需要并排运行两个独立实例时，分别指定不同的 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR`。单实例锁不替代 Host 对主目录的独占检查。

Windows 启动时先显示加载窗口。本机服务首次就绪前失败，主进程在原有的三次重试结束前继续等候，连接成功并完成初始订阅后界面再读工作区、会话和模型。本机握手允许 30 秒。失败后原进程超过 15 秒仍未退出时提示用户关闭应用后重试，不能并行拉起新的写入进程。

桌面主进程在 `ACTSPACE_LOG_STDERR=1` 时把日志另写一份到标准错误。启动终端提前关闭或管道失效时停止这份输出，文件日志和应用启动继续，不把管道错误递归写回同一输出。

每个目录放什么见[目录布局设计](design-docs/core-directory-layout.md)。应用数据目录和用户 workspace 必须分离。文件工具默认操作显式 workspace；Session、凭据、运行时诊断和临时产物不得隐式成为 workspace 内容。

## Session Journal

- 每个持久 Session 的唯一恢复事实源是 `sessions/<sessionId>/journal.jsonl`。
- Journal 第一条记录是 Header，后续记录是 append-only Event Envelope。当前 schema、codec、repair、fork 和 compaction 语义以 [`agent-spec-session-format-v1.md`](design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md) 为准。
- Desktop 和 CLI persistent mode 必须通过各自 Profile Bundle 使用同一 Session service；CLI `run` 默认 ephemeral，只有 `--persist` 或 `--resume` 才写 Journal。
- 同一 Session 同时只能有一个 writer lease。发现陈旧 lease、尾部撕裂或非法事件时必须进入明确的 repair / forensic 路径，不能静默覆盖原 Journal。
- 用户输入、Assistant 消息、工具调用、审批结果、request snapshot、LLM usage、重试、Todo、Inbox、Subagent lineage 和 Compaction 都通过 Journal 事件表达；不得再建立可变 conversation 文件作为第二事实源。
- 写操作返回前只保证对应 API 契约声明的 durability checkpoint。退出流程必须先停止接收新工作，再等待 active turn、Journal flush、artifact finalizer 和 Cordis effect dispose。

## Runtime 与 Host

- 一个 Host 进程只允许存在一个 ready Profile root。
- Desktop 与 CLI 共享 `bootProfileRuntime()`、Profile / Bundle / Patch、领域插件和 shutdown 语义，不实现第二套 Agent engine。
- Cordis 管理插件 Service / Effect 生命周期；Host 管理 credentials、filesystem、shell、browser 和 UI ports。
- 插件的替换时机分三种：工具类改动在当前这一轮的下一步生效，其它 Harness 插件在没有对话运行时生效，Host 插件重启后生效；改坏了自动回退（见[修改流程与生效](design-docs/自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)）。持久化的 Harness 选择和当前 Host 契约对不上时不加载这个选择，诊断里报 `RESTART_REQUIRED`。
- 沙箱继承模式只能由 Host 的显式启动参数打开（CLI `--sandbox-inherited` 写进 Host 沙箱端口），不读环境变量，也不来自插件配置。CLI `--harness` 按指定选择启动，要求 `--data-dir` 下没有选择历史，挂载失败以 `HARNESS_SELECTION_INVALID`（退出码 3）结束，不回退到默认 Harness。
- Boot 中途失败时必须按逆序释放已经激活的资源。`dispose()` 应可重复等待同一个关闭结果，不能重复执行 finalizer。

## Provider 与工具

- 真实会话使用服务里保存的 provider credential（桌面端在设置页录入，命令行用 `actspace-agent model add`）；环境变量只用于一次性 `run --model` 的临时连接（见 [SECURITY](SECURITY.md)）。mock 只允许测试、fixture 或用户显式传入 `--mock`，不得静默代替真实请求。
- LLM request、retry、usage 与错误必须落到稳定 Journal event；原始 Authorization、Cookie、provider header 和未经脱敏的错误正文不得进入 Journal、Projection 或日志。
- 工具执行必须经过 definition validation、policy、approval、prepared execution、checkpoint 和 ordered commit。副作用是否发生不确定时，必须返回 outcome-unknown，而不是猜测成功或自动重试。
- 工具大输出和二进制内容进入 Session-owned artifact；Journal 和 renderer 只持久化结构化摘要与 artifact reference。
- Browser Bridge 是独立 Host capability。静态构建通过不代表真实 Chrome 可用；扩展、Native Messaging、socket 和只读操作必须作为单独的实机门禁。

## Projection 与可观测性

- Durable Session、live progress 和 diagnostics 是三条不同投影：durable 数据可由 Journal 重建，live progress 允许进程结束后消失，diagnostics 不进入模型上下文。
- Context 面板、Usage 与轨迹视图当前都从 `request/header` / `request/system-prompt` / `request/tools` / `request/context`、`assistant/message`、`step/end` / `turn/end`、Tool 与 Compaction Journal event 派生，不读取独立 `context-state` 或 Trace sidecar。事件目录见 [DSH 事件模型](design-docs/agent-plugin-runtime/agent-spec-dsh-event-model.md)。
- `agentRunId -> turnId -> stepId -> requestId` 是运行层级。UI 可以使用 `llmCallId` 作为 request ID 的展示名称，但不得把一次 Agent Run、一次 Turn 和一次 provider request 合并成同一身份。
- Runtime Projection 必须执行字段白名单、字符串上限、artifact 归一化与 secret redaction；renderer 不直接读取 Session 文件。

## 本地排障入口

- `pnpm dev:log` 启动 Desktop，把监督器、构建、Electron main 和 renderer 日志写入 `logs/dev-*.log`，同时更新 `logs/latest-dev.log`。只清理超过 48 小时的 `dev-YYYYMMDD-HHMMSS.log`。正常关闭窗口后监听进程随之退出，监督器返回 0。初始构建或桌面启动失败仍返回非零。
- 安装态主进程日志：桌面端目录的 `logs/desktop-v2.log`（超过 5 MB 滚动成 `.log.1`）。
- 界面出错：主窗口页面的报错也在 `desktop-v2.log` 里，一行一条 JSON，按 `message` 找。
  - `renderer console error`：页面里 error 级的控制台输出。`details.text` 是正文，`details.source`、`details.line` 是打出它的脚本和行号。
    - 渲染出错：`[哪一块] render failed`，后面是错误的堆栈和 `Component stack:`（出错的组件一路到根）。紧挨着还有 React 自己打的一条，只有错误消息。
    - 没接住的异常和 Promise 拒绝：`[uncaught]`、`[unhandled rejection]` 开头的一条带堆栈，浏览器自己报的 `Uncaught …` 一条只有消息。
    - 其他 `console.error`：错误对象在日志里只剩一行消息，普通对象是 `[object Object]`。
    - 开发态 React 的警告也是 error 级，会一起记。
  - `renderer process gone`：渲染进程退出或崩溃，`details.reason` 是原因。
  - 限量：同一分钟里相同的正文只写一次，不同的最多 20 条，超出时留一条 `renderer console errors over limit`。下一分钟第一条输出到来时，补一条 `renderer console errors skipped`，写上一分钟有多少条因为重复（`repeated`）或超出（`dropped`）没写。应用这次运行写满 500 条后不再记，最后一条是 `renderer console errors stopped`，重启后恢复。单条正文最多 8000 个字符。
  - 正文里 `sk-` / `key-` / `token-` 开头的密钥、Bearer 令牌、网址里的用户名和密码会去掉，其余照原样。里面可能有出错内容的片段和本机路径，发给别人之前先看一遍。
  - 安装版的脚本是压缩过的：堆栈里的函数名是短名，位置是打包后文件的 `行:列`。
  - 资源监控悬浮窗的页面、手机网页端的报错不在这份日志里。
- 本地更新 helper：桌面端目录的 `tmp/local-update/status.json` 与 `update.log`。
- `pnpm check:packages`：校验 workspace package、manifest、behavior、codec 和 lifecycle 边界。
- `pnpm check:v2-legacy-removal -- --strict`：确认当前生产入口没有回连 v1 engine、旧 Session 或已退役能力。
- `pnpm typecheck`、`pnpm test`、`pnpm build`：类型、行为与制品构建基线。
- 卡顿、内存高：用 [内存采样工具](tools/heap-monitor/README.md) 从启动录到退出，按函数统计分配；热点登记在 [性能待办](exec-plans/perf-backlog.md)。写高频路径的规则见 [性能与内存约定](coding-standards/perf-memory-conventions.md)，`pnpm check:hot-path-reads` 拦截新增的整份读日志和整份深拷贝。

## 发布门禁

自动化通过不能替代以下外部验收：

- 真实 DeepSeek、Kimi 或 OpenRouter request / resume；
- 真实 Electron reload、quit、flush 和隔离的主目录与桌面端目录（`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`）；
- Chrome Extension、Native Messaging 与 Browser Bridge；
- macOS DMG、签名、公证和安装后启动；
- 用户对固定 renderer 关键页面的人工验收。

任一门禁未完成时，文档必须写“自动化通过、外部门禁待验收”，不能写“发布完成”。

## 当前主要缺口

- `packages/core/runtime` 的直接 lifecycle / shutdown 测试仍需补强；当前主要由 CLI 和 Host integration 间接覆盖。
- 真实 Provider、Browser、DMG、签名与公证受当前网络或宿主能力限制，仍未形成最终发布证据。
- Renderer 主 bundle 及部分大型组件需要后续性能和可维护性拆分，但尚未排期。
- 运行时的分配热点（整份读日志、流式片段重复解析等）按 [性能待办](exec-plans/perf-backlog.md) 逐项处理。

CI/CD、制品规则与供应链边界见 [`CICD.md`](CICD.md)。
