# 前端验证约定

`actspace` 是桌面端应用，不能把浏览器里的 `http://127.0.0.1:5173/` 等同于完整产品。浏览器只加载 renderer；完整桌面端还包含 Electron main、preload、IPC，以及主进程拉起的本机服务（会话、模型请求、工具和持久化都在服务里）。本文定义前端改动的验收方式。

## 默认原则

- 前端改动必须在计划和收尾中写清验证方式；工程验证优先用仓库命令，不只靠人工目测。
- 样式与组件打磨优先用浏览器 renderer（快速检查 CSS、布局、HMR、空态和不依赖 IPC 的交互）。
- 真实桌面链路必须在 Electron 窗口验证，它是完成流程的最终验收，不是每次样式微调的首选。
- 有 Computer Use 的 Agent，完成重要 UI 修改后在收尾阶段查看真实 Electron 窗口；没有的，说明限制，并让用户提供截图或启动日志。

## 验证分层

### 1. 工程验证

`pnpm typecheck` 确认类型和 workspace 包边界，`pnpm build` 确认 Vite renderer 与 Electron main/preload 都能构建。哪类改动要跑哪条，以「默认验收矩阵」为准；只改了局部包可以用更小的命令，收尾说明里写清原因。

相关自动检查：

| 命令 | 检查什么 |
| --- | --- |
| `pnpm check:ipc-channels` | IPC channel 以契约为准 |
| `pnpm check:renderer-bridge` | renderer 只经 `api/<域>` 访问 bridge |
| `pnpm check:frontend-tokens`、`pnpm check:frontend-theme` | 设计 token 与主题色约束 |
| `pnpm check:startup-budget --renderer --web` | 桌面渲染端和 Web 的首屏 JS、CSS 不超过登记的上限，该懒加载的页面没进首屏，登记过的库没被打进两份；自己把两端构建到临时目录再量，要先 `pnpm build:deps` |

`check:renderer-bridge`、`check:ipc-channels`、启动预算及这些脚本自己的测试已包含在 `pnpm test`；`check:frontend-tokens`、`check:frontend-theme` 由 CI 的仓库卫生检查（`scripts/check-repo-hygiene.sh`）运行。

### 2. 浏览器 Renderer 验证

适用：纯 UI 样式、组件布局、普通前端交互、响应式、不依赖真实文件系统和 IPC 的页面状态、视觉密度与组件状态打磨。

启动：`pnpm --filter @actspace/desktop dev:renderer`，地址 `http://127.0.0.1:5173/`（端口被占用时用 `VITE_DEV_PORT=<端口>` 换端口）。开发模式下没有 Electron preload 时，renderer 注入完整的 mock bridge，场景用 `?mock=<场景>` 选择（默认 `empty`）；生产构建没有 bridge 时显示「无法连接桌面服务」致命页。bridge 与 mock 的约定见 [Preload bridge 与 Mock 规范](design-docs/frontend/front-preload-bridge与mock规范.md)。

- 浏览器验证不能用运行时假业务数据证明产品状态；稳定样例数据放在测试、Story 或显式 demo 边界内。
- 不能证明：preload 是否注入、IPC 是否可用、会话是否真实落盘、文件读取 / 附件 / 持久化 / 恢复是否正常。
- [mock 规范](design-docs/frontend/front-preload-bridge与mock规范.md)区分 `invoke`、`send`、事件与本地调用。只有未实现的 `invoke`（含默认参数版本）会拒绝。记录报错时先查默认实现和场景覆盖。默认 Git 环境返回 `not_repository`，因此「新建工作树」被禁用。`sessions.create` 有实现但忽略 `runLocation`，真实创建与 Git 写操作需单独验收。

#### 浏览器 mock 场景

场景表、操控电脑模拟页的走查路线和轨迹页 fixture 在 [mock 目录的 README](../apps/desktop/src/renderer/mock/README.md)。验收哪个界面就读哪个场景的那一行：它写了种子数据、适合验什么、不覆盖什么。

#### 组件级回归与预览页

