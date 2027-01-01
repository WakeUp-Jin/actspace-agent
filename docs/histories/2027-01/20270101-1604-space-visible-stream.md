## [2027-01-01 16:04] | Task: 限制后台会话正文推送与 Space 流式刷新

### 🤖 Execution Context

- **Agent ID** Codex
- **Base Model** GPT-6
- **Runtime** Codex CLI，macOS arm64

### 📥 User Query

> 排查桌面端界面与流式输出占用。动画对照与成员切换各做一份独立 HTML。只给正在查看的会话流式显示，减少长会话重复计算。看过演示后，保留流式切换，同步主线去掉额外的运行计时。头像光环保留原速，运行绿点与代码蓝点常亮，审批黄点和正文光标低频闪烁。对照扫光演示后，确认 Space 可见时每秒 24 格，离屏、切换 Agent、最小化或隐藏窗口时暂停。

### 🛠 Changes Overview

- 桌面端分别上报需要跟踪状态的会话和可见的会话。隐藏窗口、展开文档盖住对话或切到其他标签时，主进程跳过后台会话自身的正文和思考增量，保留任务、审批、工具与完成通知。
- 切回时按现有订阅游标重新读取仍在生成的回复，一次显示已有文字。用运行对象和订阅代次防止旧请求覆盖新内容。已结束的回复从会话记录显示。
- 将 Markdown 平滑显示限制在每秒约 30 次更新。Space 让正在追加文字的行单独订阅，换段、显隐变化或历史更新时重新合并。同步更新渲染规范、性能任务表和回归守卫。
- 分别提供本地动画对照和流式切换演示。同步主线后，Space 在当前步骤或折叠摘要上显示扫光，等待模型时仅显示「思考中…」。正文输出时不再额外显示运行计时。
- 同步两个演示与桌面端。Space 的运行绿点和代码块的写入蓝点常亮，普通会话和 Space 的审批黄点、正文光标共用 1.6 秒的两档明暗循环，不改变大小。开启减少动态效果时全部保持常亮。

- 第二轮按确认的顺序做 Electron 同场景采样。正文和思考追加时复用本轮既有工具，只让末行取新内容。Space 标签贴底停稳且视口上方有缓冲时才收回远处的旧行，保护焦点、选区、定位和阅读位置。
- Host 按主题分发事件。后台按连接、订阅代次和运行暂停自己的正文与思考，重连时也放行审批和完成。保留配对转发的代次校验。旧服务在底稿末尾确认游标。分页改为二分定位。切回时只核对返回的事件页，普通 Markdown 块复用有界的语法树缓存。
- 在 `ToolLogShimmer.tsx` 中只观察 Space 当前活动的静态文字框。离屏或窗口隐藏时撤掉两层动画，再次显示时对齐文档时间轴。切走标签沿用已有的卸载逻辑。`WorkbenchLayout.tsx` 在窄窗抽屉打开或文档面板展开到中间栏时暂停扫光。
- `base.css` 的两层位移同步改用 `2s steps(48)`，文字、颜色、遮罩宽度和周期不变。普通会话继续使用原动效。`space-shimmer.test.tsx` 覆盖频率、可见性、清理和面板遮挡，登记守卫 `space-shimmer-visibility`。
- 复核 pi-ai 1.5.0 的工具参数解析。依赖已增量解析，未打补丁。

### 🧠 Design Intent (Why)

对话可见性决定是否需要持续更新正文，运行状态和审批始终需要及时送达。同一段内追加文字时，前面各轮的分组、事件顺序和可再次输入的指令均未变化，可沿用上次结果。

### 验证

