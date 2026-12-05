## [2026-12-05 20:35] | Task: Space 中栏消息流收敛

### 🤖 Execution Context

- **Agent ID**: `space-stream`
- **Base Model**: `Claude Opus 5.5`（编排；P1、P3 由 Sonnet 子智能体做，P2 由 Opus 子智能体做）
- **Runtime**: `Claude Code`；验收 Codex（GPT-6.1）

### 📥 User Query

> Space 中栏同一件事出现好几次：派活一张卡、自动发的信又一张卡；成员标签开头是一段 `<agent_message` 原文，又有开始分隔行和结果卡。按 demo「最终版」收敛：只有用户输入和要操作的卡（留下、订阅提议）用卡片，别人发来的话一行展开。不要气泡。

### 🛠 Changes Overview

**Scope:** `@actspace/shared`、`@actspace/space`、`@actspace/tool-space`、`@actspace/client`、桌面端渲染层、Space 设计文档。

**Key Actions:**

- **流水带任务号**（cae2dbdd）：`SpaceMessageIndexEntry` 加 `taskId`，`assign_task` 发的信带上；客户端认通知种类 `space`，被读到的 Space 消息投影成后台通知，不再画成用户输入。
- **看板**（99a49ce1）：任务展开去掉灰底框，要求和进展平铺在标题下。
- **消息流**（f7ac7431）：派活行（合并派活和那封信）、发出的信行、输入行（做完一轮、来信、外部消息，回复状态行在下面）、成员标签「任务」卡；去掉提醒卡、处理过的留下 / 提议卡、成员标签的看板进展行；删掉 `DispatchCard`、`MailCard`、`ResultCard`、`ExternalCard`、`StartDivider`。Space 通知在 Space 标签里不画，在外面画成「X 发来消息」一行。
- **验收修复**：动态点会展开的行时滚不到视口外（7ce8d139，滚动帧不随高亮清除而取消；2c806c60，`useStickToBottom` 加 `release()`，贴底时先放开跟随）；定时消息发信人露 `schedule`（a67d8e1c 处理缺名字，7d24bb38 处理名字就是来源 id，动态「A → B」一起改）。

### 🧠 Design Intent (Why)

一个标签里一件事只出现一次。派活和它自动发的信是同一件事；成员醒来那一轮的原文和任务卡、结果卡重复。旧流水没有 `taskId`，按「任务创建 5 秒内协调 Agent 发给负责人的信」认，认错也只影响显示。

### 验证

- 各包测试和 typecheck、桌面端测试、`check:frontend-tokens`、`check:hot-path-reads`、`check:docs` 通过；合入 main 后本地 `scripts/ci.sh` 和 PR #140 CI 全绿。
- Sonnet 第一轮实机验收：A9 失败后修两次，复验通过。Codex 实机（开发版 Electron + DeepSeek）A1–A12：A8 失败已修，A11 无界面入口；A8 由 Codex 原生 Computer Use 复验通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：A11（Space 外看到「X 发来消息」）界面上没有入口，只在 mock 和单测里覆盖。用户还没亲手在 Electron 里看过。
- **交给用户审的界面点**：
  - 成员工具行 `board_update` 显示长 JSON，像调试输出（通用工具行）。
  - 派活行展开后「去看板」「看往来」字号偏小。
  - 动态「等你决定」提醒行要等 10 分钟才出现（后端阈值）。
  - 协调 Agent 标签里加入卡、派活行按事件时间排在当轮回复之后。
  - 点动态定位到的展开内容，下沿可能被底部状态胶囊压住一点。

### 📁 Files Modified

- `packages/util/shared/src/space/message.ts`、`packages/util/shared/src/session/events.ts`
- `packages/space/space/src/messages.ts`、`packages/space/tool-space/src/tools.ts`
- `packages/client/client/src/sessions/chat.ts`、`packages/client/client/src/live/stream-adapter.ts`
- `apps/desktop/src/renderer/components/space/blocks/`（新增 `DispatchRow`、`SentMailRow`、`InputRow`、`TaskCard`、`stream-row` 等，删除旧卡片）
- `apps/desktop/src/renderer/components/space/model/space-selectors.ts`、`space-notices.ts`
- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`、`space-timeline.ts`
- `apps/desktop/src/renderer/components/space/panel/BoardPanel.tsx`、`FeedRow.tsx`
- `apps/desktop/src/renderer/components/conversation/turns.ts`、`use-stick-to-bottom.ts`
- `apps/desktop/src/renderer/components/messages/BackgroundNoticeRow.tsx`
- `apps/desktop/src/renderer/mock/space-fixture.ts` 及相关测试
- `docs/design-docs/多智能体协作/front-space-消息流收敛.md`、`space-stream-demo.html`、`front-space-V1-界面规范.md`
