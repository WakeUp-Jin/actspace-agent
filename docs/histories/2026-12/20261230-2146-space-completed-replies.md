## [2026-12-30 21:46] | Task: 保留 Space 协调 Agent 在同一轮写完的多段回复

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex CLI

### 📥 User Query

> 协调 Agent 的第一段完整回复被折进了工具和消息列表，收起后只看得到第二段。查明原因并修复。

### 🛠 Changes Overview

**Scope:** shared、client、desktop

- 历史投影从每次模型输出读取结束原因，带调用块的输出按工具调用处理。实时流读到轮内通知时，保留紧邻通知之前的回复。
- 协调 Agent 的多段完整回复各自显示在过程外。工具旁白仍按过程显示，旧汇报工具、成员会话和轮尾操作沿用已有规则。
- 新增历史、实时和消息分组回归测试。按原始样本的结束原因同步旧格式等价性测试的聊天投影期望，未改变原始记录。
- 用原始会话事件回放核对顺序。用模拟数据在隔离 Electron 窗口和浏览器中通过 Playwright 检查展开、收起、切换 Space 后返回，浏览器另覆盖深色主题和窄窗口。

### 🧠 Design Intent (Why)

成员来信可以让协调 Agent 写完答复后在同一轮继续工作。只认轮尾会把先前的答复误判成过程。区分每次模型输出如何结束后，已有会话重新加载即可正确显示，无须改写日志。

### Unverified & Leftovers（未验证与遗留）

Computer Use 连接隔离窗口超时。交互验证使用 Playwright，未在真实用户窗口发送消息或触发新的模型请求。

### 📁 Files Modified

- `packages/util/shared/src/session-selectors.ts`
- `packages/util/shared/src/session/message-block.ts`
- `packages/util/shared/src/session/events.ts`
- `packages/client/client/src/sessions/chat.ts`
- `packages/client/client/src/live/stream-blocks.ts`
- `apps/desktop/src/renderer/components/space/session/space-timeline.ts`
- `apps/desktop/src/renderer/test/space-session-timeline.test.ts`
- `docs/design-docs/多智能体协作/front-space-消息流收敛.md`