- 组件预览页在 `apps/desktop/src/renderer/test/fixtures/*-preview.html`（开发服务器直接打开，`?theme=dark` 切深色），只调用组件，不走 IPC；它们是代表场景，不能签收产品入口。
- 真实 Chromium 布局回归：`pnpm --filter @actspace/desktop test:composer-palette-layout`（Composer `+` 面板）、`test:file-grant-scope-layout`（文件授权范围弹层，长路径必须换行保留完整路径与读写权限）、`test:member-settings-layout`（成员设置弹窗配置区，长文件名和长插件名必须在值列里折行、不撑出弹窗，标签单行且两行的值对齐，折行后的 chip 随文字变高；以及成员头部工作目录在 600/480/1200/360px 与浅深主题下的短路径、默认工作区、连续空格、目录分段和长路径换行（连续双空格使用更长的匿名多层中文路径，确保跨平台在 600/480/360px 都确实需要换行，并逐字核对双空格与末级目录）：完整文本、真实 Selection 与隔离无头浏览器剪贴板逐字一致，优先在 `/` 和反斜线目录边界折行、放得下的末级短名保持整段、超长连续目录名段内断行兜底，末级完整可见、不裁切、不横向溢出不重叠，加载时工作树路径优先且不把 Space 公共根当成实际目录，加载或读取失败且无明确成员目录时隐藏工作目录（Space 无 workDir 也不提前显示「默认工作区」），Space 缺目录不覆盖会话真实根，服务器无目录仍隐藏，图标与单行标签对齐、续行对齐路径开头，360px 本机路径自然独占行，按独立同行可用空间与路径列 96px 首选换行宽度验证临界两侧（剩余 95px 时独占一行并按整行宽度收缩、97px 时同行），滚动槽等效容器的 336/340/354px 长路径局部无横溢，480px 组件和带滚动槽的 491px 容器中短路径及默认文案与模型同行，400px 时短路径与「工作目录」标签同行，并覆盖「设置」「留下」弹窗开关）、`test:space-panel-tab-layout`（Space 右栏标签：固定 320/390/480/530/640px 与浅深主题、看板蓝点有无分别断言产品约束——320px 必有溢出菜单且紧凑 4px，390/480/530/640px 无溢出菜单、六标题/蓝点/16×16 关闭按钮完整可见可命中且 `scrollLeft=0`，390px 紧凑 4px、480/530/640px 常规 6px；只有实际临界宽度由实测文字宽度、16×16 关闭按钮/蓝点与滚动视口外壳几何推导，按 Chromium 整数 scrollWidth 取整后计入 1px 容差，覆盖溢出边界和紧凑/常规切换边界 ±1；另按实测几何构造 320px 标题部分/完全裁切且关闭叉几何可见的滚动位置验证不误关与滚回恢复；真实 Tab/Shift+Tab 聚焦先滚入整项，悬停/键盘/点击与右侧「+」/折叠按钮稳定；另查普通右栏不受影响）。它们不读应用数据、不调用 Provider，也不代替 Electron 的真实授权与入口验收。
- 长会话滚动回归：`pnpm --filter @actspace/desktop test:conversation-scroll`，在 `?mock=long-session` 里查滚动位移、入场动画有没有残留、滚动锚定、分批挂回与收回、贴底跟随、选中文字时不收回、切会话回来逐帧贴底。
- 小控件的边界回归：`pnpm --filter @actspace/desktop test:control-bounds`，查模型菜单 Options 面板不出窗口、侧栏工作区行折叠按钮和会话行的可点区域、`Switch` 关闭态描边的对比度。

具体断言在 `apps/desktop/scripts/` 下对应的脚本里。

