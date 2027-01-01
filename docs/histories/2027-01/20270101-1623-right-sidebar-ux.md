## [2027-01-01 16:23] 桌面端右栏的添加、关闭与键盘操作

### 🤖 Execution Context

- **Agent ID** `Codex`
- **Base Model** `GPT-6`
- **Runtime** `Codex 本地工作树`

### 📥 User Query

> 从 main 建独立工作树，先写计划再并行修复普通会话与 Space 右栏已确认的问题。保留单行标签、MD 文档名称和格式范围。不改其他人负责的关闭按钮间距，不加分隔符或双行布局。

### 🛠 Changes Overview

先按菜单、关闭回退、键盘操作分工，各组补充旧行为的失败用例，再整合验证。三个实现智能体沿用主会话的模型和推理等级。

- 统一空标题「面板」和入口「添加面板」。加号只列未打开的单实例，上下文按当前 Space 和成员判断。没有可添加项时保留可聚焦的加号并解释原因。侧边对话可同时开多条。
- 关闭当前标签优先回到上次查看且仍可见的面板。普通会话跳过隐藏的侧边对话。Space 按空间和成员分开记忆，涵盖常用面板、会话面板和预览。关闭非当前项或取消关闭草稿不改变选择。
- 标签支持左右方向键、Home 和 End。溢出菜单支持上下方向键，选择与关闭可分别用 Enter 和空格执行。关闭后焦点留在可用控件上。菜单收起时避免提示框拦截下一次 Esc。

### 🧠 Design Intent

「添加面板」负责打开内容，「所有标签页」负责在已打开的内容间切换。访问顺序只保留在内存里，关闭某项时移除记录。第一轮保留了共享布局。后续改为每个 Space 保存一份常用布局，切换成员不会重排常用标签或清除后台看板的新变化提示。

### 验证

| 验收点 | 结果 | 方法与范围 |
|---|---|---|
| 普通会话 | 通过 | Playwright 操作隔离 Electron，检查启动页、上下文和 MD 文档去重、关闭改动回到上下文。多开侧边对话由浏览器模拟和 App 集成测试覆盖。 |
| Space 添加 | 通过 | 隔离 Electron 和浏览器模拟验证默认只列上下文、开满禁用、关一项后可添加。 |
| 关闭回退 | 通过 | 隔离 Electron 从看板进入上下文，关闭后返回看板。浏览器模拟验证切换成员。测试覆盖图片预览、文档草稿确认、关闭非当前项、跨 Space 回退和后台蓝点。 |
| 键盘与无障碍树 | 通过 | 隔离 Electron 验证选择、关闭、焦点和方向键。浏览器模拟对加号与溢出菜单做浅深色 axe 检查，并读取 Chromium 无障碍树，七个标签按显示顺序排列。 |
| 窄窗 | 通过 | 480px 模拟视口，隔离 Electron 与浏览器分场景验证两个菜单第一次 Esc 退出菜单，第二次收起右栏。浅深色单行布局用浏览器模拟检查。 |

- `pnpm --filter @actspace/desktop test` 最终 4,501 项通过，4 项预期失败，7 项跳过。过程中图片交付卡片有一次等待超时，单独复测和完整复跑均通过。
- 桌面端 `typecheck` 与 `build:app`、仓库 lint、前端 token、主题、renderer bridge、守卫数据、高频路径、规模测试覆盖和文档检查通过。桌面发布记录检查及官网 59 项测试、类型检查和构建通过。官网字体检查提示部分字形走分片回退。

### 未验证与遗留

- 原生 Computer Use 连接两次超时，以上 Electron 交互使用 Playwright 通过 CDP 执行。未做真实读屏软件和真实模型联调。macOS 未执行仅支持 Linux x64 的像素基线比对。
- 桌面端通用 `test:a11y` 的 14 个场景中，12 个通过。480px 长会话浅深色各有 20 个聊天代码块无法键盘聚焦。在同一环境对改动前的 `1d4e6afa0` 复测，元素与计数一致。已有[技术债表](../../exec-plans/tech-debt-tracker.md)「长会话代码块键盘访问」跟踪，本次未放宽基线。

### 📁 Files Modified

