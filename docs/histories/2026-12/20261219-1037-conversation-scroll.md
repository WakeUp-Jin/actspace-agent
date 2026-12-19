## [2026-12-19 10:37] | Task: 修复桌面会话滚动时正文跳动并减少导航开销

### 🤖 Execution Context

- **Agent ID** Codex
- **Base Model** GPT-6
- **Runtime** Codex CLI

### 📥 User Query

> 修复 ActSpace 桌面会话区滚动时的轻微卡顿，保留之前的性能优化，隔离正在进行的提示词缓存修复。

### 🛠 Changes Overview

**Scope** `@actspace/desktop` 会话区、侧边对话共享的提问条、回归测试与前端规范。

- 抽出 `useConversationScroll`。离底阅读时开启原生滚动锚定，保留贴底跟随、前插历史的位置恢复和屏外延迟排版。
- 提问条和导航共用已挂载元素。连续滚动从上一次位置查相邻轮次，远跳二分定位，隐藏导航时跳过其测量。导航切换只通知新旧两个刻度。
- 补上 1,000 与 10,000 轮的位置读取、刻度通知计数测试，覆盖上滚暂停、回底跟随与补页恢复。在 Chrome 中增加逐步滚动回归。

### 🧠 Design Intent (Why)

屏外轮次先占 240px，进入排版范围后按内容修正。旧版禁用了滚动锚定，实测一轮高度修正约 78px 时，50px 的滚动会让正文移动约 128px。由浏览器保持阅读位置可以继续按需排版，不增加轮询、滚动动画或逐轮高度缓存。

### 验证

- 在同一台机器用 Chrome 打开基线 `fed17078e` 和修复版的 `?mock=long-session`。窗口 1400×812，分别用 40 轮及临时扩展至 400 轮的数据，从底部以 1,800px/s 上下各滚 3,500px。对照时分别采集元素位置读取和 JS 分配、浏览器滚动事件、独立的线程耗时。
- 400 轮下，一次往返读取用户轮次位置从 93,402 次降至 1,166 次，全量查询轮次节点从 223 次降至 0 次。40 轮修复版读取 1,160 次。400 轮 JS 累计分配采样估算由 478.9 MiB 降至 10.4 MiB，包含已回收对象，不能当作常驻内存。开启跟踪时两版各记录 234 条 ScrollJankV4 事件，标为卡顿的分别为 1 条和 0 条，单次结果不能保证零掉帧。
- 独立 Electron 窗口通过 Playwright 驱动 40 轮模拟会话。上滚 30 步再下滚 30 步，每步 50px，往返后距底 0.5px。吸顶提问随阅读位置变化，点击第 20 轮后高亮切换，回底恢复第 40 轮并隐藏按钮。
- Chrome 逐步滚动回归通过。桌面单测 3,937 项通过、7 项跳过，类型检查、lint、高频路径、规模覆盖、前端 token、主题、桥接和文档检查通过。
- 关闭分配采样和帧跟踪的独立对照中，400 轮往返距底从 856px 降至 4px。累计排版耗时由 48ms 升至 120ms，渲染主线程总耗时从 1.288s 降至 0.961s。滚动结束后主动回收垃圾，JS 堆分别为 98.88 和 97.32 MiB。单机开发模式结果只用于同条件比较。

### Unverified & Leftovers（未验证与遗留）

原生 Computer Use 连接超时。上述界面验证均为自动化，未覆盖真实触控板惯性、真实会话补页及模型持续输出时的人手滚动体验。后两项的跟随和位置恢复逻辑有单测覆盖。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/ConversationView.tsx`、`ConversationTurnRail.tsx`
- `apps/desktop/src/renderer/components/conversation/` 下的滚动、导航、轮次视图与提问条
- `apps/desktop/src/renderer/components/right-panel/side-chat/SideChatView.tsx`
- `apps/desktop/src/renderer/test/` 下的会话测试、`apps/desktop/scripts/test-conversation-scroll.mjs`、`apps/desktop/package.json`
- `docs/design-docs/frontend/front-轮尾与导航规范.md`、`docs/FRONTEND_VERIFICATION.md`
