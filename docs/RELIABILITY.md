# 稳定性与可运维性

> 状态：当前 v2 运行质量基线。历史 v1 Session、Trace sidecar、Kairos 和旧 Agent Core 的可靠性约定不适用于本页。

## 启动与数据目录

Desktop 启动必须初始化：

- 持久主目录 `<dataRoot>` 默认是 `~/.actspace/`。可用 `ACTSPACE_HOME` 覆盖，CLI 显式 `--data-dir` 优先。旧变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 会报错。开发环境和一次性运行的选址见[目录布局](design-docs/core-directory-layout.md)。
- `<dataRoot>/sessions/`：持久 Session 目录；
- `<dataRoot>/cache/`：可整个删掉、会自动重建的数据（用量数据库、会话列表摘要）；删掉之后第一次列会话要把每个会话的日志重读一遍；
- `<dataRoot>/tmp/` 保存临时文件。重启并不清空全部脚本，保留和清理规则见[目录布局](design-docs/core-directory-layout.md)。
- 桌面端目录使用 Electron 的 `userData`，可通过 `ACTSPACE_DESKTOP_DATA_DIR` 覆盖。这里还有客户端偏好、远程服务缓存及可能尚未发送的粘贴图片，不要把整个目录当作可丢弃的缓存。
- 开发态仓库 `logs/` 或安装态桌面端目录的 `logs/`：本地排障日志。`desktop-v2.log` 启动时超过 5 MB 就滚动成 `.log.1`。