- `apps/desktop/src/renderer/components/RightPanel.tsx`、`WorkbenchLayout.tsx`、`WindowChromeBar.tsx`
- `components/right-panel/` 下的 `AddPanelMenu.tsx`、`RightPanelObjectMenu.tsx`、`RightPanelContext.tsx`、`panel-history.ts`、`RightPanelTabStrip.tsx`
- `components/space/` 下的 `SpaceRightPanel.tsx`、`panel/SpaceObjectMenu.tsx`、`model/view-store.ts`、`model/space-right-panel.ts`
- `apps/desktop/src/renderer/test/` 下的右栏、Space、工作台与渲染隔离测试，`scripts/native-button-baseline.json`
- 右侧面板、工作台、上下文、子 Agent、侧边对话与 Space 规范，`docs/releases/feature-release-notes.md`

### 18:09 追加开发与验收

用户确认在单行右栏里按 Space 记住常用面板，拖动排序，临时访问不改变布局，单击复用只读预览并可双击保留。只在右栏工作树继续实现。

- 六个常用面板按 Space 保存完整顺序和显隐，旧设置作为初始值。隐藏后再显示时恢复原位。拖动和 Alt 加左右方向键都能排序，Esc 取消拖动。
- 状态胶囊、任务跳转和名字菜单可以临时打开已隐藏的成员、看板和指令。临时项显示斜体，双击或选「保留在标签栏」回到常用位置，协调 Agent 与成员间不重复。
- 图片与只读文本按 Space 和成员复用临时标签。双击文件来源或标签可保留，慢请求随后返回不会覆盖新预览。保留的文件只在本次打开中有效。普通会话、MD 草稿与本轮改动沿用各自的规则。
- 补齐示例图片的文件信息，消除浏览器模拟场景刚打开就提示磁盘变化的问题。修正用 Esc 取消后再拖动时被截掉的焦点轮廓。

| 验收点 | 结果 | 场景和证据 |
|---|---|---|
| 1 布局独立 | 通过 | Playwright 在隔离 Electron 创建两个 Space，分别查看布局，再重载验证。Vitest 覆盖旧配置、删除、隐藏与全关。 |
| 2 排序和恢复 | 通过 | Electron 拖动、键盘排序、关闭再添加，浏览器模拟复核 Esc 取消，组件测试覆盖拖到边缘滚动。 |
| 3 临时访问 | 通过 | Electron 从名字菜单重开指令、关闭回看板、右键保留并重载。浏览器模拟点击成员状态，集成测试验证任务跳看板和切换成员。 |
| 4 只读预览 | 通过 | Electron 向输入框派发带三张 PNG 的粘贴事件，实际走导入 IPC，再操作预览替换、双击保留、对照和关闭回看板。浏览器模拟验证交付卡，Vitest 覆盖异步乱序、文本替换、成员隔离、保留和 MD 草稿。未发送消息。 |
| 5 单行与键盘 | 通过 | 浏览器模拟浅深色、480px 窄窗、菜单 Esc 和焦点恢复。临时标签和保留菜单 axe 通过。Electron 验证 Alt 加方向键。 |
| 原生 Computer Use 1 至 5 | 未覆盖 | 指定的 gpt-6.1-sol 两次连接失败，未获取窗口。以上 Electron 和浏览器交互均用 Playwright，未用人工读屏或真实模型。 |
| 桌面通用无障碍 | 失败 | 14 个场景中 12 个通过，480px 长会话浅深色仍各有 20 个聊天代码块无法聚焦，与前一轮的基线复测一致，继续由原有技术债条目跟踪。 |

桌面端全套 Vitest 4,527 项通过、4 项预期失败、7 项跳过。桌面类型检查、构建、仓库 lint、token、主题、renderer bridge、守卫数据、高频路径、规模测试覆盖、发布文案检查和官网 59 项测试通过。部分测试在并发跑多组检查时曾超时，降低并发后组合和完整套件通过，没有改超时或放宽基线。额外的 Biome 格式和导入排序检查仍有提示，未批量格式化已有文件。macOS 未做仅支持 Linux x64 的像素比对。

主要改动在 `space/model/space-panel-layout.ts`、`view-store.ts`、`space-right-panel.ts`、`SpaceRightPanel.tsx`、`SpaceObjectMenu.tsx`、`StatusPills.tsx`、`RightPanelTabStrip.tsx`、`use-tab-reorder.ts`、`RightPanelContext.tsx`、`files/file-click.ts`、文件和附件点击入口、对应测试和规范。可复建验收产物位于工作树的 `artifacts/space-panel-layout/`，包括 `browser-final.log`、`electron-preview.log`、`all-desktop.log`、`a11y.log` 和关键状态截图。

