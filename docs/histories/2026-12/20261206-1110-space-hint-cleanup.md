## [2026-12-06 11:10] | Task: Space 小字清理、名册入口图标、右栏顺序

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`（实现：Opus 子智能体）
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 左栏「Agent 名册」前面的叠头像和别的入口风格对不上，换一个好看的图标（选了 Ghost）。右栏顺序改成先成员、再任务，库在动态前面。看板底部「想加活，对协调 Agent 说 / 去说」去掉。Space 和设置里小字太多，清掉。这种 bug 只修这一回，设计规范里有问题要改。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（renderer）、`packages/im/im-webhook`、前端和多智能体协作设计文档

**Key Actions:**

- **名册入口**（`bab92f1f`）：两个叠着的头像换成 lucide `Ghost`，和新建会话、扩展等入口同一套；数量不变。
- **右栏顺序**（`1854176b`）：固定标签改成 成员 · 看板 · 库 · 动态，打开 Space 和关掉会话标签后都停在「成员」；去掉看板底部「去说」，`focusCoordinator` 和只为它存在的 `composerFocus` 一起删掉。「看板」不改名。
- **小字清理**（`b1387a7c` 和本次补的一个提交）：按 `space-hint-cleanup-demo.html` 的红绿清单，删掉 Space 设置、订阅、新建 Space / 说明 / 加成员 / 成员设置 / 留下它 / 新建 Agent 弹窗、名册、新建会话页、右栏「+」启动页、设置 › 渠道里的说明小字，以及「+ 留下」按钮上的说明 tooltip。数据、警示、删掉会选错的那几句保留。
- **根因**（`4ab7d771`）：文案规范 §2 早有「说明文字默认不写」，但 Space 区域规范把提示句写进了文案表、开头写着「执行者照着做」，前端 README 也没给 Space 指路，规则没拦住。补 §2 第 8 条（五类一律不写）和第 9 条（区域规范、设计文档、demo 同样受管，冲突以 §2 为准）；README 路由表加 Space 一行；设计文档索引加一条；Space 界面规范「约定」里加一句。

### 🧠 Design Intent (Why)

同类返工已经三轮（设置页改版、1104 批量修复、Space 第一版）。只删字不改规则会第四次再长出来，所以这次把「规范里写了」从保留理由里拿掉，并点名五类最常见的说明句。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没在 Electron 里看；desktop vitest 全量、typecheck、token 和文档检查通过。
- **遗留**：demo 文件 `space-hint-cleanup-demo.html`、`roster-entry-icon-demo.html` 待用户看过实机后删除。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/{sidebar/RosterEntry,space/**,settings/channels/**,RightPanelLauncherList}`、`packages/im/im-webhook/src/service.ts`
- `docs/design-docs/frontend/{front-文案与状态表达规范,README,front-左侧会话栏规范}.md`、`docs/design-docs/index.md`
- `docs/design-docs/多智能体协作/{front-space-V1-界面规范,front-space-工作台设计,front-space-V1-接口与界面清单,agent-space-V1-07-渠道}.md`