- 给 `?mock=` 场景写这类脚本时注意两点。浏览器 mock 每开一个新的浏览器上下文都会弹出插件提示（约 12 秒后自己消失），它压在输入框工具行上面，要点输入框附近的控件就先把它关掉（「关闭插件提示」按钮）。`elementFromPoint(x, y)` 在 Chrome 里判断的是左上角在 (x, y) 的那 1×1 像素有没有碰到元素，带小数的坐标会把元素上边、左边外侧不到 1px 的地方也算成点中，Playwright 用小数坐标点击时也一样：探测边缘的断言要留出 1px 的余量。
- 上面六个脚本每个代码 PR 都在 CI 的「桌面端浏览器回归」里跑（见 [CI/CD](CICD.md)）。本地跑只要求本机装有 Chrome。改到会话滚动、Composer `+` 面板、文件授权范围弹层、模型菜单、侧栏工作区行、侧栏会话行、`Switch`、成员设置弹窗的配置区或 Space 右栏标签时，可以先在本地跑对应的那一个，不用等 CI。

#### 截图比对与可访问性检查

两个脚本开同一批 mock 场景（`apps/desktop/scripts/browser-scenes.mjs` 的 `SCENES`），浅色、深色各一遍，每个代码 PR 都在 CI 的「桌面端截图比对与可访问性」里跑（见 [CI/CD](CICD.md)）。

| 场景 | 打开的是 | 窗口 |
| --- | --- | --- |
| `empty` | `?mock=empty`：空态、Composer、侧栏 | 1280×800 |
| `long-session` | `?mock=long-session`：长会话的底部，含代码块 | 1280×800 |
| `long-session-480` | 同上，窄窗 | 480×800 |
| `approval-pending` | `?mock=approval-pending`：高风险命令的审批卡 | 1280×800 |
| `turn-deliverables` | `?mock=turn-deliverables`：轮尾改动卡、交付卡、用量 | 1280×800 |
| `sidebar` | `?mock=sidebar`：三个工作区、置顶、「展开其余」 | 1280×800 |
| `settings` | `?mock=empty` 里点「设置」：设置 › 通用 | 1280×800 |

- **截图比对**：`pnpm --filter @actspace/desktop test:visual` 把每个场景截一张图，和 `apps/desktop/scripts/visual-baseline/<场景>-<主题>.png` 逐像素比，差一个像素就失败。布局回归查的是量得出来的数，这里查的是「看起来变没变」：颜色、间距、字重、图标。不一样的图写到 `apps/desktop/tmp/visual/`：`*.actual.png` 是画出来的样子，`*.expected.png` 是基线，`*.diff.png` 用红色标出变了的像素。
- 能逐像素比，是因为三样东西定死了。浏览器是 `playwright-core` 这个版本配套的 Chromium，不是系统的 Chrome；第一次跑之前先装：`pnpm --filter @actspace/desktop exec playwright-core install chromium-headless-shell`（下载约 140 MB，装在用户目录的缓存里）。字体是随开发依赖带的思源黑体和 JetBrains Mono：应用不打包字体，平时用系统字体，所以图里的字形和用户看到的不是同一套，比的是它变没变。时间是固定的，「3 小时前」这类文字不随运行的时刻变。
- 改了界面、图不一样是预期的：先看 `tmp/visual/` 里的图，确认每一处变化都是想要的，再跑 `test:visual --update` 换掉基线，和代码改动一起提交。PR 的 Files changed 里能并排看到换掉的每一张图。
- `long-session` 的两张图对视口上方的内容也敏感：截的是长会话的底部，最后一轮提问卡片下面两个圆角的抗锯齿和卡片在滚动层里的纵坐标有关。上方挂载的轮数或高度变了，即使视口里的画面没变，这两张也会差十几个像素、颜色差 1–2 级。只有这两张不一样、差异图里只有这两个圆角时，换基线即可。
- 基线只认 Linux x64。macOS 和 Windows 上同一个浏览器画字的方式不同，脚本会直接退出并给出做法：推到 PR 上让 CI 比，不一样时 CI 把它画的图放进 artifact `visual-diff`（留 14 天），下载后用 `test:visual --accept <目录>` 收成基线。
- **可访问性**：`pnpm --filter @actspace/desktop test:a11y` 在每个场景上跑 axe-core（默认规则集：WCAG A / AA 加最佳实践），查文字对比度、角色和 ARIA 属性配不配、可访问名称、地标和标题结构。存量问题按「规则 › 场景-主题 › 元素数」记在仓库根的 `scripts/a11y-baseline.json`，数只许减：多出一处就失败并列出这条规则在这个场景里的全部元素，少了提示收紧（`test:a11y --update`）。它是守卫数据，调大会被 `pnpm check:guard-data` 拦下。
- 两个脚本后面都可以跟场景名，只跑这几个：`test:visual settings sidebar`。
- 场景只收静止的界面。有流式回放（`streaming`、`thinking`、`side-chat`，以及 `markdown` 默认打开的那一条）或定时推送（`space`）的场景不收：脚本靠「隔 150ms 连着两张截图一样」判断画面停下来了，流式输出中途停顿一下就会被当成停了，截到哪一帧不一定。新加场景：在 `SCENES` 里写清等到哪块内容出现，跑两个脚本的 `--update`，并更新上表。每张基线 40–110 KB；改到侧栏、标题栏、输入框这类每个场景都有的部分时 14 张会一起换，所以一个场景要能守住别的场景守不住的界面才加。
- 它们证明不了的：截图只有这几个静止的状态，悬停、按下、弹层打开、动画中途都不在里面；字体不是用户机器上的那一套，中英文混排的实际观感要在 Electron 里看。axe 只看那一刻的 DOM 和样式，焦点顺序、键盘能不能走通、读屏实际读出什么查不到，这几项仍按「默认验收矩阵」手动走查。