### 18:49 Space 文件预览的后续操作和同名标签

用户只选了第 2、3 项。处理延迟文件抢占面板和同名文件辨识问题，未调整阅读位置、普通会话交互或流式渲染。

- 预览请求记住发起时的导航状态。改选面板、再次点击当前面板、收起、切换成员或 Space、离开工作台后，原请求不能改变选中项或展开右栏。双击保留的结果可以在原成员后台打开。看板蓝点、后台新增成员标签不影响正常打开。
- 标签、关闭操作和「所有标签页」按当前成员的同名文件加目录，目录相同向上找，无路径或无法区分时使用序号。只剩一个时恢复短名。远端文件用单独的显示路径，避免触发本机文件检查。
- 关键文件包括 `space/model/view-store.ts`、`space/model/space-right-panel.ts`、`space/use-space-shell.tsx`、`space/model/preview-labels.ts`、`space/SpaceRightPanel.tsx`、`right-panel/RightPanelTabStrip.tsx`、`right-panel/RightPanelContext.tsx`、`conversation/use-workspace-file-links.ts`、`hooks/remoteArtifact.ts`，以及 Space 文件、导航、标题测试与相关设计规范和更新日志。

| 验收点 | 结果 | 方式与证据 |
|---|---|---|
| 1 慢文件保持用户后续选择 | 通过 | 在浏览器 Space 模拟场景的「文档整理」点击延迟 2.1 秒的交付卡，分别切看板、再点看板、收起、切成员、切 Space，等返回后核对选择。Vitest 复现切走又切回、进入名册、设置页。见 `browser.log`、`browser-light-board.png`、`browser-light-collapsed.png`。 |
| 2 保留与主动打开 | 通过 | 浏览器双击延迟交付卡后选动态，文件留在后台。Electron 收起后点击附件正常展开。Vitest 覆盖远端读取途中原消息卸载。见 `browser-light-kept.png`、`electron.log`、`desktop.log`。 |
| 3 同名文件与恢复 | 通过 | 浏览器双击初稿再单击定稿，检查两处名称、悬停路径属性、关闭后短名。隔离 Electron 通过粘贴事件和导入 IPC 加入两张同名图片，检查序号和关闭。见 `browser-dark-overflow.png`、`electron-overflow.png`、`electron-short.png`。 |
| 4 单行和键盘 | 通过 | Playwright 在浅深色 Chromium 和 480px 窄窗确认同一行、选择和关闭。浏览器和 Electron 验证左右键和菜单 Esc 回焦。标签栏和溢出菜单的局部 axe 无违规。见 `browser.log`、`browser-light-narrow.png`、`browser-dark-narrow.png`、`electron.log`。 |
| 原生 Computer Use 1 至 4 | 未覆盖 | gpt-6.1-sol 两次连接 Chrome 均返回访问主机不可用。以上界面验证使用 Playwright。 |

本轮记录在工作树的 `artifacts/space-preview-focus/`。回归用例先在修复前复现，标签的失败记录另见 `artifacts/space-panel-layout/labels-red.log`。桌面端全套 4,547 项通过、4 项预期失败、7 项跳过。桌面类型检查、应用构建、lint、token、主题、bridge、高频路径、规模测试和守卫检查均通过。发布文案检查、官网 59 项测试、类型检查、构建和字体检查通过。字体检查提示有 20 个字走备用分片。

未验证与遗留包括真实远端 Host 的慢网络、人工读屏、Linux 像素基线。延迟由浏览器模拟注入，真实 Electron 验证使用隔离数据和本机附件，未发送消息。

### 19:28 Space 右栏的状态定位与返回会话

用户确认按优先级完成四项交互，保留单行标签。执行前写计划，先复现问题，再分工完成关闭提示和其余三项。继续沿用已有工作树，不涉及会话正文渲染。

