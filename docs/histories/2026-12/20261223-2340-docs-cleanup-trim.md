## [2026-12-23 23:40] | Task: 文档修正与精简（PR #260）

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent，单个执行者，没有用子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> 接手 ActSpace 的文档清理，分支「文档清理」。按 `docs/exec-plans/active/docs-cleanup/` 的任务单一个接一个做：每条问题先对照当前源码确认，成立才改；精简时不能丢掉硬约束，拿不准就保留；不改业务代码和测试，不碰 `docs/histories/` 和 `docs/learnings/`；不新建 PR、不强推、不合并。后来追加：剩下的任务全部做完，不用一批一批等。

### 🛠 Changes Overview

**Scope:** `docs/`（不含 `histories/`、`learnings/`）、`AGENTS.md`、`README.md`、`packages/README.md`、`apps/site/DESIGN.md`、`apps/desktop` 和 `apps/web` 的 7 处源码注释

**Key Actions:**

- **按 17 张任务单整理现行文档**：工具与插件规范、事件会话与投影、运行时架构、自进化、前端（聊天、页面与视觉、布局与接入）、Space 后端与前端、架构优化与服务边界、存储、工具系统与模型、安全浏览器与协作、工程规范、待办与技术债、入口索引与官网。独立审核列出的 210 条问题逐条对过源码，成立的改掉，不成立的不改并记下原因。
- **体积**：`docs/` 下非历史、非学习的文档从 185 份 3,368,083 字节减到 176 份 2,790,144 字节（少 17.2%）；对比 `main` 的 3,559,938 字节少 21.6%。每轮必读的 `AGENTS.md`、协作约定、架构总览合计从 25.6KB 减到 16.7KB，`packages/README.md` 改为「改包、加插件前读」。
- **把写错的现状改回来**：普通工具的参数原样进日志，不要用参数传密钥；工具取消时「结果未知」的安全要求保留，并注明代码还没做到；没有生产者的事件不写成现行功能；沙箱只保护可写根这一层 `.git`；「用户的生图请求即授权」；「关闭的插件不建服务、不轮询、不安装、不上报」；Review 范围的固定叫法、统计页 ⓘ 的例外、内置连接名称只读。
- **删除的整份文档**：`agent-spec-tool-name-contract.md`、`agent-spec-tool-runtime-boundary.md`（并入 Tool Runtime ABI）、`agent-target-llm-adapter.md`（并入 LLM Core Pi）、`agent-browser-use-command-implementation.md`、`front-space-工作台设计.md`（并入界面规范）、`服务边界-V2-01-总览.md`、`site-v7/`、`site-v8/`（取舍并入 `apps/site/DESIGN.md`「首页取舍」）、`references/` 下的 MineContext 分析和脚本执行调研。
- **新增的文档**：`front-扩展页规范.md`（从前端布局与接入的几份规范里拆出）、`apps/desktop/src/renderer/mock/README.md`（从前端验证文档移出的 mock 场景表）。
- **技术债表和待办**：技术债表新增「密钥与凭据（优先处理）」（工具参数明文进日志、文件工具能读 `secrets.json`），收进清理中发现的代码问题约 20 行；性能待办去掉测量流水，只留结论和前后数字；`todo.md` 新增「官网」一节。
- **源码**：只改了 7 个文件注释里失效的规范路径和章节号，没有改代码。

### 🧠 Design Intent (Why)

文档里混着过时说法、进度流水和已定案的方案对比，做新功能时读到的内容会误导实现，也占上下文。这次把每份文档收成「现在的规则、原因、坑、入口、已知缺口」，没实现的不写成已实现；规范和代码不一致、又不该由文档任务决定的，写清现状并登记到技术债表，由用户定。

删约束句之前要确认别处主文还有原话。收尾时把整轮被删的约束句（842 行）再过了一遍：先按原话和相近措辞在现行文档里比对，剩下 433 句逐条看，其中约 60 句查了现行文档或源码，没有发现需要补回的。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 技术债表各行「是否已解决」只抽查了约 40 处源码符号，没有逐行核对。
  - `scripts/acceptance/desktop-layout.mjs` 的说明改成用 desktop 自带的 `playwright-core`，只验证了模块解析，脚本没有在带 Chrome 的机器上跑过。
  - 审核条目没有第二人交叉核对；复查被删约束时，每句只看了前 200 个字符。
- **遗留**（都已登记到 `docs/exec-plans/tech-debt-tracker.md`）：
  - 「密钥与凭据（优先处理）」两行；`secrets.json` 要不要列为 `protected` 由用户定。
  - 由用户定的几条：临时会话标记、步数打满后队列暂停、grep 跳过大文件不提示、子 Agent 来信摘要、今后改数据格式要不要做兼容。
  - 多份文档超过任务单的字节目标（技术债表、CICD、前端验证、`packages/README.md` 等），原因是保留了约束和源码入口，没有为凑数字再删。
  - 提交 `1814036c7` 的说明误写成 `x`（任务 10）。按「不强推」的要求没有改写历史。

### 📁 Files Modified

- `docs/design-docs/**`、`docs/*.md`、`docs/coding-standards/**`、`docs/exec-plans/tech-debt-tracker.md`、`docs/exec-plans/perf-backlog.md`、`docs/todo.md`
- `AGENTS.md`、`README.md`、`packages/README.md`、`apps/site/DESIGN.md`
- `apps/desktop/src/renderer/mock/README.md`（新增）
- `apps/desktop/src/renderer/components/markdown-common/{callouts,paths}.ts`、`right-panel/context/context-panel-model.ts`、`apps/web/src/{app/use-wide.ts,sessions/session-row-model.ts,sessions/unread-store.ts,styles/tokens.css}`（只改注释）
- `docs/exec-plans/active/docs-cleanup/`（计划做完后删除）
