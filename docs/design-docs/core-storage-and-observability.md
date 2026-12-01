# 存储与可观测性边界

> 当前 v2 实现事实。旧 `sessions/`、可变 conversation 文件、独立 Context state 文件和 Trace sidecar 属于 v1，不是当前持久化契约。

Runtime 公共契约见 [`agent-plugin-runtime/`](agent-plugin-runtime/README.md)，Session schema 见 [`agent-spec-session-format-v1.md`](agent-plugin-runtime/agent-spec-session-format-v1.md)。

整体结构及读写流程见[数据存储结构与职责](core-data-storage-design.md)；模块 API、默认预算与已知限制见该文第 11–14 节。本文维护物理布局、Host 配置和观测边界。

## 目录位置

ActSpace 的数据分在两个目录：**主目录**（默认 `~/.actspace/`，所有平台相同，用 `ACTSPACE_HOME` 或命令行 `--data-dir` 覆盖）放全部产品数据，桌面端、命令行、本机 Host 共用；**桌面端目录**（Electron 的 `userData`，macOS 是 `~/Library/Application Support/ActSpace/`，用 `ACTSPACE_DESKTOP_DATA_DIR` 覆盖）只放这台电脑上桌面外壳自己的东西。哪样东西放哪、规则文件和 skill 怎么找、开发版怎么隔离，只在[目录布局设计](core-directory-layout.md)里写一遍，本文不重复目录表。旧变量 `ACTSPACE_DATA_DIR`、`ACTSPACE_HARNESS_HOME` 不再支持，设置了会报错。

本文里的 `<dataRoot>` 指一个 Runtime 持久化用的根目录：桌面端和命令行传的是主目录，远程 Host 传的是它配置里的 `dataRoot`。Runtime 写的子目录有 `sessions/`、`artifacts/`、`cache/`、`tmp/` 和 `harness/`（自写插件的仓库、批准记录、构建产物、统计）；设置、密钥、工作区列表和主 Agent 提示词文件也在主目录。

日志根目录分两种情况：

- 在仓库开发态启动时写入仓库 `logs/`；
- 安装态或无法定位仓库时写入桌面端目录的 `logs/`，`desktop-v2.log` 超过 5 MB 时滚动成 `desktop-v2.log.1`。

用户 workspace 与 `dataRoot` 是不同概念。`ACTSPACE_WORKSPACE_ROOT`、识别到的仓库根或 Host 默认目录决定文件工具 workspace；不得把主目录或桌面端目录当作代码 workspace。

## 存储接口与当前 JSONL 实现

