# 存储与可观测性边界

> 当前 v2 实现事实。旧 `sessions/`、可变 conversation 文件、独立 Context state 文件和 Trace sidecar 属于 v1，不是当前持久化契约。

Runtime 公共契约见 [`agent-plugin-runtime/`](agent-plugin-runtime/README.md)，Session schema 见 [`agent-spec-session-format-v1.md`](agent-plugin-runtime/agent-spec-session-format-v1.md)。

整体结构及读写流程见[数据存储结构与职责](core-data-storage-design.md)；模块 API、默认预算与已知限制见该文第 11–14 节。本文维护物理布局、Host 配置和观测边界。

## 目录位置

服务主目录保存会话、托管制品、服务设置和密钥。桌面端另有 Electron 的 `userData`，包括客户端偏好和粘贴图片的本地文件。路径解析、环境变量、规则和开发版隔离统一见[目录布局设计](core-directory-layout.md)。

`<dataRoot>` 是本次 Runtime 使用的根目录。桌面本机服务用主目录，远程 Host 用配置指定的目录。CLI 默认的 `run` 使用临时根，持久化和续跑使用选定主目录。选择方式见[目录布局](core-directory-layout.md)。

日志根目录分两种情况：

- 在仓库开发态启动时写入仓库 `logs/`；
- 安装态或无法定位仓库时写入桌面端目录的 `logs/`，`desktop-v2.log` 超过 5 MB 时滚动成 `desktop-v2.log.1`。

用户 workspace 与 `dataRoot` 是不同概念。`ACTSPACE_WORKSPACE_ROOT`、识别到的仓库根或 Host 默认目录决定文件工具 workspace；不得把主目录或桌面端目录当作代码 workspace。

## 存储接口与当前 JSONL 实现