- 主进程测试覆盖后台 100 条增量、审批、完成、待合并的尾帧、切回补齐和迟到消息。分别在 10 与 2,000 条历史下追加 30 次，分轮、时间线和输入历史额外调用均为 0，新消息仍触发更新。
- Chrome 自动化覆盖两个独立 HTML 的动画对照、切换、并排、隐藏和完成。开发版 Space 模拟场景增加 70 轮历史，间隔 34 毫秒追加 120 批。每组 3 次，中位数对比旧平滑显示和整页订阅，布局 285 → 147 次，脚本 447 → 353 毫秒，任务耗时 1,132 → 1,037 毫秒。
- 桌面端类型检查、构建与隔离 Electron 启动探针通过。高负载时客户端计时用例和桌面端文件预览用例各出现过一次失败，原门槛下单独复跑通过。
- 同步主线后，用 Chrome 自动化复验 Space 的等待、搜索、读取和执行命令。展开和收起时扫光只出现在一处，系统开启减少动态效果时保留静态文字。在 70 轮历史后追加 120 批内容，切换成员再返回，110 句正文完整。
- 同步后桌面端构建、类型检查、147 项定向测试和性能守卫通过。桌面端全量测试 4,527 项通过，4 项预期失败，7 项跳过，移除远端 Host 后等待侧栏离线标记的 1 项超时。单独复跑该文件 9 项通过。客户端 247 项通过，1 项跳过。
- 动效定稿后，桌面端 210 项定向测试、构建、类型检查、主题、设计 token、性能守卫和文档检查通过。Chrome 自动化复验两个 HTML、Space 折叠与展开、减少动态效果、浅深色窄窗、切换成员和 Markdown 从正文到代码再到定稿的过程。确认黄点不透明度在 100% 和 42% 间切换，绿点和代码蓝点没有动画，定稿后光标和写入提示消失。
- 官网 59 项测试、类型检查、构建、桌面发布记录和首页锚点检查通过。部分标题字形沿用分片回退。

### 第二轮测量

在 macOS 隔离 Electron 窗口中，以 `02dfd4d67` 和本分支的渲染端生产构建加载同一组模拟数据。每版每场景跑三次，交替次序取中位数。每次约 3.6 至 3.8 秒。按进程累计 CPU 时间差计算，100% 等于一个逻辑核。GPU 列表示 GPU 进程占用的 CPU。数值均按修改前 → 修改后排列。

| 场景 | 界面 CPU | GPU 进程 CPU | 主线程任务耗时（毫秒） | 布局次数 |
|---|---|---|---|---|
| 空闲首页 | 2.72% → 3.88% | 3.16% → 5.35% | 30 → 25 | 0 → 0 |
| 运行命令，仅显示状态 | 3.68% → 4.11% | 7.26% → 11.36% | 54 → 29 | 0 → 0 |
| 单路正文 | 31.63% → 27.56% | 15.92% → 15.84% | 858 → 699 | 234 → 112 |
| 模拟五路投递，查看一路 | 30.94% → 30.12% | 15.61% → 15.94% | 829 → 742 | 228 → 116 |
| 80 轮历史和 150 步工具 | 35.59% → 26.05% | 15.33% → 14.68% | 1,027 → 702 | 228 → 113 |

- 流式场景每 34 毫秒到达一批，96 批中有 8 批换行。每次可见内容都含完整的 88 句。五路通过模拟桥在优化前投递五路、优化后投递可见的一路，未启动五个模型。空闲、运行和多路的进程读数波动较大，不能据此推断稳定降幅。
- 额外在同一个运行画面只临时隐藏扫光并停掉它的两层动画，留着审批闪烁。每种状态三次各 3.8 秒，界面 4.52% → 1.93%，GPU 进程 11.40% → 1.76%。据此单独比较了原版、30、24、12 FPS 和离屏暂停。
- Electron 脚本检查了展开和收起后只有一处扫光，切换到前端成员再返回并加载相同历史后，协调会话文本一致。长会话消息区元素中位数 2,382 → 555。贴底显示 18 轮，连续上滚后 38 轮，停下时位置不变，再次贴底后 17 轮，末行可见。
- 10 和 2,000 步后连续追加 30 批，额外工具查询从 300 和 60,000 次都降为 0。1,000 和 10,000 条合成事件的规模测试验证同一行为。后台暂停后 5,000 批文字未转发，另一份可见订阅完整收到。
- 分页、普通 Markdown 重读、相同修订的尾页核对和工具参数实验见[性能任务表](../../exec-plans/perf-backlog.md)。桌面端 85 个文件的 1,118 项定向测试通过，追加的规模、分页中途切走和旧版转发测试也通过。共享库、客户端、连接及 Host 测试通过，Host 有一项跳过。桌面端与服务构建、类型检查和本机启动采样通过，启动预算仅在 Linux 比对。