- `StatusPills` 和 `space-selectors` 的四种成员状态只统计右栏里的成员。协调 Agent 仍有自己的标签，审批托盘沿用原口径。`MembersPanel` 先按展开后的高度定位，避免最末组的首行被截断。重复点击重新计时，手动折叠和离开当前会话都会结束提示。
- `use-space-shell` 把工作台实际布局交给 `SpaceRightPanel`。成员和动态消息跳转在一次状态更新里切会话并收起浮层，避免短暂选中目标成员的看板而误消蓝点。设置和任务保留右栏。
- `view-store` 统一根据当前 Space、对话页、右栏开关和实际面板判断看板是否可见。隐藏的看板不会因收到更新而重新加入布局。
- `RightPanelTabStrip` 的标签和菜单共用 × 的提示与读屏名称。Space 常用项用「隐藏」，临时项用「关闭」。普通会话菜单也展示原有操作的悬停提示，动作保持原样。收紧该文件的原生按钮计数，更新 Space 界面规范、右侧面板规范和发布说明。

以下证据保存在本工作树的 `artifacts/space-member-navigation/`。浏览器和隔离 Electron 的交互均使用 Playwright。修复前的用例和实际短窗问题分别见 `red.log`、`close-red.log`、`expand-red.log` 和 `scroll-red.log`。

| 验收点 | 结果 | 方式与证据 |
|---|---|---|
| 1 状态计数、定位和高亮 | 通过 | 在浅深色示例 Space 中折叠两组，连续点击同一胶囊再切换状态，核对四组数量和提示消退。396px 高视口验证末组首行完整露出和审批托盘，深色开启减少动态效果。隔离 Electron 里新建本地 Agent 加入 Space，点击「1 空闲」定位。见 `scroll.log`、`browser-dark-scroll.png`、`electron-member-lit.png`。 |
| 2 窄窗返回会话 | 通过 | 1480px 并排时点成员和动态消息保留右栏。480px 浮层中查看成员设置、点成员行、看板任务和动态消息，只有进入会话时收起。隔离 Electron 缩到 680px 再点当前成员，露出该会话。见 `browser.log`、`browser-light-task.png`、`electron-member-chat.png`。 |
| 3 看板蓝点 | 通过 | 浏览器示例的定时推送分别在成员页和收起右栏时到达，打开看板核对新通知与蓝点。另用界面状态事件模拟切换成员、关闭回退和收起浮层。Vitest 覆盖设置页、其他 Space 和隐藏看板。见 `push.log`、`push-dot.png`、`push-collapsed.png`、`focused.log`。 |
| 4 标签、菜单和键盘 | 通过 | 隔离 Electron 验证常用看板隐藏和恢复、临时指令和附件关闭。浏览器验证菜单连续悬停、Esc 关闭菜单并回焦、单行布局和标签栏与菜单的局部 axe 检查。见 `electron-final.log`、`browser.log`、`browser-light-menu-hide.png`、`browser-dark-menu-close.png`。 |
| 原生 Computer Use 1 至 4 | 未覆盖 | 指定的 gpt-6.1-sol 访问默认浏览器和内置浏览器时都遇到浏览器访问主机不可用，未能打开页面。 |

桌面端全套 4,556 项通过、4 项预期失败、7 项跳过。类型检查、应用构建、lint、token、主题、bridge、高频路径、规模测试与守卫检查通过。发布说明检查、官网 59 项测试、类型检查、构建和字体检查通过。构建沿用原有大包提示，官网有 20 个字使用备用分片。见 `desktop-final.log`、`build-final.log`、`checks-final.log` 和 `release.log`。

未验证与遗留包括人工读屏、真实远端 Host 的消息推送和 Linux 像素基线。隔离桌面端使用本地测试数据，未发送消息。

### 19:39 提交前同步 main 与复验

变基到 `e2ada7462`，保留上游移除独立 Git Review 的改动、本轮改动快照，以及 Space 标签的间距、裁剪防误触和键盘滚动行为。布局用例按新菜单名称和访问历史核对关闭后的焦点与返回位置。

- `pnpm test:changed` 的 16 个单元通过。变基后桌面端 4,547 项通过、4 项预期失败、7 项跳过。基础 CI、lint、守卫数据检查、发布说明检查、依赖构建、桌面端应用构建和类型检查通过。
- 首次并行构建触发页面重载，打断 640px 浅色用例。构建完成后独立重跑 `test:space-panel-tab-layout`，49 项全部通过。
- 用 Playwright 复验隔离 Electron 中的成员定位、宽窄窗进入会话、常用面板隐藏与恢复、临时访问回退、图片预览替换与保留。日志见本地 `artifacts/right-sidebar-pr/` 下的 `changed.log`、`layout-final.log` 和 `electron.log`。