### 3. Electron 真实验证

适用：一轮前端改动完成后的最终桌面验收；窗口行为、preload 注入、IPC、本地持久化、session 恢复、文件系统能力，以及任何涉及 `window.actspace` 的真实能力。

```sh
pnpm dev
```

- 启动器先完成依赖与这一次的 Electron main/preload 构建，成功后才启动 watch、renderer 和 Electron。构建失败会停止启动，磁盘上旧的 `dist-electron` 不能替代这道构建屏障；请从 `pnpm dev` / `pnpm dev:log` 启动，不直接运行内部的 `dev:electron:run`。
- 修复 Runtime 内置行为包后，单独构建该 package 不足以验证 Desktop：执行实现会被打入 `packages/core/runtime/dist/default-harness/`。若用隔离验收启动器直接运行已构建入口，先重建 Runtime Harness（`pnpm --filter @actspace/runtime build`），确认制品包含这次改动再重启；只检查源文件或依赖包 `dist` 不能证明运行中的 Harness 已更新。
- macOS 开发启动在系统临时目录缓存这个工作树专属的开发 runtime。以启动日志 `[dev-runtime]` 的 `appName`（优先）或 `appId` 定位应用，避免误选其他工作树的 Electron。应用身份与数据隔离是两件事，多个工作树可共用同一开发数据目录。
- 启动时检查 `[dev-runtime] home …, desktop data …`。默认主目录是 `~/.actspace-dev/`，桌面数据目录名是 `ActSpace Dev`。开发版不带正式版的服务设置、密钥、身份和会话，首次启动复制什么、有什么坑见[目录布局](design-docs/core-directory-layout.md)第 9 节。要隔离就用 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR` 指定路径，并核对实际内容。
- 缓存复用前会检查文件结构、资源大小、可执行权限、framework 符号链接与 Info.plist 身份，缺失或损坏时输出 `rebuilding cached Electron` 并重建；这不是签名或字节哈希验证，也不会清理会话、设置或 Chromium 缓存。可用 `node scripts/run-electron-dev.mjs --prepare-only` 单独验证，回归测试 `node --test scripts/test/electron-runtime-integrity.test.mjs`（macOS）。
- 开发启动默认不弹独立 DevTools 窗口（避免抢走 Computer Use 焦点）；需要时 `ACTSPACE_OPEN_DEVTOOLS=1 pnpm dev:log`。

需要确认：窗口弹出、renderer 正常加载而不是空白页、`window.actspace` 注入后能加载 bootstrap state、首次启动能创建或恢复会话、本地数据目录正常初始化。有 Computer Use 的 Agent 从 `[dev-runtime]` 读取 `appName` / `appId`，直接观察并截图；没有的，说明无法观察桌面窗口，请用户提供 Electron 窗口截图、`pnpm dev` 终端日志，必要时提供 `sessions/<sessionId>/journal.jsonl` 的脱敏摘要（不要发完整 Journal、凭据或含敏感工具输出的原始文件）。

## 默认验收矩阵

| 改动类型 | 必须验证 | 推荐补充 |
| --- | --- | --- |
| 样式、布局、组件展示 | `pnpm typecheck`、浏览器 renderer 截图、截图比对（基线变了要一起提交）与 `test:a11y` | 完成阶段再看 Electron 窗口 |
| Composer、弹窗、菜单等交互 | `pnpm typecheck`、浏览器 renderer 交互 | Electron 窗口交互 |
| IPC、preload、session、本地文件 | `pnpm typecheck`、`pnpm build`、Electron 真实验证 | Computer Use 操作或用户截图 |
| 构建脚本、workspace、Electron 配置 | `pnpm typecheck`、`pnpm build`、`pnpm dev` | 检查 `dist-electron/main/index.js` 是否生成 |
| 设计文档或图片更新 | 文档链接检查 | 对照设计图人工确认 |

以下场景只能或必须在 Electron 下验：流式中刷新窗口恢复、中文输入法（必须真机）、外链点击不导航主窗口（系统浏览器是否打开需真机）、退出后无残留子进程、真实 Host 的文件读取与产物下载、新建工作树（Git / 无提交 / 非 Git）、侧边对话的上下文继承、初始模式和工具范围、重启恢复（非 Chat 且有工作区时切 Plan，核对 `todo_write` 可用及工作区写入受限，见[侧边对话](design-docs/collaboration/side-chat-design.md)）。浅色 / 深色与 480px 窄窗、键盘走查（`+` 面板、运行位置菜单、设置对话框）在浏览器 mock 与 Electron 各看一遍。

## Web 客户端验证边界

Desktop 的 `?mock=` 不覆盖 Web 的实际连接、认证、重连、队列或浏览器下载。工程检查运行 `pnpm --filter @actspace/web test` 和 `pnpm --filter @actspace/web build`。真实路线需隔离 Host 和有效模型配置。

- 分别核对默认 WS 和显式 TLS 的地址、允许来源与连接反馈，见[Web 客户端规范](design-docs/frontend/front-web-pwa客户端规范.md)。
- 停止或失败后分别检查有积压、无积压的暂停队列。前者新消息排队并等待显式继续，后者满足空闲条件时新提交可自动解除暂停。核对断线禁用、重连、刷新后恢复入口与提交去重。
- 390px 窗口下分别核对浅深主题的审批触控目标至少 44px。iPhone、Tailscale 与 PWA 安装需在对应环境单独验证。

### Web 手机端回归清单

配两台有模型的独立 Host 和一台无模型的 Host，用临时浏览器配置和空工作区。每个编号单独记录通过、失败或未覆盖，注明浏览器、视口、Host 类型及证据。连接码和设备凭据不能放进报告。涉及权限提升的操作限于隔离会话，完成后恢复默认权限。

| 场景 | 验收点 |
| --- | --- |
| 连接 | 1.1 首次连接页与未加密提示。1.2 无效格式。1.3 错一位的配对码。1.4 不可达地址。1.5 正确配对后显示服务器名和已连接状态。 |
| 多台服务器 | 2.1 手填添加第二台。2.2 无模型时有提示、无输入框。2.3 切换面板列出三台、选中标记和添加入口。2.4 切换后列表和新指令草稿各自独立。 |
| 会话 | 3.1 新建、思考、工具调用和正文实时出现。3.2 完成后过程可展开、回复仍可见。3.3 返回列表确认状态。 |
| 输入与设置 | 4.1 手机回车换行与增高。4.2 停止、失败、暂停、刷新及继续。4.3 排队、撤回，延迟回执不清新草稿。4.4 切模型和权限后分别刷新回读，操作见下文。 |
| 当前会话审批 | 5.1 来源、命令和按钮。5.2 允许一次，显示结果并继续。5.3 拒绝后提示和焦点回到输入框。 |
| 其他会话审批 | 6.1 同一台的其他会话弹出面板。6.2 下滑或点遮罩收起，列表仍提示。6.3 跨服务器来源和数量。6.4 去会话。6.5 多项排队，关闭一次收起整批。新审批到达后核对顺序与数量。上一项回执前禁用操作，显示结果后才切换。 |
| 连接恢复 | 7.1 停掉一台，其他连接正常。7.2 重启自动恢复。7.3 撤销测试设备后有提示，重新配对可用。 |
| 设置 | 8.1 改名同步到列表、胶囊及审批。8.2 移除先取消再确认，返回一次回列表。8.3 浅色、深色、跟随系统分别刷新保持。 |
| 网页环境 | 9.1 普通 HTTP 不注册 Service Worker，安全上下文验证首次安装不刷新、离线页面和确认更新。9.2 CSP 允许所用的 WebSocket 连接。9.3 各页无横向溢出、无玻璃模糊。 |
| 视觉 | 10.1 深色留存连接、列表、会话、审批卡、审批面板、服务器切换及设置七屏，另存宽屏两栏。 |

**4.4 的回归路线**

用当前构建的 Host，选另一个模型并切回跟随服务器。权限从自动切到替我审批，选择完全权限先取消再确认，最后恢复自动。每次确认后刷新，检查菜单选中项、模型和会话隔离。取消不发请求，拒绝修改时保留原值。再点触发按钮、点外部、按 Esc 均应收起菜单。在横屏和模拟键盘压缩后的短视口分别输入一行和六行文字，检查菜单首尾选项及确认按钮都能触达。

核对 `sessions.update` 的权限补丁只有 `permissionMode`，无 `expectedRevision`。运行 `node --test scripts/test/host-process.test.mjs` 补验真实 Host 的拒绝、写入与重启回读。

## 可复现的桌面布局检查

[desktop-layout.mjs](../scripts/acceptance/desktop-layout.mjs) 是可选的布局回归：浅色、深色各跑 5 档渲染比例和 480 到 1440px 的 11 档宽度，查左上角按钮尺寸、标签组不侵入按钮区、整页没有横向溢出、设置页选中项完整可见，并模拟另外两个平台的 `navigator.platform` 比较留白。它只访问回环地址的模拟页面。

先用空闲的 `VITE_DEV_PORT` 启动 `pnpm --filter @actspace/desktop dev:renderer`，再在另一个终端用同一个端口运行脚本。脚本用本机 Chrome，并要能解析到 `playwright-core`，用 desktop 开发依赖里那份即可：`NODE_PATH=apps/desktop/node_modules node scripts/acceptance/desktop-layout.mjs`。设 `ACTSPACE_LAYOUT_REPORT=<目录>` 留截图。

设备像素比只改变渲染密度。Electron 页面缩放、Windows 系统 DPI、跨显示器拖动、原生标题栏和中文输入法须单独记录。视觉对照使用同一版本、主题、字号、场景和逻辑尺寸，按区域层级、控件命中与交互结果判断，系统字体栅格和原生标题栏允许随平台不同。

## 计划与收尾写法

计划阶段写明：这次改动属于哪一类；用浏览器 renderer 还是 Electron；是否需要用户截图或 Computer Use。收尾阶段写明：实际运行过的命令；是否看过浏览器或 Electron 窗口；没能验证的部分和原因。例如：

```text
已运行 pnpm typecheck 和 pnpm build。
本次只改 Composer 样式，使用浏览器 renderer 验证布局；未涉及 preload、IPC 和本地持久化。
```

```text
已运行 pnpm typecheck、pnpm build 和 pnpm dev。
本次涉及 preload 与 session 恢复，需要 Electron 窗口验证；当前环境没有 Computer Use，因此需要用户提供窗口截图和终端日志。
```