### Space 运行扫光复测

- 在同一台 Mac 的隔离 Electron 窗口加载修改前后的桌面渲染端构建，使用 `?mock=space&pushes=off&activity=command` 打开「发布验收」，保留审批点闪烁。两版交替各测 5 次，每次 4 秒。界面 CPU 中位数从 3.48% 降至 2.51%，GPU 进程 CPU 从 11.49% 降至 5.93%。两列都是进程 CPU 时间，100% 表示一个逻辑核。采样期间两版布局次数均为零。
- Electron 自动化在补入 30 轮模拟历史后检查展开、折叠、滚出视口、回底和切换成员。可见时只有一处扫光，两层动画同起点，离屏和切走后均为零。直接启动 Electron 复核最小化、还原、隐藏和显示，动画数依次为 0、2、0、2。Playwright 启动的窗口会修改后台节流设置，不能用来判断最小化。
- Chromium 自动化检查等待、搜索、读取、运行命令、键盘展开、减少动态效果和浅深色 480px 窄窗。窄窗左右抽屉打开时撤掉扫光，关闭后恢复。9 个文件 97 项定向测试、桌面端类型检查、构建、lint 及性能守卫通过。

### Unverified & Leftovers（未验证与遗留）

- 本机 `test:a11y` 的普通长会话 480px 浅色和深色场景各有 20 处 Markdown 代码块无法通过键盘聚焦。切回扫光改动前的组件和样式复测，失败节点一致，未修改基线。Linux 截图比对未覆盖。
- Computer Use 子智能体连接浏览器服务失败。扫光交接、上滚回底、成员切换三项均未覆盖 Computer Use，以上结果来自脚本。未在安装包、真实模型多路并发或跨机配对上测量。
- 保留「正在运行」扫光。后台模型、命令和子任务继续执行，仍会占用 CPU 和内存。旧服务或暂停请求失败时主进程继续过滤文字。
- 桌面无障碍检查 14 个场景中 12 个通过，480 像素宽长会话的浅深色各有 20 个代码块不能键盘聚焦，与[技术债表](../../exec-plans/tech-debt-tracker.md)已有记录一致。未修改基线。当前平台不支持 Linux x64 像素比对。

### 📁 Files Modified

- `apps/desktop/src/main/remote-hosts/observations.ts`
- `apps/desktop/src/renderer/components/WorkbenchLayout.tsx`
- `apps/desktop/src/renderer/session/desktop-session-bridge.ts`
- `apps/desktop/src/renderer/session/live-runs/transcript-tail.ts`
- `apps/desktop/src/renderer/components/messages/markdown/smooth-text.ts`
- `apps/desktop/src/renderer/components/space/session/SpaceSessionView.tsx`
- `apps/desktop/src/renderer/components/space/session/SpaceStream.tsx`
- `packages/client/client/src/live/live-run.ts`
- `packages/util/shared/src/desktop-bridge/contract.ts`
- `apps/desktop/src/renderer/styles/base.css`、`markdown.css`
- `apps/desktop/src/renderer/components/space/status/StatusMark.tsx`、`components/messages/markdown/StreamTail.tsx`
- `apps/desktop/src/renderer/components/space/session/use-trim-at-bottom.ts`、`use-timeline-tail.ts`
- `apps/desktop/src/renderer/components/messages/markdown/processor.ts`
- `packages/client/client/src/sessions/session.ts`
- `packages/host/agent-host/src/observation.ts`、`src/plugins/sessions.ts`
- `packages/connections/connections/src/forward.ts`
- `packages/util/shared/src/runtime-v2/live-output.ts`、`src/host-protocol/index.ts`
- `scripts/perf-guards.json`、`scripts/scale-test-coverage.json`