Windows 在选定桌面端目录后用 Electron 单实例锁保护该目录。重复打开同一应用会恢复并聚焦原窗口，保留当前会话和未发草稿。第二个进程直接退出，不再注册快捷键或启动 Host。需要并排运行两个独立实例时，分别指定不同的 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR`。单实例锁不替代 Host 对主目录的独占检查。

Windows 启动时先显示加载窗口。本机服务首次就绪前失败，主进程在原有的三次重试结束前继续等候，连接成功并完成初始订阅后界面再读工作区、会话和模型。本机握手允许 30 秒。失败后原进程超过 15 秒仍未退出时提示用户关闭应用后重试，不能并行拉起新的写入进程。

桌面主进程在 `ACTSPACE_LOG_STDERR=1` 时把日志另写一份到标准错误。启动终端提前关闭或管道失效时停止这份输出，文件日志和应用启动继续，不把管道错误递归写回同一输出。

每个目录放什么见[目录布局设计](design-docs/core-directory-layout.md)。应用数据目录和用户 workspace 必须分离。文件工具默认操作显式 workspace；Session、凭据、运行时诊断和临时产物不得隐式成为 workspace 内容。

## Session Journal

- 每个持久 Session 的唯一恢复事实源是 `sessions/<sessionId>/journal.jsonl`。
- Journal 第一条记录是 Header，后续记录是 append-only Event Envelope。当前 schema、codec、repair、fork 和 compaction 语义以 [`agent-spec-session-format-v1.md`](design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md) 为准。
- 桌面端管理的 Host 和 CLI 持久运行使用同一 Session 服务。CLI `run` 默认在系统临时目录工作，结束时清理。`--persist` 或 `--resume` 才使用持久根。
- 同一 Session 同时只能有一个 writer lease。发现陈旧 lease、尾部撕裂或非法事件时必须进入明确的 repair / forensic 路径，不能静默覆盖原 Journal。
- 用户输入、Assistant 消息、工具调用、审批结果、request snapshot、LLM usage、重试、Todo、Inbox、Subagent lineage 和 Compaction 都通过 Journal 事件表达；不得再建立可变 conversation 文件作为第二事实源。
- 写操作返回前只保证对应 API 契约声明的 durability checkpoint。退出流程必须先停止接收新工作，再等待 active turn、Journal flush、artifact finalizer 和 Cordis effect dispose。

## Runtime 与 Host

- 一个 Host 进程只允许存在一个 ready Profile root。
- Desktop 与 CLI 共享 `bootProfileRuntime()`、Profile / Bundle / Patch、领域插件和 shutdown 语义，不实现第二套 Agent engine。
- Cordis 管理插件 Service / Effect 生命周期；Host 管理 credentials、filesystem、shell、browser 和 UI ports。
- 插件生效范围由整组变更决定。普通工具可以在下一步生效，需空闲的变更等待相关租约归零，涉及 Host 或编解码器的变更需重启。常规启动按当前契约校验候选。挂载失败时，是否可跳过问题插件或回退取决于选择层级，内置组合也失败则不能继续。具体规则见[装配与恢复](design-docs/agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)、[修改流程与生效](design-docs/自进化的方案设计/V1-03-自写插件底座-修改流程与生效.md)。
- 沙箱继承模式只能由 Host 的显式启动参数打开（CLI `--sandbox-inherited` 写进 Host 沙箱端口），不读环境变量，也不来自插件配置。CLI `--harness` 按指定选择启动，要求 `--data-dir` 下没有选择历史，挂载失败以 `HARNESS_SELECTION_INVALID`（退出码 3）结束，不回退到默认 Harness。
- Boot 中途失败时必须按逆序释放已经激活的资源。`dispose()` 应可重复等待同一个关闭结果，不能重复执行 finalizer。

## Provider 与工具

- 真实会话使用服务里保存的 provider credential（桌面端在设置页录入，命令行用 `actspace-agent model add`）；环境变量只用于一次性 `run --model` 的临时连接（见 [SECURITY](SECURITY.md)）。mock 只允许测试、fixture 或用户显式传入 `--mock`，不得静默代替真实请求。
- LLM request、retry、usage 与错误必须落到稳定 Journal event；原始 Authorization、Cookie、provider header 和未经脱敏的错误正文不得进入 Journal、Projection 或日志。
- 工具执行必须遵守[工具 ABI](design-docs/agent-plugin-runtime/agent-spec-tool-runtime-abi.md)。按定义、策略和审批结果决定是否继续，工具体执行前必须通过持久化检查点。副作用不确定时不能猜测成功或自动重试。普通取消可能记为 `aborted`，显式标记结果未知的取消才走 `outcome-unknown`，恢复时还要核对派发记录与外部结果。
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

自动公开和人工验收分别记录。[发布工作流](../.github/workflows/release.yml)的公开任务依赖门禁与打包成功，要求非 PR 且门禁给出了非空标签。满足条件时工作流可调用 `gh release create` 自动公开。PR 只作检查，macOS 签名、公证的实际结果查 manifest，见[CI/CD](CICD.md)。

人工签收仍需以下外部证据。

- 真实 DeepSeek、Kimi 或 OpenRouter request / resume；
- 真实 Electron reload、quit、flush 和隔离的主目录与桌面端目录（`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`）；
- Chrome Extension、Native Messaging 与 Browser Bridge；
- macOS DMG、签名、公证和安装后启动；
- 用户对固定 renderer 关键页面的人工验收。

分别写清工程检查结果、发布状态和每项人工验收的证据。若自动化已通过、外部验收尚未完成，写「自动化通过、外部门禁待验收」。即使产物已经公开，也不能据此宣称人工验收完成。

## 当前主要缺口

- Runtime 已有直接测试，包括 [Host 资源隔离与失败时单次清理](../packages/core/runtime/src/startup/host-services.test.ts)、[空闲释放与注销](../packages/core/runtime/src/harness/agent-runtime-lifecycle.test.ts)和[会话存储启动、回退与增量刷新](../packages/core/runtime/src/startup/session-storage-boot.test.ts)。这些测试不能覆盖完整进程的异常退出及所有平台的资源释放。
- 真实服务商、浏览器扩展、安装介质、签名与公证需按目标版本和平台核验证据。历次未覆盖范围见[技术债表](exec-plans/tech-debt-tracker.md)。
- 渲染入口包体和大型组件拆分的状态分别查[性能任务表](exec-plans/perf-backlog.md)和[技术债表](exec-plans/tech-debt-tracker.md)。
- 运行时的分配热点（整份读日志、流式片段重复解析等）按 [性能待办](exec-plans/perf-backlog.md) 逐项处理。

CI/CD、制品规则与供应链边界见 [`CICD.md`](CICD.md)。
