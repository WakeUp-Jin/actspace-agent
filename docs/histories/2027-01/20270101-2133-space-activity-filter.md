## [2027-01-01 21:33] | Task: 在 Space 动态里按成员筛选，最新记录排在顶部

### 🤖 Execution Context

- **Agent ID**: Codex
- **Base Model**: GPT-6
- **Runtime**: Codex CLI、macOS、Electron、Chromium

### 📥 User Query

> 动态很多时，保留按时间排列的列表，最新放在最上面。选头像能看到跟这位成员相关的消息。人多时也要方便找，头像和姓名不要一起占一大块空间。对比原型后选头像栏。

### 🛠 Changes Overview

桌面端 Space 右栏「动态」和对应的界面规范。

- 工具栏固定一行，根据宽度显示头像和「+N」。选中隐藏成员后，头像会替换末尾未选中的人。悬停或键盘聚焦显示姓名，更多成员弹层支持搜索全名。
- 单人看相关的收发和事件，双人只看直接往来。点第三人开始新的单人筛选。点搜索在当前范围查找参与者、正文预览或任务号。
- 只反转动态的事件副本，保持对话方向和现有跳转。向下读更早的记录，历史未读完时条数带加号。查找稀疏结果时，连续自动补页最多 12 次，随后可手动继续。加载失败可重试。
- 新记录到达时保留正在读的行，点新动态提示回到顶部。没有改动存储或消息协议。

### 🧠 Design Intent (Why)

想知道某人跟谁说了什么时，先选人就能缩小范围。保留同一条时间线方便连读上下文。成员再多也只占一行，完整姓名在需要区分同头像成员时出现。

### 验证

仓库类型检查、桌面构建、lint、前端 token、主题、renderer bridge、热路径、规模测试覆盖及文档检查通过。桌面端首次全量测试有一项流式渲染用例超时，在原超时限制下单独复跑和全量复跑均通过。全量复跑 4610 项通过、4 项符合预期失败、7 项跳过。

在隔离数据下验证。下面的「通过」只对应列明的自动化方式，真实应用由 Playwright 驱动。选择器与组件用例见下方文件列表。

| 验收点 | 结果 | 步骤与证据 |
| --- | --- | --- |
| 1. 单行布局和多人选择 | 通过 | 在 Chromium 的 Space 模拟场景中依次切换 6、16、40 人，右栏内容宽 320 和 389 像素。筛选行无横向溢出。320 像素下 6 人全显，40 人显示 4 人和「+36」。在 Electron 中搜索同头像的两个长名字，选中的人进入头像栏。 |
| 2. 单人、双人、清除和标签切换 | 通过 | Electron 中 414 条消息和 39 条加入记录，选择一名成员剩 11 条，再选协调 Agent 后剩 10 条，清除恢复 453 条。关键词搜索命中 1 条。选择器用例覆盖群发排除，视图状态用例覆盖按标签保存条件。 |
| 3. 倒序、分页、空结果与重试 | 通过 | Electron 启动时共享消息已读完，核对 453 个唯一行标识，消息 414 至 1 倒序。Chromium 中模拟从 80 条开始向下加载，最后 453 行。组件用例覆盖未读完不报空、连续 12 页无结果后继续、失败重试。 |
| 4. 阅读位置与行跳转 | 通过 | Chromium 下滚后插入 2 条新记录，原锚点位移 0 像素，点提示回顶。组件用例分别点击消息、任务和通知，校验标签、目标高亮及覆盖布局的收起行为。 |
| 5. 键盘和窄窗 | 通过 | 浅色常规宽度与深色 480 像素窗口分别在 Chromium、Electron 检查。搜索、方向键、回车可选成员，Esc 后面板保留，焦点回到触发按钮。动态面板与成员弹层单独运行 axe 无违规。 |

### Unverified & Leftovers（未验证与遗留）

- **未覆盖**。指定的 gpt-6.1-sol 使用 Computer Use 两次连接该隔离应用均超时，未执行界面操作，以上 1 至 5 项均无 Computer Use 结论。未改用户的原空间。Linux x64 像素基线在本次 macOS 环境未比对。
- **失败**。桌面端 `test:a11y` 的 14 个场景通过 12 个。480 像素长会话浅色和深色场景各有 20 个代码块滚动区域不能聚焦，在未改动的 `eceb4e4bb` 也复现，见[技术债表](../../exec-plans/tech-debt-tracker.md)的「长会话代码块键盘访问」。本次未改长会话或放宽检查。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/space/SpaceRightPanel.tsx`
- `apps/desktop/src/renderer/components/space/model/{space-selectors,view-store}.ts`
- `apps/desktop/src/renderer/components/space/panel/{ActivityPanel,FeedMemberFilter}.tsx`
- `apps/desktop/src/renderer/components/space/panel/{feed-model,use-feed-scroll}.ts`
- `apps/desktop/src/renderer/test/space-panel-activity.test.tsx` 和 `space-panel-selectors.test.ts`
- [Space 界面规范第 10.1 节](../../design-docs/多智能体协作/front-space-V1-界面规范.md#101-动态)
