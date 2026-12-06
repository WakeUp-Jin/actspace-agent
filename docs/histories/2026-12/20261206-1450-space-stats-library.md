## [2026-12-06 14:50] | Task: Space 右栏「统计」标签、「库」改成交付清单

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`（编排；A、B 由 Opus 子智能体实现，验收问题由 Sonnet 修，截图验收由 Sonnet 做）
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> Space 缺一个整体统计：放在右侧边栏，加一个简单标签，不只是 token，还要执行时间、成员和协调 Agent 之间的消息数、派出的任务、子智能体，以及别处看不到或不方便看的数。库原来的设计有问题，不该靠系统提示让 Agent 往里写；Space 已经有工作目录，库应该是整个多智能体系统交付的东西，一行一个文件，交付者放在行尾。

### 🛠 Changes Overview

**Scope:** `packages/stats/stats-read-model`、`packages/space/{space,space-board}`、`packages/util/shared`、`apps/desktop`（main / preload / renderer）、多智能体协作设计文档

**Key Actions:**

- **统计后端**（`8f991090`）：统计库 schema 升到 v19（整库重建），新增每轮记录表，可按 Space 查用量（含成员会话派出的子会话）、轮数、失败轮数、干活时长。
- **库与 Space 后端**（`3b6d9902`）：交付记录 `deliveries.jsonl`（只收 `present` 工具，按调用 + 路径去重，老 Space 首次启动补一次）；读库时合并并检查文件是否还在；按记录校验后再在 Finder 里显示；新建 Space 不再建 `library/`；看板任务记第一次完成时间；消息按方向计数；`spaces.stats` IPC；移出成员保留快照。
- **统计标签**（`5f1c5988`）：右栏第五个固定标签，按 demo 甲分块：总数、按 Agent、消息、看板、工具、模型。
- **库一行一个文件**（`b50186e9`）：32px 一行，行尾「谁 · 时间」，删掉的文件灰掉划线。
- **验收修复**（Sonnet 截图验收后）：
  - `35b8bd38`：设置页放进 Space 导航上下文，归档里的「打开」「取回」可用。
  - `1dbfdd7b`：Agent 详情只留一个「配置」区。
  - `cc286086`：删掉 Webhook 重复提示。
  - `b8876980`：订阅表单点过「保存」才显示红字，保存按钮不再置灰。
  - `5e400bff`：「按 Agent」表头不换行。
  - `dcaffcee`：没有模型数据时不显示「模型」块。
  - `bbca7ff4`：空库只写「库还是空的。」。
  - `9a19c809` 和 `ab0e075b`：模型用可读名；工具按用户要求写原名，如 `read_file`。
- **其他**：`3c811e3c` 把 `SourceIcon.tsx` 里的变量 `brand` 改名，过 `check:frontend-theme`。

### 🧠 Design Intent (Why)

库原来要求 Agent 按系统提示把成果复制进 `library/`，常常漏写，用户验收时就发现「回复里有文件，库里没有」。改成从 `present` 自动记录、只存引用不复制，库就不再依赖 Agent 记得。统计只放别处看不到的 Space 级数据；整体应用统计在「设置 › 使用统计」，单个会话在上下文按钮里。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：
  - desktop vitest 全量通过，space 相关 447 个测试通过。
  - 相关包测试、typecheck、tokens / theme / docs / packages / hot-path 检查通过。
  - Sonnet 在浏览器 mock 下截图验收第 2–8 项，浅色和深色都通过。
- **未验证**：
  - 没在 Electron 里看。
  - 模型可读名没对过真实统计数据（mock 没有可用模型列表，走的是去前缀的兜底）。
- **遗留**：
  - 设置 › 渠道的表单打开就报红，和订阅表单改前一样，这次没动。
  - Webhook「地址」块下两行灰字（「保存后分配。」「只监听本机。外面要调用，需要自己配隧道。」）可再按文案规范 §2 过一遍。

### 📁 Files Modified

- `packages/stats/stats-read-model/**`、`packages/space/{space,space-board}/**`、`packages/util/shared/**`
- `apps/desktop/src/{main,preload}/**`、`apps/desktop/src/renderer/{api,mock,components/space/**,components/settings/**,test/**}`
- `docs/design-docs/多智能体协作/{front-space-统计,front-space-库,front-space-V1-界面规范,README}.md`
