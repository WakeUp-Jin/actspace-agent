## [2026-12-25 22:15] | Task: 运行中的过程行限量，Space 输入区不再每帧重渲染

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent 主会话，未派子智能体`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor Cloud Agent（Linux VM）`

### 📥 User Query

> Space 里几个成员同时跑很重的命令时页面卡。后台占用再大，界面也要流畅。

### 🛠 Changes Overview

**Scope:** `apps/desktop` renderer、`scripts`、`docs`

**Key Actions:**

- **过程行限量**：`ToolActivityGroup` 运行中超过 15 行时只挂最近 10 行，更早的、已经有结果的行收进「更早的 N 步」，点开才挂上。等审批和还在跑的行不收（`settledPrefixLength`）。主会话、侧边对话、Space 共用这个组件，行为一致。
- **Space 输入区**：`SpaceDock` 改成只拿流式时不变的几项（记录、是否在跑、用户发过的话），会话快照只订阅模式和权限两项，并包上 `memo`。成员输出时输入区不再每帧重渲染。
- **守卫**：登记 `running-process-rows-bounded`、`space-dock-not-per-frame`。
- **文档**：中间消息区规范补上过程行限量的规则。

### 🧠 Design Intent (Why)

之前的实测里，成员工作时对话区有 3654 个节点，结束后 1145 个，多出来的是运行中那一轮平铺的过程行。成员一轮调几十上百次工具很常见，切到这样的标签要把它们全挂上一遍，之后每一帧的排版也跟着行数涨。限量之后挂载的行数和调用次数无关（40 次和 400 次都是 10 行）。

输入区那一项是数出来的：30 帧流式更新，输入区渲染 30 次，改后 0 次。原因有两个，父组件把每帧都换的 `transcript` 整个传了下去；输入区还订阅了整份会话投影，而会话每来一条实时事件 cell 都会换。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：没有在浏览器或 Electron 里看过「更早的 N 步」这一行的实际样子（它复用 `Worked for` 那一行的样式），也没有量切标签的毫秒数。建议在真实 Space 里找一个步骤多的成员看一眼，并对比切标签的手感。
- **未验证**：截图比对没有跑。收录的场景都是静止界面，没有运行中的轮，基线不应该变。
- **遗留**：切标签时整份重读会话没有改。每次切标签都会向本机服务整份重读一次会话，读回来即使没有新内容也会换掉 cell、触发一次整段重渲染。要省掉得改 `@actspace/client` 的 `applyEnvelope`，Web 端也走这段，没有真机数据前不动。登记在性能任务表 L5。
- **遗留**：Space 对话只挂末尾一段没有做。本机服务一页只给 20 轮，成员会话一次派活是一轮，实际攒不到很多轮。仍在性能任务表 L4。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/messages/ToolActivityGroup.tsx`
- `apps/desktop/src/renderer/components/conversation/{TurnView.tsx,render-message.tsx,turns.ts}`
- `apps/desktop/src/renderer/components/space/session/{SpaceDock.tsx,SpaceSessionView.tsx}`
- `apps/desktop/src/renderer/test/{tool-activity-group,space-dock-render-count,space-dock-permission,space-coordinator-followup}.test.tsx`
- `scripts/perf-guards.json`
- `docs/design-docs/frontend/front-中间消息区规范.md`、`docs/exec-plans/`、`docs/releases/feature-release-notes.md`