Session 业务依赖 `@actspace/session-storage` 的 provider/handle 契约；创建、读写、列表、恢复、fork 和投影缓存经同一后端。JSONL 的目录、writer lease、fsync 和物理修复归 `@actspace/session-persistence-jsonl`。独立内存实现验证契约可替换；SQLite/MySQL 作为 Session 事实存储后端尚未实现。当前 `<dataRoot>/cache/usage-read-model.sqlite` 仅为 Usage/历史查询派生索引，通过 Provider 的有界事件读取同步，不能据此推导为已支持 SQLite Session 后端；详见[数据存储结构与职责](core-data-storage-design.md)第 15 节。`<dataRoot>/cache/session-summaries.json` 是全局会话列表的摘要，同样是派生数据：重启后 Journal 没变的 Session 不用整份重读。详见[存储规范](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。

下列是默认 JSONL 后端的物理布局，不是所有后端必须使用的公共格式：

```text
<dataRoot>/sessions/<sessionId>/
├── journal.jsonl
├── artifacts/
├── recovery/
├── .writer-lock/          # 仅持有 writer lease 时存在
└── transcript.md          # 会话记录 Markdown，派生视图，不是 Session 事实源
```

其中：

- `journal.jsonl` 保存当前代的 Header 和按序追加的事件。编辑重发会归档旧日志并切换代次。物理位置、刷新与重写接口见[Session 存储契约](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。受管正文和应用设置分别备份。
- `artifacts/` 是 Session persistence 预留的受管目录，不代表所有 concrete tool artifact 当前都物理存放在这里；
- `recovery/` 保存尾部修复前的副本、失效的写锁，以及回退时归档的旧日志和子会话。不能仅按目录名认定内容都可删除。
- `.writer-lock/owner.json` 保存当前 writer lease，关闭 Session 后移除；
- 旧版本可能在会话目录里留下 `visualizations.json`（已移除的「转成可视化 HTML」功能的缓存）。现在不读不写，可以直接删除。
- `transcript.md` 由 `@actspace/session-transcript` 在每轮结束时（以及轮间标题变化时）从 Journal 重写，只含对话正文和一行工具结果，供 Agent 读取历史会话；可删除并重新生成，见[会话记录 Markdown](agent-runtime/agent-session-transcript.md)；

v2 不创建或读取以下 v1 文件：

```text
meta.json
session.jsonl
context-state.json
traces/<agentRunId>.jsonl
```

新布局不读旧位置，也没有迁移代码：旧版本留在 `~/Library/Application Support/ActSpace/` 里的 `sessions-v2/`、`artifacts-v2/` 等不会被读取、移动或删除。需要保留的数据由用户手动复制到主目录里对应的新名字下，见[目录布局设计](core-directory-layout.md)第 11 节。

## Journal、Surface 与 Projection

Journal 管理不可变领域事件；完整持久事实位于 JSONL，运行内存默认仅保留 512 条 / 4 MiB 预算的近期正文，未保存事件不得淘汰。Session Surface 是事件经过 append / replace 语义折叠后的有效模型历史；Runtime Projection 再把 Surface 与事件投影为 Host-facing DTO。当前状态、待落盘队列与近期正文是不同对象，4 MiB 不是整个进程的内存上限。

```text
journal.jsonl
    ↓ codec + invariant validation
Session Journal / Surface
    ↓ projection（另带 accepted / durable 水位）
RuntimeSessionSnapshot
    ↓ fixed renderer adapter
SessionRecord / Context / Usage
```

必须保持以下边界：

- Journal 不能保存 renderer 专用组件状态；
- Context assembly 不拥有另一份可变 conversation；
- renderer 不直接读取 Journal 文件，只通过 typed IPC 请求 Runtime snapshot 或事件投影；
- diagnostics 和 live progress 不是持久恢复事实，不能反向覆盖 Journal；
- Compaction 通过 `surface/replaced` 事务替换有效 Surface 区域，不改写已有历史行。

## Context、Usage 与 Trajectory

当前 Context 面板没有独立持久化文件。实时内容来自 `context.engine` 内存实例的只读投影；历史请求与趋势来自派生查询读模型。总数与分类来自会话投影 `contextEstimate`，它只从 Journal 折叠（[请求记录规范](agent-plugin-runtime/agent-spec-request-record.md)）。具体读取与同步路径见 [front-Context面板规范](frontend/front-Context面板规范.md) §6。各分类的来源：

- `request/system-prompt` 的 `sections`、`modelFacts` -> System Prompt、Rules、Skills；
- `request/tools` -> Tool Definitions；
- 对话事件（surface append） -> Conversation；
- 压缩替换 `surface/replaced` -> Summarized Conversation，并减去事件里记的被替换估算。

用量与成本依据来自 Journal 中主请求、重试、辅助请求及相应终态。服务端 [stats-read-model](../../packages/stats/stats-read-model/src/plugin.ts) 注册 `usage.getActivity`，[活动查询](../../packages/stats/stats-read-model/src/usage-activity-query.ts)按条件生成 `UsageActivitySnapshot`。桌面端消费查询结果。兼容的 `UsageStatisticsSnapshot` 和查询索引均为派生视图。

分析观测页面及专用 Analysis / Trace IPC 已于 2026-09-06 退役。Trajectory 继续从 Journal 派生运行轨迹；当前没有独立 Trace JSONL、summary sidecar 或 retention worker。Journal 仍是聊天恢复、Context、Usage 和 Trajectory 的事实来源。

## Artifact

会话内容由两条路径管理。Host 上传的附件保存在 `<dataRoot>/host-uploads/`。随同正文备份每份 `state.json` 和目录下的 `unsettled.json`。确认、保留及过期条件见[存储设计](core-data-storage-design.md)第 2 节。下文的制品存储及分叉规则针对另一条路径。

```text
<dataRoot>/artifacts/<artifactId>
<dataRoot>/artifacts/<artifactId>.json
```

元数据记录 `sessionId`、`callId`、`pluginId`、`toolId`、MIME、大小与 SHA-256。Desktop 与 Node store 在返回引用前 fsync 正文、元数据及目录；日志中的引用不等于正文已经包含在 JSONL 导出中。读取时必须：

1. 校验 artifact ID；
2. 验证实际路径没有逃出 store root；
3. 校验 owner session；
4. 重新计算大小和 SHA-256；
5. 只通过 Host API 返回 bytes 或安全预览。

Agent 的本地文件回读由 Host `resolveForSession` 校验后提供精确路径；`read_file` / `grep` 可读取本会话 artifact，写入工具不获得例外。大 Bash 输出不自动全文展开，图片只在 Provider 请求边界读取；完整契约见[工具输出与引用](tool-system/agent-tool-output-references.md)。

CLI ephemeral run 使用系统临时目录中的一次性 artifact store，并在退出时删除。Journal 只保存 artifact reference，不保存 Base64、Authorization header、远程签名 URL 或不受控绝对路径。

## Fork 与恢复

`forkMainSession()` 让 Session Store 在指定 `boundarySeq` 创建新 Header 与事件种子，并记录 lineage。新 Session 获得独立 writer lease 和后续事件序列。

Session Store 仅复制分叉前缀中可转移的类型化制品引用。带 `imageHistory` 的本机会话图片及同 ID 的引用被排除，相关结果的 renderer 字段置空，见[分叉与资源归属](../learnings/2026-07/session-fork-is-a-structured-snapshot.md)。相同旧 ID 只复制一次；事件 data、surface 及请求快照中的结构化引用同步替换，普通文本不做 ID 字符串替换。复制时继续校验父会话归属和内容完整性。新会话目录独占创建，复制或 Journal 写入失败时清理本次副本与目录，不触碰既有会话。Host 未提供制品复制能力时，需要复制制品的 fork 明确失败，纯文本 fork 仍可用。旧版本已经生成的失效 fork 不自动迁移。

恢复分两类：

- **运行中断恢复**：为未完成 request、tool、step 和 turn 追加 `aborted`、`outcome-unknown` 与 recovery transaction；
- **torn-tail repair**：仅对“前缀合法、最后一行撕裂”的 Journal 执行。修复前把原文件按 digest 复制到 `recovery/`，再原子替换新 Journal。

中间坏行、未知 required codec、身份冲突或不满足 invariant 的 Session 不得静默修复为可写状态。

## 设置与凭据

- 服务侧由 `packages/settings/settings/src/store.ts` 管理设置和密钥。`commitDomain` 在同一队列校验版本，一次发布配置、密钥引用和版本。
- 桌面主进程在 `apps/desktop/src/main/client-settings.ts` 保存客户端字段。界面读取合并视图。混合保存时，服务成功后本地写入仍可能失败。
- 渲染进程可临时处理用户输入的新密钥。查询已保存的模型和订阅设置时，只返回配置状态、公开字段与脱敏错误，不回传密钥。独立服务从设置插件取模型凭据。详见[启动与密钥](架构优化/服务边界-V1-03-启动退出和密钥.md)。

### 设置中心 v4 的持久化边界（已确认，P0–P5 已实现）

设置中心重构采用“UI 统一、存储所有权分层”的方案：

- 设置按字段归属分别写入主目录的 `service-settings.json` 和桌面端目录的 `client-settings.json`。界面沿用 `general`、`models`、`tools`、`media`、`skills`、`subagents` 和 `activity.usage` 等逻辑 namespace。
- `models` 的 `connections`、`definitions` 和 `installed` 使用稳定 ID，任务默认只保存稳定的 `modelKey` / binding 引用，不通过展示名称关联。
- `general.personalization` 保存 `displayName` 和 `responseStyle`。系统提示词设置读写 `<dataRoot>/AGENTS.md`，见[目录布局](core-directory-layout.md)第 7 节。身份偏好不能覆盖系统约束、项目指令和权限规则。
- 主题、字体、字号等首屏 Client UI 偏好第一阶段继续保存在 renderer `localStorage`，不进入 Runtime 设置 namespace。
- `activity.usage` 仅保存[用量页面偏好](model-context/agent-token-usage-and-context-state.md)。Token、成本、请求状态和运行轨迹由会话事实派生。
- 当前 `cache/usage-read-model.sqlite` 是可删除、可重建的查询缓存，放在主目录的 `cache/` 下。查询时检查来源水位并按游标追赶；实时事件不强制更新 SQLite，它不参与 Agent 执行或恢复。
- Renderer 通过 typed IPC 提交 namespace partial patch。主进程按字段归属区分服务和客户端的写入，两边分别校验版本。
- 设置属于主目录（`<dataRoot>`）全局作用域，不跟随 workspace root；未来若需要项目级设置，另行定义显式 scope 和迁移规则。

## 日志

- `pnpm dev:log` 写 `logs/dev-YYYYMMDD-HHMMSS.log` 并更新 `logs/latest-dev.log`。只清理同名格式且超过 48 小时的开发日志，保留桌面主进程及其他日志。
- 安装态 main 日志写桌面端目录的 `logs/desktop-v2.log`，启动时超过 5 MB 就滚动成 `.log.1`，最多占两份；
- 主窗口页面的报错由主进程写进同一份 `desktop-v2.log`：error 级的控制台输出（渲染出错、没接住的异常和 Promise 拒绝都在这一级）和渲染进程退出。写之前脱敏、截断并限量，条目和限额见 [稳定性与可运维性](../RELIABILITY.md)「本地排障入口」；
- 每个会话的命令日志跟着会话走，在 `sessions/<id>/bash-log/`；
- 本地更新 helper 写桌面端目录的 `tmp/local-update/status.json` 与 `update.log`；
- 日志、Session、Projection 和诊断都不得包含 provider key、Authorization、Cookie、长 Base64 或未经脱敏的外部错误正文。

日志是排障证据，不是 Session 恢复事实。清理日志不得改变 Session；清理 Journal、artifact 或凭据属于不同的数据操作，必须分别授权。

## 代码事实入口

- `packages/session/session-persistence/src/session.ts`：Session 业务 handle、flush 与 close；
- `packages/session/session-persistence/src/recovery.ts`：语义中断恢复；`packages/session/session-persistence-jsonl/src/repair.ts`：物理 torn-tail repair；
- `packages/session/session-persistence-jsonl/src/writer-lease.ts`：单 writer lease；
- `packages/core/runtime/src/session/session-controller.ts`：Host-facing Session 操作；
- `packages/core/runtime/src/projection/durable-session.ts`：durable snapshot；
- `apps/desktop/src/main/app-paths.ts`：Desktop 主目录 / 桌面端目录 / 日志 / tmp 根；
- `packages/core/runtime/src/projection/durable-session.ts`：Host durable facts、Surface、工具和 request context 派生；`packages/client/client/src/sessions/`：Client Chat、Trajectory、Tool Card 与 usage selectors；
- `packages/host/agent-host/src/node-ports/artifact-store.ts` 校验会话归属和内容完整性，保存文件名和媒体类型。

## 可重建的会话浏览缓存

已打开的会话按 Journal 范围取窗口。投影缓存根据后端、修订号、codec 和投影版本决定能否复用，支持增量刷新。缓存预算及回退条件见[会话存储规范](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)第 5 节。`flush` 不触发冷缓存重建，SQLite 查询索引另走 Worker 的有界读取。

JSONL Provider 的 `JsonlEventHistory` 用可重建的内存字节位置索引回读已释放的正文。恢复不依赖旧磁盘偏移缓存或 `projection-checkpoint.json`。
