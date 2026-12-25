## [2026-12-25 21:00] | Task: 重做 Space 消息流

### 🤖 Execution Context

- **Agent ID**: `主会话分工和检查，sonnet-worker、opus-worker 实现和截图验收`
- **Base Model**: `claude-opus-5-6、Sonnet`
- **Runtime**: `Claude Code`

### 📥 User Query

> Space 对话里后台任务和成员消息割裂，「后台」「无沙箱」图标难看，发出的消息堆在底部，中英文夹杂。先定样式，再重做消息流，设置里可以换详细和简洁。

### 🛠 Changes Overview

**Scope:** `packages/space/tool-space`、`packages/util/shared`、`packages/client/client`、`apps/desktop`、`apps/web`

**Key Actions:**

- **汇报工具**：协调 Agent 用 `report_to_user` 对用户说话，界面按正文显示，其他话算过程；没用时拿这一轮最后一段文字兜底。
- **来往只有两种**：收到 X 的消息、发消息给 X。结果、失败、看板通知、外部消息都并进来，按真实时间排。
- **两档显示**：`general.spaceMessageFlow`，均衡（缺省）和详细。均衡里来往多了收成一行，没发出去的始终露在外面。
- **尾部**：「正在运行」只反映当前标签的 Agent 自己。
- **中文工具行**：桌面端、侧边对话、子 Agent 面板和手机端共用 `tool-words.ts` 一套词，历史会话也显示中文。
- **删除**：旧的来往气泡、派活行、加入卡等组件，连同行上的「看往来」入口。

### 🧠 Design Intent (Why)

旧时间线按整轮的开始时间排，一轮里发出的消息都落到这一轮后面，看不出先后。现在按每条消息的真实时间切开，过程和来往各归其位。流式输出时历史条目沿用原对象，只重画变化的那一轮。

### Unverified & Leftovers（未验证与遗留）

- **验收**：已在 Electron 里用真实模型验过两档、排序、收起、跳转、尾部和重启后一致。模型常在汇报后再用普通文字复述一遍，界面不画复述的那段。
- **未验证**：真实飞书和邮箱、发送失败重发、手机真机。
- **遗留**：窗口窄于约 480px 时，名字很长的行看不到内容预览，要点开看。宣传片里的「工作中」没有改。

### 📁 Files Modified

- `packages/space/tool-space/src/`
- `packages/util/shared/src/tool-words.ts`、`session/tool-preview.ts`、`settings.ts`
- `packages/client/client/src/sessions/`、`live/`
- `apps/desktop/src/renderer/components/space/session/`、`space/blocks/`、`messages/`
- `apps/web/src/pages/session/`
- `docs/design-docs/多智能体协作/front-space-消息流收敛.md`、`docs/design-docs/frontend/front-中间消息区规范.md`