Session 业务依赖 `@actspace/session-storage` 的 provider/handle 契约；创建、读写、列表、恢复、fork 和投影缓存经同一后端。JSONL 的目录、writer lease、fsync 和物理修复归 `@actspace/session-persistence-jsonl`。独立内存实现验证契约可替换；SQLite/MySQL 作为 Session 事实存储后端尚未实现。当前 `<dataRoot>/cache/usage-read-model.sqlite` 仅为 Usage/历史查询派生索引，通过 Provider 的有界事件读取同步，不能据此推导为已支持 SQLite Session 后端；详见[数据存储结构与职责](core-data-storage-design.md)第 15 节。详见[存储规范](agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。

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

- `journal.jsonl` 是已记录 Session 事件的恢复事实源，包含 Header 与 append-only Event Envelope；引用的 artifact 正文和应用配置等有各自存储，不能仅凭日志恢复整个应用的全部数据；
- `artifacts/` 是 Session persistence 预留的受管目录，不代表所有 concrete tool artifact 当前都物理存放在这里；
- `recovery/` 保存 torn-tail repair 前的 forensic 副本和失效 writer lock；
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

Usage 和成本来自 Session Journal 的 request / assistant terminal usage facts。Desktop fixed-renderer projection 额外从 `request/header`、`request/context`、`assistant/message`、`step/end`、`llm/retry`、`tool/call` 和 Tool terminal 事件重建 `UsageActivitySnapshot`，按真实 request / tool invocation 输出稳定 activity ID、状态、延迟、重试链和成本依据。`UsageStatisticsSnapshot` 继续作为旧 UI/调用方的兼容适配器，不能成为第二份事实账本。

分析观测页面及专用 Analysis / Trace IPC 已于 2026-09-06 退役。Trajectory 继续从 Journal 派生运行轨迹；当前没有独立 Trace JSONL、summary sidecar 或 retention worker。Journal 仍是聊天恢复、Context、Usage 和 Trajectory 的事实来源。

## Artifact

Artifact 的语义所有权属于 Session / Tool call，但当前 Desktop 与 persistent CLI 的 concrete store 使用：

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

Fork 不是复制一个 v1 会话目录。当前 Profile 的 App Bundle Service `forkMainSession()` 通过 Session Store 在指定 `boundarySeq` 创建新 Header 与事件种子，并记录 lineage；新 Session 获得独立 writer lease 和后续事件序列。

Desktop fork 会将该前缀实际引用的附件与工具制品复制为子会话独立拥有的新制品。相同旧 ID 只复制一次；事件 data、surface 及请求快照中的结构化引用同步替换，普通文本不做 ID 字符串替换。复制时继续校验父会话归属和内容完整性。新会话目录独占创建，复制或 Journal 写入失败时清理本次副本与目录，不触碰既有会话。Host 未提供制品复制能力时，带制品的 fork 明确失败，纯文本 fork 仍可用。旧版本已经生成的失效 fork 不自动迁移。

恢复分两类：

- **运行中断恢复**：为未完成 request、tool、step 和 turn 追加 `aborted`、`outcome-unknown` 与 recovery transaction；
- **torn-tail repair**：仅对“前缀合法、最后一行撕裂”的 Journal 执行。修复前把原文件按 digest 复制到 `recovery/`，再原子替换新 Journal。

中间坏行、未知 required codec、身份冲突或不满足 invariant 的 Session 不得静默修复为可写状态。

## 设置与凭据

- `settings.json`：main-owned 非敏感设置。P0 后物理写入 `version: 4` 逻辑 namespace，包括 provider/connection、模型选择、Prompt 路径、工具开关和快捷键；v1/v2/v3 只作为迁移输入并保留备份，具体结构见 `packages/util/shared/src/settings.ts` 的 `SettingsV4`；
- `secrets.json` v2：main-only 明文凭据，文件权限收紧为 `0600`，位于主目录；工具沙箱和评估沙箱的拒读名单包含它（路径由沙箱端口按 `dataRoot` 算出），见[沙箱设计](execution-safety/agent-沙箱设计.md)；
- renderer 只接收 `hasApiKey`、连接状态、模型目录和脱敏错误；
- Desktop provider key 不从仓库 `.env` 读取；CLI 才读取启动进程显式提供的环境变量。

旧 `secrets.json` v1 只允许在 main 内完成全量解密校验后原子迁移。迁移失败时必须保留原文件并禁止用空状态覆盖。

Main 侧实现位于 `apps/desktop/src/main/settings/`。`settings-service.ts` 只是再导出原有对外 API 的入口，调用方都从这里 import。

- **`store.ts`**：`SettingsStore` 持有内存状态，负责：
  - 读写 `settings.json` / `secrets.json`；
  - legacy 凭据解密；
  - 写入失败时的回滚（`restoreFilesBestEffort`）；
  - 串行 mutation 队列；
  - v4 变更通知。
  这些只在 store 一处。
- **`facades/`**：业务操作，都是以 store 为第一个参数的函数，分 `providers`、`custom-connections`、`media`、`search`、`general` 五组。`service.ts` 的 `SettingsService` 持有 store，公开方法只转调这些函数。
- **纯函数模块**：`migrations.ts`（v1–v3 → v4，冻结）、`defaults.ts`、`sanitize.ts`、`custom-connection.ts`、`secrets-file.ts`、`atomic-io.ts`、`system-prompt-file.ts`。
- **`env.ts`**：把搜索 key 和工具偏好写进 `process.env` 的唯一位置，见技术债「main / 子进程环境（C1）」。

依赖方向是 service → facades → store → 纯函数，store 不反向依赖 facade。

### 设置中心 v4 的持久化边界（已确认，P0–P5 已实现）

设置中心重构采用“UI 统一、存储所有权分层”的方案：

- `settings.json` 仍是单个物理文件，但内部按 `general`、`models`、`tools`、`media`、`skills`、`subagents` 和 `activity.usage` 划分逻辑 namespace；不因为页面分组而拆出多个配置文件。
- `models` 的 `connections`、`definitions` 和 `installed` 使用稳定 ID，任务默认只保存稳定的 `modelKey` / binding 引用，不通过展示名称关联。
- `general.personalization` 保存 `displayName` 和 `responseStyle`；System Prompt 正文继续保存在 `<dataRoot>/prompts/main-agent.md`（`agent.systemPromptPath` 每次加载按当前主目录重算，不用文件里存的旧值），身份偏好不能覆盖系统约束、项目指令或安全策略。
- 主题、字体、字号等首屏 Client UI 偏好第一阶段继续保存在 renderer `localStorage`，不进入 Runtime 设置 namespace。
- `activity.usage` 只保存 Usage 页面筛选和展示偏好，例如时间范围、状态、模型筛选、明细开关和当前 Tab；Token、成本、请求状态和运行轨迹 仍以 Session Journal 为事实来源。
- 当前 `cache/usage-read-model.sqlite` 是可删除、可重建的查询缓存，放在主目录的 `cache/` 下。查询时检查来源水位并按游标追赶；实时事件不强制更新 SQLite，它不参与 Agent 执行或恢复。
- Renderer 通过 typed IPC 提交 namespace partial patch；Main 校验、合并并原子写入。第一阶段只需要 root revision 和现有 mutation queue，namespace revision、外部编辑热加载和插件自定义 schema 暂缓到确有多写入方需求时再引入。
- 设置属于主目录（`<dataRoot>`）全局作用域，不跟随 workspace root；未来若需要项目级设置，另行定义显式 scope 和迁移规则。

## 日志

- `pnpm dev:log` 写 `logs/dev-*.log` 并更新 `logs/latest-dev.log`；
- 安装态 main 日志写桌面端目录的 `logs/desktop-v2.log`，启动时超过 5 MB 就滚动成 `.log.1`，最多占两份；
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
- `apps/desktop/src/main/runtime-v2/artifact-store.ts`：Desktop artifact integrity 与 owner 校验。

## 可重建的会话浏览缓存

当前 projection-cache 从 storage 读取完整快照，按后端 identity、会话 revision、codec 和投影版本失效；最多保留 3 项及 16 MiB 序列化估算。当前不读取旧 `projection-checkpoint.json`，也没有新增持久化检查点文件。与此不同，JSONL Provider 的 `JsonlEventHistory` 现在持有可重建的内存字节位置索引，用于 Journal 已释放正文的范围回读；它不是旧的磁盘 byte-offset cache。

已打开会话的聊天窗口通过 Journal 读指定范围；未打开会话的冷缓存仍 inspect 全量快照后截取窗口。SQLite 索引另走 Worker 的有界读取。`flush` 不再触发冷缓存重建。旧缓存文件不参与读取或恢复，本轮不删除用户目录中的旧文件。
