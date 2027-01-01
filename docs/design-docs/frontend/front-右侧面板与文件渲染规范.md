# 右侧面板与文件渲染规范

这份规范说明当前会话的右栏如何展示面板、切换标签和打开文件。各面板的具体行为见下表。

| 面板 | 规范 |
|---|---|
| 上下文 | [Context 面板规范](front-Context面板规范.md) |
| 子 Agent / 后台任务 / 侧边对话 | [子 Agent、后台任务与侧边对话规范](front-子Agent与后台任务规范.md) |
| 文档（工作区 Markdown 的树、预览、编辑、新鲜度） | [文档面板规范](front-文档面板规范.md)、[Markdown 编辑与渲染规范](front-Markdown编辑与渲染规范.md) |

右侧开关、宽度边界和中间聊天区保护规则见[工作台布局与面板交互规范](front-工作台布局与面板交互规范.md)。Space 标签里右栏是另一套外壳：有自己的一组面板「成员」「看板」「库」「动态」「统计」「指令」（默认打开，按 Space 保存显隐和排序），再加这里的会话面板（上下文、子 Agent、文件），会话面板跟着当前标签的会话走，规则见[多智能体协作界面规范第 10 节](../多智能体协作/front-space-V1-界面规范.md#10-右栏)。全局的文案、状态表达、token 与组件规则见前端必读规范，这里不重复。

代码：`apps/desktop/src/renderer/components/RightPanel.tsx` 与 `components/right-panel/`。

## 1. 交互模型

- 顶部是横向 Tab 条，在 44px chrome 行内垂直居中：Tab 高 30px、字号 `text-act-sm`，标题左侧留白 10px，相邻 Tab 间距 4px。关闭按钮始终占位，悬停才显现，不改变 Tab 宽度；Space 的六个面板标签例外：关闭按钮浮在标签右端。标签条可用宽度不足 390px（约面板宽 473px 以下）时切换紧凑布局：左留白 2px、右留白 20px，关闭按钮贴标签右缘，文字或「看板」蓝点与 16×16 关闭按钮之间留 4px；390px 无论是否带「看板」蓝点都完整显示六个标签（标题、蓝点和 16×16 关闭按钮完整可见可点，初始不横向滚动），不出现溢出菜单；更宽时恢复左 10px / 右 24px、文字和蓝点距关闭按钮 6px（480px 及以上保持常规布局）。悬停、键盘聚焦或离开时文字、按钮和相邻标签都不移动。320px 面板仍出现右侧「所有标签页」溢出下拉；更窄时按实际文字宽度决定：紧凑内容宽超出滚动区超过 1px 才出现下拉，不与「+」和折叠按钮重叠。标题被横向滚动裁掉（包括只剩几像素）时，浮层关闭按钮不显示且不可点击；键盘 Tab / Shift+Tab 聚焦浮动标签文字或关闭按钮时，先把整项滚入可见区（标题完整可读、16×16 关闭按钮同时可达），鼠标操作不触发滚动。普通右栏的非浮层标签不受影响。
- 每个 Tab 对应一个对象实例，不对应固定页面；对象 Tab 用稳定 id 去重（重复打开只聚焦或刷新，不堆叠）。
- 标签和「所有标签页」的 × 使用相同的操作名称和悬停提示。Space 常用面板用「隐藏」，临时打开的面板、会话面板和文件预览用「关闭」。提示出现时，按一次 Esc 可收起菜单并将焦点还给「所有标签页」。
- 点击消息中的文件、链接、图片或 diff 时，在右侧打开对应对象。
- 面板打开后可调宽度，关闭后把宽度归还给中间聊天区；关闭时不保留右侧 rail。
- 没有打开的标签时，左上角显示「面板」，下方列出可添加的面板。
- 一个 Tab 的内容渲染时抛错，内容区显示「面板出错了」、「重试」和收起的「详情」，Tab 条和对话区照常可用；换 Tab 或换会话就重新渲染（[组件规范](front-组件与交互模式规范.md) §1 的 `ErrorBoundary`）。
- Tab 行与隐藏标题栏 chrome 同高，Tab 按钮必须高于 `.chrome-center` 拖拽区接收点击；同时给右上角 PanelRight 按钮预留 padding。
- `<= 600px` 且右侧面板作为全宽覆盖层时，Tab 行左侧避开 macOS 窗口控制与左侧 chrome 入口；中间标题与 Workspace 操作同时退场，不覆盖 Tab 命中区。

### Space 里打开文件

Space 的协调者和成员标签里，点交付卡片、回复里的文件名、读文件行、本轮改动、工具输出图片、图片附件和子 Agent 卡片，都在 Space 右栏打开：

- Markdown 进入「文件」面板并选中该文档，未保存的编辑继续走草稿确认。本轮改动有独立标签。子 Agent 卡片打开「子 Agent」面板。
- 图片和只读文本沿用 VS Code 的预览习惯。单击复用一个斜体临时标签，双击文件或临时标签保留。右键或 Shift + F10 也能选择「保留在标签栏」。下次单击其他文件时，已经保留的标签仍在。关闭预览回到最近查看且仍开着的面板。只读文本的来源和系统默认打开规则保持不变。
- 右栏收起时主动点文件，文件就绪后展开，窄窗口同理。等待读取时另选文件、点击面板、收起右栏、切换成员、切换 Space 或离开工作台，原请求就不能再切换或展开右栏，切回来也一样。成员消息和看板通知不打断读取。
- 双击只发起一次读取。过期的临时预览直接放弃，双击保留的图片与只读文本可以在原成员后台打开，保留现有选中项和临时预览。
- 单行标签和「所有标签页」只在当前成员有同名文件时加目录，例如 `logo.png（初稿）` 与 `logo.png（定稿）`。父目录同名时向上找有区别的目录，仍然无法区分或同名附件没有路径时加序号。关闭到只剩一个时恢复文件名。悬停可看完整文件路径，远端路径只供显示，不参与本机文件操作。
- 按 Space 加成员标签各记一套，预览标签、文档选中项和未保存草稿都不串，也和普通会话的右栏互不相见。
- 找文件按当前标签那条会话：它的执行根（工作树成员是它的工作树）、它的附件、本机还是远端。
- 实现：文件入口通过 `useRightPanel().beginFileOpen` 记录点击顺序与保留意图，普通会话沿用 `openTab`。`components/space/session/SpaceFileScope.tsx` 把右栏、运行目标、当前会话换成这个标签的；每个标签的右栏内容在 `components/space/model/space-right-panel.ts`，不在 React 树里，切标签、离开 Space 都不丢。
- 后台任务、侧边对话在 Space 右栏没有面板，Space 里不打开。

## 2. 面板启动页

没有打开面板时，右栏显示启动页。竖排列表复用 `RightPanelLauncherList`，每行显示图标、名字和一句说明。按钮可读名称只用名字，说明挂在 `aria-describedby` 上。按下表顺序显示当前可用的入口。

| 入口 | 说明 | 行为 | 条件 |
|---|---|---|---|
| 侧边对话 | 另起一条线问，带上目前为止的上下文 | 新开一条侧边对话 | 本地、非工程师、有会话且未使用外部引擎 |
| 子 Agent | 这次对话派出的子智能体，每个做完一件事就结束 | 打开 / 聚焦 `subagents` | `agentPanelsEnabled` 开启，无会话时禁用 |
| 后台任务 | 在后台跑的命令 | 打开 / 聚焦 `background-tasks` | `agentPanelsEnabled` 开启，无会话时禁用 |
| MD 文档 | 工作区里的 Markdown，可预览和编辑 | 打开 / 聚焦 `docs` | 开发类 |
| 上下文 | 上下文用了多少 | 打开 / 聚焦 `context` | 未使用外部引擎 |

- 列表下方是分组「本会话的侧边对话 · 已收起」（没有就不显示）。
- 关闭当前标签时，优先返回最近访问且仍可见的标签，跳过已关闭项、其他主会话的侧边对话和当前模式不可用的面板。没有可用的访问记录时，普通会话先选右邻，再选左邻。全部关闭后显示启动页。
- 关闭其他标签或取消关闭文档时保持当前选择。折叠再展开保留原标签。访问顺序只记在本次打开的窗口里。
- 入口是键盘可达的原生按钮，有 hover、pressed、focus-visible 与 disabled 状态；侧边对话打开失败的原因直接写在说明位。

## 3. Tab 条

Chrome-right 有两个浮层控件（「+」添加面板、PanelRight 折叠），Tab 行右侧必须预留**两个控件**宽度，否则 Tab 会滑到「+」下方造成重叠。

Tab 过多时不加可见滚动条，用三层兜底：

- Tab 保持内容宽度（标题最宽 160px，超出截断），不挤成不可读的窄条。
- 行内可横向滚动但隐藏滚动条（`scrollbar-none`）。切换、新增 Tab、标题更新或可视宽度改变时，将激活 Tab 连同关闭或收起按钮滚入可见区域。
- 溢出时（`ResizeObserver` 检测 `scrollWidth > clientWidth`）右侧出现一个溢出下拉 ⌄（「所有标签页」），列出全部 Tab 供点选与关闭，作为无滚动条时的可达性兜底。

键盘聚焦标签后，左右方向键切换标签，Home 和 End 到首尾。「所有标签页」支持上下方向键和 Home、End。Enter 或空格执行焦点所在的操作，关闭或收起按钮不选中该行。Esc 只关最上层并把焦点还给触发器，窄窗下再按一次才关右栏。

标签和关闭按钮在同一行显示。无障碍树里的 `tablist` 通过 `aria-owns` 按显示顺序关联切换按钮，关闭按钮和溢出入口可单独访问。没有标签时省略空的 `tablist`。「添加面板」和「所有标签页」收起时，焦点回到触发器，避免自动弹出提示拦截下一次 Esc。

激活的 Tab 用 `surface-subtle` 底和 medium 字重，非激活透明、悬停 `hover-overlay`。

## 4. Tab 类型

| kind | 内容 | id |
|---|---|---|
| `docs` | 「MD 文档」面板，单一实例；Markdown 不生成独立文件 Tab | `docs` |
| `image` | 图片渲染 | `file:<相对路径>`（带 host / workspace 时用带命名空间的形式，`workspaceFileTabId`） |
| `text` | 读取失败等说明文字，用 `CodeRenderView` 显示 | 同上 |
| 远端文件预览 | `text` 或 `image`，不带本地 `relativePath` | `remote-file:<sessionId>:<artifactId>` |
| `turnReview` | 轮尾改动卡点开的某一轮改动快照 | `turn-review:<sessionId>:<turnId>` |
| `context` | 上下文面板，标题「上下文」 | `context` |
| `subagents` / `backgroundTasks` / `sideChat` | 见子 Agent 与后台任务规范 | `subagents` / `background-tasks` / `side-chat:<sessionId>` |

## 5. 「+」添加面板菜单

- 「+」在 chrome-right 的 PanelRight 折叠按钮左侧。按第 2 节的顺序，只列出尚未打开的单实例面板。关闭标签后，对应入口重新出现。没有候选时禁用「+」，不弹空菜单。远端会话可以单独开放子 Agent、后台任务，隐藏依赖本机开发环境的 MD 文档。外部引擎隐藏侧边对话和上下文。
- 「+」只在右栏打开时显示。侧边对话可以同时开多条，所以支持此功能时始终保留「新建侧边对话」。切换已打开的内容用标签条，溢出时也可以用「所有标签页」。
- 菜单与折叠按钮同属 chrome-right，`-webkit-app-region: no-drag`。

## 6. 文件渲染与打开

应用内只渲染 **Markdown 和图片**，其余文件交给系统。

| 类型 | 行为 |
|---|---|
| `.md` / `.markdown` | 在「MD 文档」面板里读写 |
| `.png` `.jpg` `.jpeg` `.gif` `.webp` `.svg` | 应用内图片预览，超过 5MB 提示过大 |
| 其他所有文件（含 HTML、代码、CSV、PDF） | 交给系统默认应用；Host 的 `readWorkspaceFile` 只返回 stat（`renderKind: "external"`），不读内容 |

### 6.1 打开路由

所有「点一个本机工作区文件」的入口（交付卡主体、本轮改动的「打开整个文件」、聊天里的文件链接、读文件工具行）都走 `components/files/open-workspace-path.ts`，组件里经 `useOpenWorkspacePath()` 调用：

| 扩展名（大小写不敏感） | 行为 |
|---|---|
| `.md` / `.markdown` | `statFile` 确认文件还在，再打开「MD 文档」Tab 并选中该文件（带行号时一并定位） |
| `.png` `.jpg` `.jpeg` `.gif` `.webp` `.svg` | `readFile` 后打开 `image` Tab |
| 其他 | `workspaces.openFile({ action: "open" })`，即系统默认应用 / 默认浏览器 |

路由的失败结果：工作区里没有这个文件时提示「文件不存在或已被移动。」；外部打开失败时 main 只回 `invalid_target`，路由再 `statFile` 一次区分原因。

聊天里的文件链接和读文件工具行，在工作区里找不到（或会话没有工作区）时，再看当前已加载的会话消息：文件名与某个用户附件完全相同就打开那个附件（§6.3），同名取最近的一个。工作区里有同名文件时总是打开工作区的。

远端 Host 会话不经过这个路由，用 `hooks/remoteArtifact.ts` 的文本 / 图片预览。无协议的安全相对链接与完成态 Write / Edit 的 `outputRelativePath` 走同一路径；`..`、工作区外绝对路径和外部 URL 不进入该路由。

### 6.2 打不开时的兜底

macOS 上 `shell.openPath` 对没有关联应用的文件返回 `Failed to open path`，系统不弹框。main 把它映射为 `no_application`，路由返回 `{ ok: false, reason: "no_app" }`，`OpenFileFallbackProvider`（挂在 `WorkbenchLayout` 内）弹出 `OpenFileFallbackDialog`：

- 标题「没有可以打开「文件名」的应用」。
- 「选择应用打开」：`useFileApplications` 列出关联应用，选中后 `openFile({ action: "open", applicationId })`；列表为空时整块不显示。
- 在系统文件管理器中显示：`openFile({ action: "reveal" })`。
- 一行「推荐安装 VS Code 打开代码文件」加下载链接，只在 `listOpenTools` 明确返回 VS Code `available: false` 时出现。

只在用户点了却打不开的那一刻出现，不在启动时检测软件。调用方拿到 `no_app` 不再提示，只处理 `reason: "error"`。

### 6.3 会话附件

本机会话里，用户消息的文件附件卡片可点，用系统默认应用打开；打不开时弹同一个兜底对话框。图片附件缩略图仍是应用内预览。远端会话、还没落库的刚发出的附件只显示卡片。

- renderer 只传 `sessionId` 和 `artifactId`（`sessions.openAttachment`），不传也拿不到路径。
- 外部应用打开的是副本，不是制品原件（原件是会话记录，一保存就会改坏）。main 每次在系统临时目录建一个独立子目录，以清洗过的原文件名复制一份，权限 `0600`（不可执行）。兜底对话框里的换应用、在文件管理器中显示也各导出一份。

## 7. 文件 Tab 的操作栏与外部打开

有相对路径的本地工作区文件 Tab上方有 Workspace 操作栏（`WorkspaceOperationBar`）：左边面包屑 `<workspace 名> › <相对路径>`（根名弱化、文件名主色），右边「在外部应用中打开」菜单（`OpenInAppMenu`），下方按需挂「已变更」提示条。远端预览和会话制品不提供本机文件操作；读不到文件（不存在或越界）的说明 Tab 也不显示外部打开菜单。本地文件已变更时，提示条自带「重新加载」。Markdown 不在这里，「MD 文档」面板有自己的操作栏。

外部打开的目标是**当前文件**，不是 workspace 根；`relativePath` 越界按 `escapes_root` 拒绝。可用应用由 main 探测和打开，renderer 只传稳定的 tool id 和 workspaceRoot / relativePath，不传命令或应用路径。Windows 通过「文件资源管理器」、Linux 通过「文件管理器」定位文件。两个平台均沿用 finder 工具 ID，main 校验路径后调用 `shell.showItemInFolder`，不会执行目标。macOS 的 main 按下表传递参数。

| 工具 | 传给 `open` 的目标 | 原因 |
|---|---|---|
| VS Code / Cursor | 文件本身 | 编辑器就是用来打开文件的 |
| Finder | `open -R <文件>` | `-a Finder <文件>` 会用默认应用运行这个文件，不是定位它 |
| Terminal / iTerm2 | 文件的**父目录** | 终端只能接目录 |

交互约定：点图标先出菜单、选中应用才真正打开，不做「点图标直接用上次的应用打开」，这一栏图标很小，误触会直接拉起外部程序。选择记在 localStorage，菜单里用「上次」标出。应用图标由 main 从应用包取缩略图（`nativeImage.createThumbnailFromPath`），按应用缓存；取不到时用线性图标。按钮是否出现取决于当前 Tab 是否有可操作的本地路径。浏览器 mock 可模拟菜单交互。顶部 chrome 不再提供 workspace 外部应用入口。

## 8. 代码视图

`CodeRenderView` 是 `text` Tab 的实现，**没有工具栏**，只负责把内容读清楚；文件级动作都在操作栏。

- **行号**：CSS grid 双列，一个逻辑行一个 grid row，折行的续行仍落在同一 row 内、不与行号错位。gutter `select-none` + `aria-hidden`，复制和读屏不带行号；`sticky left-0` + 不透明底色，遇到不可断的超长 token 顶出横向滚动时钉在左边。
- **折行固定开启，不提供开关**：右栏窄，长行横向滚动比折行更难读。实现约束：折行时 grid 必须是 `w-full`，`w-max` 会让代码列等于最长行宽，`pre-wrap` 永远没有折行机会。
- **不做复制和文件内查找**：两者是编辑器动作，要整份内容用「在外部应用中打开」。
- **大文件虚拟化**：超过 4000 行（或 256KB 字符）时走 `VirtualCodeView`，只挂载可见及相邻行；高亮按可见块惰性做（64 行一块）并有界缓存，单块过长时不高亮、按转义纯文本显示；没有后台高亮任务；行组件必须 `memo`。复制按源文本偏移取，不依赖已挂载的 DOM。代价：跨块的多行 token（块注释）会在块边界断开。
- **渲染行数上限 20000**：每个逻辑行是两个 DOM 节点，超出部分不渲染，并在**内容末尾**说明还有多少行未显示，用户滚到底就能看到答案。

## 9. 文件新鲜度

文件 Tab 的内容是打开那一刻的快照，磁盘随后可能被 Agent、外部编辑器或 `git checkout` 改掉。用两级信号，不依赖后台文件监听：

1. **Agent 编辑事件**（主力）：`edit_diff` / `write_diff` 消息块自带 `filePath`，renderer 实时收到，直接标记对应 Tab 过期（`useAgentEditSignals`，按「相等或以 `/<relativePath>` 结尾」匹配绝对与相对路径）。
2. **mtime 重校验**（兜底，O(1)）：只在 Tab 激活、窗口重获焦点（含页面重新可见）、turn 结束三个时机各 `statWorkspaceFile` 一次，**不轮询**（`useFileFreshness`）。

规则：

- 检测到变化只打 stale 标记并显示提示条，内容替换必须由用户点「重新加载」触发；用户可能正在阅读或选中文本，自动抽换比看到旧内容更糟。
- 文件已删除、变为目录或符号链接逃出工作区时，`statFile` 返回的 `not_found`、`not_a_file`、`escapes_root` 也是快照失效信号：显示过期提示并提供重新加载，重读后显示文件不可用说明，不继续把旧正文当作当前文件。
- 检测与重读都使用 Tab 绑定的工作区，不误标另一个工作区的同路径文件。临时 IPC 异常保留快照，等下一次触发重查，不当作文件失效。
- 读盘结果转换只从目标提取 `workspaceRoot` / `hostId`，不展开整个旧 Tab，避免旧正文、渲染类型或截断状态混入新结果。
- mtime 重校验只对本地 Tab 做，远端预览没有本地 `relativePath`，跳过检查。「MD 文档」面板的新鲜度与未保存草稿处理见[文档面板规范](front-文档面板规范.md)。

## 10. IPC 契约与 Host 分工

类型真源 `packages/util/shared/src/ipc/`（`workspace-git.ts`、`workspace-files.ts`、`artifacts.ts`），bridge 入口 `packages/util/shared/src/desktop-bridge/contract.ts`（`workspaces.*`、`sessions.readArtifact`）。

接口：`workspaces.readFile`、`statFile`（只取 `size` 与 `mtimeMs`，供 §9 重校验）、`openFile`、`listOpenTools`、`listMarkdownFiles` / `writeMarkdownFile`（见文档面板规范）、`sessions.readArtifact`。`readFile` 的 `size` 是磁盘完整字节数，不因截断变小；错误分支的 `mtimeMs` 为 0。

主进程负责桌面桥转发和本机原生操作，文件服务由 [Host 工作区插件按操作授权](../../SECURITY.md)。

- renderer 不直接访问文件系统，读取、清单、保存都经 preload 和 IPC 转给 Host。浏览强约束在 `workspaceRoot` 内，`..` 逃逸返回 `escapes_root`。
- 顶部 Workspace 选择器允许发送前多次切换；选择动作不迁移 session，只有发送消息时才把最终选择写入 session meta。
- 文本预览上限 `WORKSPACE_TEXT_PREVIEW_LIMIT_BYTES`（2 MiB，定义在契约层，Host 决定读多少、renderer 在提示条里复述同一个数）；Markdown 超限是**部分读**：返回上限内的完整行并置 `truncated`。图片上限 5 MiB，超限返回 `too_large`，因为部分图片字节无法解码。`external` 类不读内容。

**会话生成图片**不属于工作区文件，走独立的 Session Artifact IPC（`SessionArtifactReadInput { sessionId, artifactPath }`）：

- renderer 不能直接加载 `file://`（开发态 HTTP origin 会被 Electron 拒绝，本地绝对路径也不应成为 renderer 的文件读取能力）。
- `artifactPath` 是历史字段名，值为制品 ID。主进程按会话定位 `hostId`、`sessionId`，向对应 Host 请求 `artifacts.describe`，再用 `artifacts.read` 分块取回内容。主进程限制单件 25 MiB，并校验 SHA-256。Renderer 不能指定任意磁盘路径。
- 会话图片预览接受 PNG、JPEG、WebP。另一路远端文件通过 `files.reference` 取 ID，除图片外还可预览至多 1 MiB、能按 UTF-8 解码的 `text/plain`，其他类型走下载。见 [RemoteArtifacts](../../../apps/desktop/src/main/remote-hosts/artifacts.ts)。
- data URL 按需返回：Turn Artifacts 在用户点击时读取；历史 UserMessage 只为缺失预览的图片 attachment 执行 hydration。data URL 不写入 Journal，也不成为恢复事实。
- 生成图片作为对象 Tab 打开，不带 workspace `relativePath`，避免被当成工作区文件处理。

## 11. 边界

- 不做：通用工作区文件树、新建 / 删除 / 重命名、快速打开、多 root、PDF 预览；写入只限「MD 文档」面板里的 Markdown 保存。

## 12. 改动展示边界

- 聊天区保留工具调用的局部 diff。从[本轮改动](front-轮尾与导航规范.md)打开对应轮次的快照。未提交的总行数见[顶部工作区环境](front-environment-and-git-actions.md)。
