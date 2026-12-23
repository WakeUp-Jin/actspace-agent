# 技术债追踪

这里记录那些暂时不阻塞当前任务、但已经值得留档的技术债。

## macOS 单窗口操控

- 2026-12-22　新增[按应用审批](../../scripts/acceptance/computer-use/verification.md#系统权限和应用审批)。隔离开发版 Electron 已用系统「预览」验证两项权限均允许时的读取、首次批准、跨会话复用、重置与拒绝。真机缺权提示、由本人打开系统授权、撤权与按系统要求重启恢复，需在干净的 macOS 账户用签名安装包补验。窗口同名或同进程多窗时应只保留一个目标，不能隔离时保持暂停。
- 2026-12-21　[单窗口操控与操作光标](../design-docs/tool-system/agent-computer-use.md) 默认后台。[一次选窗路线](../../scripts/acceptance/computer-use/README.md#一次选窗的日常复核)已实测系统选窗、真实模型完成任务、真人在另一应用并发编辑、进入目标时暂停、恢复和等待中急停。再次授权后确认可见轨迹和连续单窗图隔离。发布前按[验收清单](../../scripts/acceptance/computer-use/verification.md)补测系统取消、拒权与撤权、拖动中急停、动态遮挡下的点击穿透、可见光标与模型收图同轮对照、独立计算器及前台交接。连续采样有间隙，不能据此承诺所有应用全程无干扰。
- 2026-12-21　兼容性仍有缺口。后台自绘区域可能忽略单击，部分原生应用的全选、撤销和重做无效。测试中的 WKWebView 和 Electron 对相同页面的响应不同，详见[已测范围](../../packages/computer-use/computer-use-macos/README.md#后台)。窗口元数据不能确认另一应用内部的编辑焦点，应用也可能自己置前或改变层级。后续需在支持的系统版本和常用应用逐一复验。继续保留不自动重复输入、不激活应用、不改用全局投递的约束。

## Windows 原生隔离

- 2026-12-14　[Windows 命令执行](../design-docs/tool-system/agent-windows-shell.md) 在当前 Windows 10 机器已实测 AppContainer 离线隔离，MXC 只实测了不可用分支。AppContainer 跳过依赖树与源硬链接，只回写新增和修改，不支持同步删除与重命名。需在支持 ProcessContainer 和拒绝路径规则的 Windows 上，以 `ACTSPACE_TEST_WINDOWS_SANDBOX=1` 运行后端测试，验证受限父子进程并复测读取 Git 配置的兼容性。确认原生隔离前，发布说明保留能力限制。

## Windows 桌面体验

- 2026-12-17　多轮实机验收（`docs/histories/2026-12/20261214-2208-windows-compatibility.md`）已覆盖日常会话、文档、Space、设置、后台活动、拒绝审批和退出恢复。单次允许仍由测试客户端操作，桌面「允许」按钮、真实外部引擎账号、Chrome 扩展授权、休眠恢复和多屏待验。无 Git 本地会话与两种 Linux 评测 CLI 已验证，普通用户不能创建文件符号链接，有该能力的 Windows 环境还需运行工作区的 4 项文件链接用例。Windows 当前可使用默认应用和资源管理器，尚无 macOS 的关联应用列表。便携 ZIP 未签名，使用手动更新，远端三端 CI 尚未执行。空配置首窗和 Host 就绪是不同指标，后续在并行构建等高负载下分别记录。
- 2026-12-20　`pwsh` 的版本探测已经不算在 Host 启动里：挂载时在后台开始，调用在审批前等它结束，没选上解释器时 1 分钟后重试（`docs/histories/2026-12/20261220-2322-pwsh-probe-off-mount.md`）。2026-12-21 探测做成了可以取消：卸载插件、退出 Host 会结束正在启动的那个 PowerShell，调用在等探测时被取消马上返回（`docs/histories/2026-12/20261221-2132-pwsh-probe-cancel.md`）。还没做的有两件。一是就绪时间和退出时间只在 GitHub 的 Windows runner 上对比量过（2026-12-21，`docs/histories/2026-12/20261221-1621-pwsh-probe-windows-measure.md` 和上面那份）：那些机器上后台探测没有让就绪变慢，改动前后的差别比机器之间的差别小；探测正常时，就绪后马上退出要 0.14–0.16 秒，比探测结束之后再退出（0.07–0.08 秒）慢，多出来的时间花在结束那个 PowerShell 上。那些机器杀毒软件的实时扫描关着，实时扫描开着的真机上没有量过，真的桌面端（Electron）也没有量过。二是沙箱后端自己的探测还不能取消：`appcontainer.exe --probe` 最多 15 秒，`wxc-exec.exe --probe` 5 秒，nono 两次各 3 秒，seatbelt 3 秒。探测还在跑的时候退出 Host，要等它结束或超时。Windows 上带沙箱组件时，前两个在 Host 就绪后马上在后台开始，量到过 `appcontainer.exe --probe` 要 0.23–0.39 秒；上面的退出时间是在没有沙箱组件的机器上量的，不含这一段。量的时候发现 Windows 上每次启动要先后启动 4 次 Windows PowerShell 5.1，和这个探测无关，登记在[性能清单](perf-backlog.md)「启动」S12。2026-12-22 这 4 次改成不卡住进程、Host 里的两次同时做，量的时候第一次启动了真的桌面端（没打包的 Electron，`docs/histories/2026-12/20261223-0114-s12-process-start-probe-nonblocking.md`）；量的是启动，上面的退出时间没有用桌面端重量，真机也还是没有量过。
- 2026-12-22　写临时文件再改名盖掉旧文件的地方，在 Windows 上目标文件正被别的句柄开着时改名会被拒绝（`EPERM` / `EBUSY`），这一次写入失败（原理见[学习文档](../learnings/2026-07/atomic-json-registry-write-transactions.md)第 5 节）。已经用 `@actspace/shared` 的 `replaceFileWithRetry` 短暂重试的有五处：自进化状态、工作区配置、工作区文档、写文件工具（2026-12-14）和 Markdown 会话记录（`docs/histories/2026-12/20261222-0215-transcript-rename-retry.md`，这一处是 CI 的 Windows job 红了两次才发现的）。同样写法、没有重试的还有 27 处（按 `rename(` 搜，去掉改目录名的和目标一定不存在的）：`append-store` 1 处、`roster` 2 处、`space` 4 处、`tool-browser` 1 处、`im/subscription` 1 处、`agent-service` 1 处、`harness-repo` 4 处、`harness-evaluation` 2 处、`plugin-manager` 1 处、`boot` 1 处、`agent-host` 1 处、`settings` 2 处、`session-persistence-jsonl` 4 处、桌面端主进程 2 处。没有逐处判断哪些会在写的同时被读到（同一个进程里自己的一次读也算）；其中有些失败时也不清理临时文件，没有数。要做的：逐处看读和写会不会重叠，会的换成 `replaceFileWithRetry`；再考虑收成一个公共的原子写函数，让新写的地方不用记得这件事。

## Agent 存储遗留

- 中性存储冷读采用完整一致快照和有界内存缓存。列表重建从 2026-12-21 起对日志没变的会话直接用跨运行保留的摘要（Provider 多了 `fingerprint`、`readDerived`、`writeDerived` 三个可选能力，`docs/histories/2026-12/20261221-1802-session-list-summaries-kept.md`）；没有存过摘要的第一次仍然遍历会话、整份折叠，在合成的大历史上量过，登记在[性能待办](perf-backlog.md)「启动」S8。真实大历史上的峰值内存还没有量。不恢复通用层直接读取 JSONL 偏移。
- 2026-12-22　编辑重发移除的轮次，随提问上传的附件（存在 `host-uploads/`）照[编辑重发的设计](../design-docs/agent-runtime/agent-edit-resend-rewind.md)第 6 节留着，不再解除绑定（用户定的，`docs/histories/2026-12/20261222-0840-keep-removed-turn-attachments.md`）。留得住靠的是任务被接纳后附件就不在待核对名单 `host-uploads/unsettled.json` 上，启动时不再核对。附件还在名单上、任务却已经被移除时，启动核对分不出「任务被编辑重发移除了」和「提交没有成功」，照旧解除绑定，满 24 小时后删掉。会这样的有两种情况。一是名单缺失、JSON 损坏或版本、结构不受支持。这时[上传服务](../../packages/host/agent-host/src/uploads.ts)重新枚举符合 ID 格式的条目。其他读取错误直接抛出。二是任务被接纳后把附件从名单里拿掉的那次写盘失败了（比如磁盘满），Host 重启之前这一轮又被编辑重发移除。要分得出来，得去 `recovery/` 里的归档日志里找这次提交，或者在附件的状态文件里记下任务被接纳过。两种情况都少见，没有做。

## 模型连接与计量

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 估算来源 | [模型目录](../design-docs/model-context/agent-model-catalog-and-usage-cost.md)可跨商选同名价格。手动添加会预填近似项，与原定的同商、同区和主动确认要求有出入。 | 确认跨商选价和近似项的默认行为，覆盖同名、日期变体、区域和中转场景。 |
| 2026-12-23 | 统计悬浮卡 | [明细](../../apps/desktop/src/renderer/components/usage/usage-stats-model.ts)把 CNY 快照的原始单价和估算分项直接标成美元，合计已折算。缺快照的历史费用也可能被标作服务商返回。 | 用 CNY 快照和缺来源的历史非零记录核对单价、分项、合计与来源，统一币种和来源提示。 |
| 2026-12-23 | 移除模型后的默认项 | [设置合并](../../packages/llm/llm-service/src/model-settings.ts)能把其他连接上首个已启用的模型写成默认项，未做完整可用性检查，撤销提示却让用户重新选择。 | 确认自动改选是否符合预期，统一[用途规则](../design-docs/model-context/agent-multi-provider-llm.md)、界面提示与测试。覆盖删除、撤销和无可用模型。 |
| 2026-12-23 | 连接详情 | [连接页](../../apps/desktop/src/renderer/components/settings/models/ConnectionDetailPage.tsx)以管理 Key 状态字段控制显隐，部分沿用 OpenRouter 兼容标识的模板也可能出现该行。Anthropic 未设缓存时下拉框显示 5 分钟，聊天请求可用 1 小时。 | 核对余额能力、缓存默认值、显式设置和实际请求，在界面区分跟随模式与固定时长。 |
| 2026-12-23 | 切换到容量未知的模型 | [上下文估算](../../packages/util/shared/src/context-estimate.ts)可能沿用上一模型的窗口，与当前模型事实和[面板](../design-docs/frontend/front-Context面板规范.md)显示有差异。 | 复查已知到未知的切换、恢复和压缩阈值，明确历史窗口能否沿用。 |
| 2026-12-23 | 轻量任务 | [用途选择](../design-docs/model-context/agent-multi-provider-llm.md)不检查 Key。`utility` 无法解析时跟随服务默认项，可能把标题或摘要送至和当前主会话不同的服务商。 | 确认候选约束、回退目标和提示。用不同连接分别绑定会话、服务默认与轻量任务，验证停用、删除和缺凭据。 |
| 2026-12-23 | 历史计量 | [统计读取](../../packages/util/shared/src/usage-cost.ts)会将有限负数截为零。Host 的 `configured` 价格快照也不区分手填、目录和服务商有效价。 | 覆盖无效历史费用、缺币种和可信零值。确认需要保留的价格来源和降级提示，不回写旧 Journal。 |
| 2026-12-23 | 模型适配 | [兼容分支](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)对 DeepSeek 图片依赖字面 providerId，未知 Anthropic 模型的部分推理参数依赖字面值 `custom`。新连接 ID 有随机后缀。旧签名缺回放信封时也可能跨连接透传。 | 分别核验新旧连接的图片、上传、签名和跨服务商切换，记录期望兼容边界。 |
| 2026-12-23 | 凭据轮换 | [请求准备](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)后重试复用已绑定的 Key。轮换或撤销对已准备的请求无法保证立即生效。 | 确认撤销与轮换的生效边界，覆盖准备后变更、重试和连接失效，防止回退到无关连接。 |
| 2026-12-23 | 图片检查 | [图片检查](../design-docs/tool-system/agent-image-inspection-tool.md)在 Host 上使用默认聊天路由，有端口时先读制品再准备请求。设置里另有看图用途。 | 确认可用性检查时机和选模约定，覆盖两类绑定不同、没有凭据及重试时配置变化。 |
| 2026-12-23 | 图片生成 | [生图要求](../design-docs/tool-system/agent-image-generation-tool.md)以用户明确意图为前提。当前工具校验无法单独证明已获同意，普通子智能体也可能继承工具。 | 确认意图校验在哪一层执行。分开核对工具可见、请求发出和实际费用。 |

## 前端设计 token 遗留

2026-09-26 设计 token 收口后仍保留的写死值和未统一控件：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-09-26 | renderer 间距 | 组件中仍有 `p-[7px]`、`gap-[9px]`、`py-[5px]` 等间距写死值。2026-11-10 统计：desktop 45 文件 99 处、web 6 文件 8 处，共 107；值集中在 `7px`（32）、`3px`（18）、`5px`（10）、`18px`（10），工具类集中在 `gap`（24）、`py`（20）、`pl`（15）。已按文件计数写入 `scripts/spacing-literal-baseline.json`，`check:frontend-tokens` 守住只减不增；`w-[…]` / `h-[…]` / `max-w-[…]` 等尺寸任意值（约 230 处）不在此列。 | 不做一次性全量替换（会改 50 个文件的视觉，无法逐个复看）。改到哪个文件就把它的任意值收到相邻刻度并收紧基线，规则见 token 规范 §6；存量集中的 `right-panel/`（24）、`space/`（18）、`messages/`（17）可以各开一个小任务整批收。 |
| 2026-09-26 | 内容边界 CSS | `styles/markdown.css`、`diff.css`、`tool-result.css`、`web-tool.css` 内部仍用 px 字号。 | 这些文件服务模型输出和第三方 DOM，改为 `var(--text-act-*)` 前需逐个对照渲染结果。 |
| 2026-11-09 | 图标尺寸 | `front-视觉token规范.md` §12 定了图标尺寸档位（12 / 14 / 16 / 18 / 20 / 22），但 renderer 与 web 里仍有约 190 处 `size={11 / 13 / 15 / 17 / 19 / 21}` 等非档位值（15 约 100 处、13 约 85 处），没有纳入 `check:frontend-tokens`。 | 按区域在 Electron 里对照收敛到相邻档位（13→14、15→16），改完再给脚本加 `size` 档位规则；期间不新增非档位值。 |
| 2026-09-26 | 未迁移的按钮形态 | 菜单项（Composer 命令菜单、模型列表）、下拉触发器（Composer 模式 / 模型选择器）、分段控件（预览 / 源码切换）仍是各自的样式常量；Composer 附件删除按钮、Sidebar 会话行置顶 / 归档等内联按钮未改为 `IconButton`。2026-10-06：消息操作菜单和 `SettingsSelect` 已由 Desktop 前端重构 16 改用 `ui/Menu`、`ui/Select`；原生按钮数由 `check:frontend-tokens` 的基线守住，不再增加。 | Composer 的随 09 迁移；分段控件见下面「基础组件」一行。 |
| 2026-12-20 | 文字对比度：检查脚本看不到的三类 | `check:frontend-theme` 从 2026-12-20 起查四档文字色在八种底色上的对比度，但它只比 token 的色值。下面三类它看不到，数字是在 25 个 mock 页面上量的（浅色 / 深色）。一、文字或图标上再叠 `opacity`：回复下方的操作图标（复制、更多，`conversation/TurnActions.tsx` 的 `opacity-65`）不悬停时 2.77 / 3.07，图形的门槛是 3；设置 › Agent 服务器里离线的那一行（`HostServerRow.tsx` 的 `opacity-60`），地址和「· 离线」2.52 / 2.82，名字 4.34 / 5.82。二、语义色：危险色在页面底色上 4.42（浅色 `#c74747`），深色 `#e06b6b` 在 `surface-subtle` 上 4.46；信息色 `#3978b8` 在 `surface-subtle` 上 4.07，在它自己的浅蓝底上 4.03。三、代码高亮色（`markdown.css` 的 `--md-hl-*`）：浅色主题在代码块底色上，注释 `#a0a1a7` 2.27、字符串 `#50a14f` 2.83、函数名 `#4078f2` 3.58，`#e45649` 在卡片底色上 3.66；深色的注释 `#7f848e` 3.84。禁用态（`opacity` 0.45 / 0.5）和流式尾巴的淡入（`md-tail-*`）也不到门槛，前者不在 WCAG 的要求里，后者只在生成时一闪而过，没有算进来。 | 一：这两处改成换一档文字色，不叠透明度；改完可以让脚本拦 `text-text-faint` 和 `opacity-*` 写在同一个类串里。二：语义色要连同各自的浅色底一起调，单独出方案。三：换一套在代码块底色上过 4.5 的高亮色，浅色、深色对照着改。 |
| 2026-12-21 | 轨迹页样式的遗留 | 轨迹页的颜色已并到系统色板（`docs/histories/2026-12/20261221-1400-trajectory-system-palette.md`），下面几件没有一起做。一、`styles/trajectory.css` 里约 20 个类名在组件里已经找不到：`.tjb-control` / `.tjb-controlTrack` / `.tjb-controlThumb`（工具栏的开关）、`.tj-historyLoading` / `.tj-historyLoadingBar`、`.tj-eventHeader`、`.tj-message`、`.tj-messageImages`、`.tj-resultBlocks` / `.tj-resultBlocksPreview` / `.tj-resultBlockText`、`.tj-attachments` 开头的八个、`.tj-toolUpdatePayload`；`.tj-table th` 和 `.tj-kindSlot [role='tooltip']` 也没有对应的元素。这次只把它们引用的颜色换成了系统 token，没有删。二、助手色块里「等首个 token」的那一段是助手色的 54%，在时间轴底色上浅色 2.11、深色 2.52，图形的门槛是 3；改前也是这个做法。三、JsonTree 的语法色（`--act-json-*`，照的是 DevTools 的配色）和聊天区代码高亮（`--md-hl-*`）是两套。四、`tokens.css` 的六个 `--act-analysis-*` 只在 `tailwind.css` 里有映射，没有组件用。五、键盘焦点框的粗细还是 DSH 的 1px（「加载更早的历史」按钮是 2px），全局 `:focus-visible` 是 3px、按钮是 2px；这次只把颜色换成了 `focus-ring`。六、被时间范围或搜索排除的行和色块靠 `opacity` 调暗，不在这次量的范围里。 | 一：对照 DSH 确认不会再用后删掉。二：换成不靠明度区分的画法（比如描边加浅色填充），两段都要看得见。三：等代码高亮换色（上一行的第三类）时一起定一套。四：确认没有计划中的用处后删掉。五：在密集的表格里试 2px，看行和页签会不会显得太重，再定。 |
| 2026-12-22 | 旧别名变量 | `styles/tokens.css` 的别名层（不带 `act` 前缀的 `--font-mono`、`--color-text-muted`、`--radius-md` 这一类）是给存量 CSS 读的。2026-12-22 删掉了没有任何引用的 14 个，还剩 19 个，共 114 处引用：`markdown-editor.css` 24、`diff.css` 19、`markdown.css` 17、`tool-result.css` 14、`web-tool.css` 13、`deep-search.css` 12、`electron.css` 8、`tokens.css` 里别名互相引用的 5、`conversation/PinnedTurnPrompt.tsx` 2；按变量算最多的是 `--font-mono` 20、`--color-text-muted` 14、`--color-text-faint` 12。`check:frontend-theme` 只核对 `var(--act-*)` 的引用有没有定义，别名写错名字不会报。Web 端那份 `tokens.css` 已经不带这一层。 | 按文件把引用换成对应的 `--act-*`，一个别名的最后一处引用换掉后删掉它那一行；不新增别名。全部换完后删掉这一层，并让 `check:frontend-theme` 拦不带 `act` 前缀的 `var()`。 |
| 2026-12-23 | 拼类名的写法 | 直接写在 `className` 上的模板字符串已经全部换成 `cn`（桌面端 128 个文件 314 处，Web 端 1 处），`check:frontend-tokens` 拦新增（`docs/histories/2026-12/20261223-0855-follow-bottom-jsdom31-cn-rewrite.md`）。检查只看直接写在属性上的：先赋给变量再传进去的模板字符串不拦（现有的 5 处这次一起改了）。另外用数组 `.filter(Boolean).join(" ")` 拼的还有 3 处（`components/Composer.tsx`、`components/sidebar/SessionRow.tsx`、`components/messages/ThinkingBlock.tsx`），和 `cn` 等价，没有动。 | 改到这三个文件时顺手换成 `cn`。赋给变量的写法再多起来的话，让检查按变量名（`…Class`、`…ClassName`）也拦。 |
| 2026-12-22 | 检查脚本报的行号 | `check:frontend-tokens` 报的行号会比实际的小：`check-frontend-design-tokens.mjs` 的 `stripComments` 删注释时把块注释里的换行、以及整行注释前面的空行一起删了，前面有几行这样的注释就差几行。所有规则都受影响。例子：`RightPanelTabStrip.tsx` 第 52 行的类名报成第 41 行。 | 删注释时保留换行（换成同样行数的空行），并给行号补一条测试。 |

## Desktop 前端组件遗留

Desktop 组件拆分、操作反馈与会话状态还有以下问题。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 工作区 Git 操作 | [工作区服务](../../packages/workspace/workspace/src/workspace-environment-service.ts)在子目录预检及暂存，提交命令没有路径限制。在隔离仓库用 `git commit --dry-run` 核对，勾选和不勾选「包含未暂存的变更」时，预览均包含其他目录已暂存的文件。 | 确认预期提交范围。按[环境与 Git](../design-docs/frontend/front-environment-and-git-actions.md)补验仅有会话读权限的工作树、失败提示和推送目标预检。 |
| 2026-12-23 | 工作树创建失败 | [回滚保护](../design-docs/frontend/front-workspace-git-worktree-context.md)要求保留既有目录和用户内容。[准备服务](../../packages/workspace/workspace/src/workspace-git-context-service.ts)在分配前查重，失败后强制清理前缺少二次归属和内容检查。 | 在隔离仓库覆盖并发占用目录、分支冲突、创建后用户已写入等情况。无法证明归属和安全时保留现场。 |
| 2026-12-23 | MCP 占位页 | `ExtensionsPage.tsx` 仍有未提供功能的 MCP 页，与[入口规范](../design-docs/frontend/front-文案与状态表达规范.md)冲突。 | 确认隐藏入口或接入可用功能，验收键盘导航和直达入口。 |
| 2026-12-23 | Chat 模式提示 | `ComposerPalette.tsx` 称「纯对话，不使用工具」，与[实际模式能力](../design-docs/agent-runtime/agent-forms-and-modes.md)冲突。 | 更新入口说明，分别核对普通与启用深度搜索时的工具列表。 |
| 2026-12-23 | Plan 模式提示 | `SideChatView.tsx` 称「只用只读工具」。[模式规则](../design-docs/agent-runtime/agent-forms-and-modes.md)还允许维护待办等操作。 | 让侧边对话提示和实际工具范围一致，分别检查主会话与侧边对话。 |
| 2026-12-23 | 会话统计 | [输入框](../design-docs/frontend/front-聊天输入框规范.md)的工具用时只覆盖已载入记录。长会话往前翻页时，数字会随快照变化。 | 确认应展示整段会话还是已载入范围，并在重开、翻页、实时增量时核对用时和提示。 |
| 2026-10-06 | renderer / 文件行数 | `settings/SettingsPrimitives.tsx` 868 行、`workspace/WorkspaceChromeControls.tsx` 683 行（2026-12-19 复查），超过 500 行（RightPanel 已拆到 `right-panel/`，不再超标）。SettingsPrimitives 剩下的组件都被两个以上设置文件使用，再降要拆成多个文件。 | SettingsPrimitives 按行 / 表单控件 / 菜单拆成 `settings/primitives/`；WorkspaceChromeControls 按控件拆。 |
| 2026-11-10 | renderer / 文件行数 | 2026-11-10 复查 `main`，超过 500 行且未登记的还有 5 个：`App.tsx` 1703（2026-12-19 复查；11 `useState`、17 `useEffect`、66 `useCallback`、11 `useRef`，会话列表、工作区、队列、发送、evict、侧边对话全在一个函数里）、`trajectory/builder.ts` 791、`stats/stats-ui.tsx` 617、`harness-stats/HarnessStatsCards.tsx` 523、`components/Composer.tsx` 523。2026-12-19 补登记：`components/WorkbenchLayout.tsx` 532（给主栏包错误边界时加了 4 行，之前是 528）。 | `App.tsx` 见下面「`App.tsx` 装配层」一行；`builder.ts` 按事件种类拆成 `trajectory/builders/`（纯函数，带单测）；`stats-ui.tsx` 把 `DataTable`、环形图、`StatsCard` 各自成文件；`HarnessStatsCards.tsx` 按卡片拆；`Composer.tsx` 刚过线，随 09 的 Composer 收尾一起看；`WorkbenchLayout.tsx` 先把用量统计的读取（`loadUsageStatistics`、`cancelUsage`、进度状态和三个 ref，约 65 行）拆成 `workbench/use-usage-statistics.ts`。 |
| 2026-10-06 | renderer / 手写弹层 | `right-panel/RightPanelTabStrip.tsx` 的标签溢出菜单（菜单项里嵌「关闭标签」按钮）没有迁到 `components/ui/`，仍自己监听 Escape 和外部点击（`ModelMultiSelector` 已随模型页重做删除）。 | 先改交互（关闭按钮挪出菜单项或改子菜单）再换 `ui/Menu`。 |
| 2026-10-06 | renderer / 死入口 | `ProviderKeyModal` 打不开：`SettingsPage` 传下去的 `onConnectProvider` 在 `settings/sections/` 里没有调用方（16 之前的 `ProvidersSection` 也只解构不调用）。 | 确认 Provider Key 是否已全部改由模型连接向导录入；是就删掉 `ProviderKeyModal` 和这条 prop，否则补上入口。 |
| 2026-10-06 | renderer / 窄窗 | 窗口最小宽度 480 时打开侧栏覆盖层，会话右键菜单的「复制」子菜单（208px）左右都放不下，翻到左侧后左边约 52px 出界。Radix 只翻转，不在水平方向挪。 | 子菜单加 `max-w-[calc(100vw-16px)]` 并允许文字截断，或窄窗下把两个复制项平铺到主菜单。 |
| 2026-10-06 | renderer / Composer 跨会话状态 | Composer 不按会话重挂（16 之前两个有消息的会话之间也不重挂）：远端会话 A 发送中切到 B，B 的发送按钮也被 `sending` 禁用，直到 A 的请求结束；A 里选的模型运行时选项会带到 B。A 发送中切走、随后失败时，附件只靠 App 的恢复草稿（不带预览）找回，原来的预览 URL 不释放。 | `sending` 按 `draftKey` 记；运行时选项按会话存；失败时把附件写回 A 的附件草稿，和 `draftRestore` 的顺序一起定。09（2026-10-07）只把这部分搬进 `composer/use-composer-send.ts`、`use-composer-model.ts`，行为未改，建议单独做一个「Composer 草稿按会话隔离」小计划。 |
| 2026-11-10 | renderer / 无障碍 | Biome a11y 组已按 `recommended` 打开（零命中的进 error、8 条共 22 处为 warn），但存量几十处、修法等于重做交互语义的 6 条仍关着：`useSemanticElements` 44、`useAriaPropsSupportedByRole` 39、`noStaticElementInteractions` 30、`noNoninteractiveElementInteractions` 30、`noNoninteractiveTabindex` 11、`useFocusableInteractive` 11，主要是 `div` / `tr` 上的 `onClick` 和手写 `role`。分层与各条原因见 `docs/coding-standards/lint-conventions.md`。 | 先清 22 处 warn 并升 error（`useKeyWithClickEvents` 的 6 处多数可以直接换 `PlainButton`）；6 条 off 的规则等桌面端 a11y 专题，按 `right-panel/`、`trajectory/`、`settings/` 分批打开。 |
| 2026-12-19 | renderer / `App.tsx` 装配层 | 登记时 `App.tsx` 为 1703 行，会话列表、当前会话读取、工作区与模型、任务队列与审批、发送与中止、evict、会话动作、侧边对话八件事写在一个函数体里。2026-11-10 立过拆分计划（每件事拆成一个 `use-*` hook，App 只留装配，目标 300 行以内；Context 字段和 `WorkbenchLayout` 的 prop 不变，现有 `test/app-*.test.tsx` 一行不改地通过），一直没开始，2026-12-19 降级到这里。 | 要做时重新立项。原计划带每件事的行数、目标文件和里程碑顺序：`git show d7be2aaf:docs/exec-plans/active/20261110-app-assembly-split.md`。 |
| 2026-12-19 | renderer / 基础组件 | `components/ui/` 还没有 `Textarea`：输入框是 Composer 自己的。标签条已有 `UnderlineTabs`，分段控件（预览 / 源码切换）还是各自的样式常量。2026-09-26 的前端基础组件计划只剩这两件，2026-12-19 降级到这里；`Switch` 和 `Checkbox` 已在 2026-12-21 补上。 | 先盘点各处输入框、分段控件的真实复用点，再各做一个切片；规范写进 `docs/design-docs/frontend/front-组件与交互模式规范.md`。 |
| 2026-12-21 | renderer / 勾选行 | 两处「整块可点」的勾选没有并进 `ui/Checkbox`：模型能力的勾选 chip（`settings/models/model-fields.tsx` 的 `Chip`）和「获取可用模型」对话框里的模型行（`settings/models/FetchModelsDialog.tsx`）。它们是 `role="checkbox"` 的按钮，只共用了方块 `CheckMark`，行的样式、禁用和已选的处理各写各的。 | 再出现第三处时，在 `ui/Checkbox.tsx` 里加一个整块可点的勾选行，三处一起换；规范见组件规范 §11。 |
| 2026-12-22 | renderer / 窄窗 | 模型菜单的选项面板（Thinking、Effort）在窄窗口里两边都放不下时叠在菜单上（`composer/model-options-placement.ts`；跟进输入框在窗口窄于约 530px 时、新建页的输入框在窄于约 570px 时），面板整个留在窗口里了，还有两处不顺手。① 叠着的时候面板盖住菜单右边一条（480px 下 42～84px），别的行的「编辑」和选中的勾被盖住，要换一个模型编辑得先收起面板：滚动列表、改搜索词，或关掉菜单重开。按 Esc 关的是整个菜单，不是只收起面板。② 面板的底色是 96% 不透明的，叠在菜单上时下面的字会透出一点，深色主题下看得出来。 | 窄窗口下改成在同一张卡片里换页（Skills 下钻的做法，带返回），或者让 Esc 先收起面板；面板叠着时底色换成不透明的。 |
| 2026-12-22 | renderer / 模型菜单 | 模型菜单点「编辑」时，选项面板本来要贴着被编辑的那一行，实际上总是和菜单顶边对齐：`composer/ModelPicker.tsx` 拿列表的高度减面板的估计高度（`MODEL_OPTIONS_ESTIMATED_HEIGHT_PX`，292）当 `top` 的上限，而列表最高只有 290px，上限恒为 0。编辑列表靠下的几行时，面板和那一行离得远。2026-12-22 加「底边出界就往上挪」时没有动这一段。 | 要贴行，就用量出来的面板高度代替估计值，和 `composer/model-options-placement.ts` 的 `modelOptionsShiftUp` 合在一起算；不打算贴行，就把这段算式和估计高度的常量删掉。 |
| 2026-12-22 | renderer / 点击目标 | 2026-12-22 把侧栏工作区行的折叠按钮（16×16）和会话行的标题按钮（约 19px 高）的可点区域补到了 24px 和整行高。同一次在各个 `?mock=` 场景里按元素的盒子量（1440px 宽），最短边不到 24px 的可点控件还有这些，都没有动：轨迹页请求分界上的圆点按钮 16×16（`tj-requestBoundaryControl`）；输入框工具行的「上下文用量」33×16；压缩分隔线上的「在轨迹中查看」85×16；使用统计明细表里的文字按钮（「Token 明细」「费用明细」38×17、「耗时明细」19×17、各模型的「单价」高 18）；「还有 N 个在处理中」113×17、「显示全部 N 个」73×18；交付卡的「更多打开方式」18×22；`Switch` 本身 32×18；轮次导航的刻度（40 轮时 32×7，轮数越多越矮）。量的是盒子，不是实际点得到的范围；WCAG 2.5.8 对周围留够空的目标有例外，哪些算得上例外没有逐个核对。 | 先逐个看周围 24px 里有没有别的可点控件，没有的不用改。要改的用伪元素扩可点区域，不改外观（`sidebar/WorkspaceSection.tsx` 的图标槽、`sidebar/SessionRow.tsx` 的标题按钮是现成的写法），并在 `apps/desktop/scripts/test-control-bounds.mjs` 里补上对应的检查。轮次导航的刻度是这个控件的形态，不按这条处理。 |
| 2026-12-19 | renderer / Composer `@` 文件引用 | 编辑器内的 `@` 文件引用没有实现：Composer 正文还是原生 `textarea`，仓库里只有 ProseMirror 依赖和 `test/editor-poc.test.tsx` 的可行性验证。内容块契约和回复批注已经交付。2026-09-28 的计划只剩这一段，2026-12-19 降级到这里。 | 目标设计在 `docs/design-docs/frontend/front-composer-file-mentions-and-response-annotations.md` 第 4 节。要做时重新立项，原子计划和验收清单：`git show d7be2aaf:docs/exec-plans/active/20260928-composer-mentions-annotations/pb-editor-file-mentions.md`。 |
| 2026-12-19 | renderer / 回复批注的实机边界 | 回复批注交互重做（2026-10-01）在真实 Electron 里主要流程通过，四条边界没有签收：中文候选态 Enter 只确认候选、鼠标按住时隐藏、视口底部翻转；定位失败的几种降级（未加载、不匹配、唯一回退、歧义）；提交前失败时正文、评论、引用原样恢复且不串会话；评论框滚出再回屏、跟随系统主题翻转。 | 改到回复批注时补验；逐项记录在 `git show d7be2aaf:docs/exec-runs/20260928-composer-mentions-annotations/pa2-computer-use/acceptance.md`。 |
| 2026-12-19 | renderer / 错误边界覆盖 | 渲染抛错的兜底（`components/ui/ErrorBoundary.tsx`）现在包的位置见[组件规范](../design-docs/frontend/front-组件与交互模式规范.md) §1 的表。还没有单独一层的：① `ConversationView` 里轮次以外的部分（分轮、横幅、轮次导航、吸顶提问、轨迹视图）抛错，换掉的是整个主栏，输入框跟着没了。在滚动区里再包一层的话，重试后滚动容器是新元素，`conversation/use-conversation-scroll.ts` 的观察者还挂在旧元素上，贴底跟随会坏。② Space 工作台里面：标签内容抛错换掉整个主栏，在 Space 里切标签、进出 Space 设置不会自动重试，要点「重试」；Space 右栏抛错落到整窗。③ `apps/web` 只有根部一层，某一页抛错时列表和其他页一起换掉。④ 懒加载的分块加载失败时，局部的「重试」没有用（`React.lazy` 会记住失败的结果），要靠整窗的「重新加载」。 | ① 先让 `use-conversation-scroll.ts` 在滚动容器换了元素时重新挂观察者（高频路径，按 `docs/coding-standards/perf-memory-conventions.md` 验证），再包。② Space 的标签内容和右栏各包一层。③ Web 按页包（会话页、设置页），兜底里留返回。④ 加载失败后换一个新的 `lazy` 组件再试。新包的位置写进组件规范 §1 的表，并在 `test/error-boundary.test.tsx` 里各补一条。 |
| 2026-12-19 | renderer / 错误日志 | 主窗口页面的报错已经写进 `desktop-v2.log`（`apps/desktop/src/main/renderer-error-log.ts`，条目见 [稳定性与可运维性](../RELIABILITY.md)「本地排障入口」）。剩下的：① 日志里的堆栈是压缩后脚本的 `行:列` 和短函数名，生产构建不出 sourcemap，没有对回源码的办法。② 主进程只拿得到控制台文本：`console.error("…", error)` 里的错误对象只剩一行消息，普通对象是 `[object Object]`。打了堆栈文本的只有错误边界、没接住的异常和 Promise 拒绝三处，renderer 里其余 60 多处 `console.error` 没有。③ 资源监控悬浮窗的页面没接。④ `apps/web` 的报错只在浏览器控制台里，没有落到 Host。⑤ 日志只在启动时滚动，所以按应用一次运行 500 条封顶；写满后，这次运行里新的报错不再记。⑥ 脱敏只认 `sk-` / `key-` / `token-` 开头的密钥、Bearer 令牌和网址里的用户名密码。 | ① 发布构建另存一份 sourcemap（不随安装包分发），加一个按 `文件:行:列` 查源码的脚本。② 要事后排查的失败改成打 `error.stack`。③ `ResourceMonitorController` 建窗口时同样挂 `RendererErrorLog`。④ 等 Web 端有上报通道再做。⑤ 日志改成运行中也滚动后，去掉这个上限。⑥ 有新的密钥格式时加进 `renderer-error-log.ts` 的 `redact`；日志外发前人工看一遍。 |
| 2026-12-21 | renderer / 读屏结构 | 聊天页有了每轮的标题和结束时的播报（[中间消息区规范](../design-docs/frontend/front-中间消息区规范.md)「读屏结构」）。剩下的：① 没有用真实的读屏软件（NVDA、JAWS、VoiceOver、Orca）听过，只在 Chrome 157 里核对了可访问性树和播报区的内容；播报区整段替换、`h1` 上的 `aria-label`、标签上的 `aria-level` 各家怎么念没有验证。② 视口外还没渲染过的轮不在可访问性树里（每一轮是 `content-visibility: auto`），标题和正文都没有：40 轮的会话打开时只有最后 6 轮。要靠滚动或轮次导航的按钮让它渲染出来；点了轮次导航的按钮，焦点还留在按钮上；消息区窄于 640px 时没有轮次导航。③ 播报不能关，也不能只念「回复完成」不念内容。④ 队列里还有下一条时，上一条的结果可能不念：Host 紧接着开始下一条，界面没有回到空闲。⑤ 不在当前会话时跑完的一轮、等待审批的后台会话不念，只有侧栏的圆点。⑥ `apps/web` 的会话页是另一套组件，没有标题和播报。 | ① 在 Windows（NVDA）和 macOS（VoiceOver）上各走一遍：按标题跳、发一条消息听结束时的播报、触发一次审批。② 两个方向：检测到辅助技术时（Electron 的 `accessibility-support-changed`，只有 macOS 和 Windows 有）不给轮次加 `content-visibility`，代价是长会话变慢，先量；点轮次导航后把焦点移到那一轮的提问标题上。③ 做成设置项之前先问用读屏软件的人要哪一种。④⑤ 要补就在 `App.tsx` 处理运行结束和审批事件的地方念，不靠当前会话的界面状态。⑥ 随 Web 会话页的下一次改动补。 |
| 2026-12-23 | renderer / 贴底跟随 | 回复流式输出时贴底跟随偶尔在中途停掉的问题已经修了（`docs/histories/2026-12/20261223-0855-follow-bottom-jsdom31-cn-rewrite.md`）：回复里某一块变矮时浏览器把 `scrollTop` 收回去，滚动事件处理之前内容又变长，原来会被当成用户往上滚；现在跟随逻辑把自己确认过的底部位置记下来，滚动事件拿它来比。还覆盖不到一种顺序：变矮之后是别的代码强制了布局（收回发生在跟随逻辑之外），同一帧里内容又在一次不经过 `apps/desktop/src/renderer/components/conversation/use-conversation-scroll.ts` 的提交里变高，然后滚动事件先于 ResizeObserver 到。只看位置的话，这和「用户往上滚了 25px、同时内容变高」分不开。没有复现过：降速 4 倍、20 轮历史的 Markdown 流式回放（`?mock=markdown`），改之前 1440×900 下 12 遍里停 3 次、480×800 下 8 遍里停 1 次，改之后 24 遍和 8 遍里都没有停（其中 6 遍出现了同一个滚动事件，都接着跟到了底）。 | 真的遇到再处理。只看滚动位置分不开，要让改变高度的提交自己经过跟随逻辑：回复内部的提交（逐字显示那一步）在提交后调一次跟随，收回就一定发生在跟随逻辑里。代价是每一步多一次同步布局，要量。不改成按输入事件（滚轮、触摸、键盘）判断，原因见[学习文档](../learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md)「位置变小不等于用户上滚」。这是高频路径，按 `docs/coding-standards/perf-memory-conventions.md` 验证。 |
| 2026-12-22 | renderer / 切换会话后的滚动位置 | 从一个会话切到另一个、两边会话区内容的总高度又正好相同时，视图停在中间，不在底部。切换时会话区先按占位高度排一遍并滚到底，可见的轮排出真实高度后，本该由 `ResizeObserver` 通知、再滚一次；总高度正好相同时，这一帧里内容的高度从旧值变到占位值又变回旧值，观察器不通知。内容不同的两个会话高度正好相同的可能很小：量到它的是做「只挂载末尾一段」时用的两个内容一样的合成会话，main（`41a683476`）上同样出现。没有在真实会话里见到过。2026-12-22 补：切换会话的第一帧改成只挂视口里放得下的几轮之后（1440×900 的窗口是 6 轮），两个内容一样的会话各 8、20、50 轮时不再出现（第一帧的高度和上一个会话不一样了），各 3、6 轮时照旧：第二次切过去起，视图离底 1,983、3,966px。 | 换会话后的那一次滚到底不只靠 `ResizeObserver`：换会话之后的下一帧再核对一次位置。改之前先写一个在真实浏览器里能复现的脚本（jsdom 没有布局，复现不了）：两个内容一样、轮数不超过第一帧挂载数的会话来回切两遍，读会话区离底的距离。 |
| 2026-12-22 | renderer / 入场动画播完不留在元素上，真机没验 | 消息行、吸顶提问条、原地编辑器和流式回复里新块的入场动画改成了播完不留在元素上（[中间消息区规范](../design-docs/frontend/front-中间消息区规范.md)「入场动画」，[性能待办](perf-backlog.md)已完成表「入场动画播完不留在元素上」一行）。只在没有显卡的 Linux 机器上量过（Chrome 157，合成和光栅都是软件做的）。没验证的：① Windows（ClearType）上淡入结束的那一下。按 Linux 上量到的，消息行淡入约 0.26 秒后、流式的每个块出现约 0.42 秒后、提问条约 0.14 秒后，这一块的字从灰度抗锯齿换成次像素抗锯齿，会变锐一点；碍不碍眼没有人看过。② macOS。Chrome 在 macOS 上应当不做次像素抗锯齿，那样就看不出变化；这是推断，没有在真机上确认。③ 有显卡的机器上的流式。软件合成下，合成的开销少了一半，光栅多了约四分之一到三分之一（文字改画进共用的滚动内容层，原因没有查实）；有显卡时这两部分走另一条路径，没有量。 | 在 Windows、macOS 真机上各看一次：打开会话、发一条消息、看一条带代码块的长回复流式输出。流式时觉得卡，就在那台机器上录一次 Performance 面板，看光栅和合成各占多少。淡入结束时的变化碍眼的话再定：可以只回退流式块那一处（文字改成流式结束时整条一起换），或者整项回退（提交是单独的）。 |
| 2026-12-19 | shared / 自定义模型推理配置的残留 | `packages/util/shared/src/custom-model-reasoning.ts` 的四个运行时导出（`REASONING_REFERENCE_MODELS`、`validateCustomModelReasoning`、`resolveCustomModelReasoning`、`applyCustomModelReasoning`）只有它自己的单测在用；`ModelDefinition.reasoningConfig` 除了类型定义没有读写方。设置页现在用的是 `thinking.levels` / `thinking.default`。2026-12-19 只把根入口改成不再导出这四个（它们把生成的模型目录带进了前端包），模块和字段没有动。[模型管理](../design-docs/model-context/agent-multi-provider-llm.md)已改为现行入口。官网 `apps/site/src/content/docs/model-selection.md`「自定义模型的推理配置」一节还写着「参考已知模型的能力」，设置页里已经没有这个选项，配图没有核对。 | 确认这套配置确实被 `thinking` 取代后，删掉模块、字段和单测，同步官网并核对配图。 |
| 2026-12-22 | renderer / axe 查出的存量 | `test:a11y`（axe-core 4.14，7 个场景 × 浅深）在现有界面上报 5 条规则，按场景计数记在 `scripts/a11y-baseline.json`（合计 90：同一处在几个场景、两个主题里各算一次）。一、`aria-allowed-attr`（致命，WCAG 4.1.2）1 处：消息输入框是 `textarea`，带着 `aria-expanded` 和 `aria-haspopup="listbox"`（`composer/ComposerInput.tsx`），文本框角色不允许 `aria-expanded`，读屏可能忽略这个属性，`/` 命令菜单开没开就读不出来。二、`label-content-name-mismatch`（严重，WCAG 2.5.3）9 处：按钮上看得见的字不在它的 `aria-label` 里，用语音控制的人照着屏幕上的字喊不中它。Composer 的「Review」（标签是「查看工作区变更…」，`composer/ReviewStrip.tsx`），空态的「选择和谁开始」「选择工作区」「选择运行位置」，设置 › 通用的「编辑显示名称」「编辑回复风格」「编辑 Agent 指令」，轮尾的「展开全部 N 个交付文件」和「查看 <文件> 的改动」。三、`region`（中等，最佳实践）3 处：标题栏的会话导航（`WindowChromeBar.tsx` 的 `div`，有 `aria-label` 没有角色）、标题的 `h1`、侧栏宽度分隔条不在任何地标里。四、`page-has-heading-one`（中等，最佳实践）1 处：设置页没有一级标题。五、`color-contrast`（严重，WCAG 1.4.3）：除一处外都是「文字对比度：检查脚本看不到的三类」那一行已经登记的代码高亮色（注释、函数名、`#e45649`）和危险色（改动行数的 `-1`）；新的一处是侧栏会话行的「待审批」（`text-warning` `#91600e` 在选中行底色 `#e4e4e1` 上 4.24，11px）。axe 只看了这 7 个静止的场景：统计页、轨迹页、Space、各个弹层和菜单打开时的样子都不在里面。 | 一：`/` 菜单打开时把输入框做成 `role="combobox"`（`aria-controls`、`aria-activedescendant` 已经有了），或者去掉 `aria-expanded`、靠菜单自己的播报；要用读屏实测。二：标签以看得见的字开头（「Review：查看工作区变更」），或者去掉 `aria-label`、把补充说明放进 `aria-describedby`。三：导航改成 `nav`，标题栏放进 `header`。四：设置页的当前分区名做成 `h1`。五：「待审批」和警示色的方案跟那一行的语义色一起出。修掉一批就 `test:a11y --update` 收紧基线。 |

## Desktop 安全遗留

2026-11-09「Desktop 安全遗留清零」那一轮留下的：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-11-09 | renderer / CSP `style-src` | `style-src` 仍含 `'unsafe-inline'`。headless Chrome 实测：`style-src 'self'` 下 innerHTML 的 `<style>` 和 `style` 属性都被拦，DOMParser + `importNode` 的 `style` 属性能活、`<style>` 不行，`adoptedStyleSheets` / `el.style.cssText` 可用；但 CodeMirror 的 style-mod 用 `<style>` 标签注入、Vite dev 也注入 `<style>`，要去掉 `'unsafe-inline'` 需三处同时改。 | mermaid 改 DOM 挂载 + `<style>` 转 `adoptedStyleSheets`；CodeMirror 传 `EditorView.cspNonce`，nonce 由 main 每次启动生成并随 CSP 头与 preload 下发；Vite dev 配 `html.cspNonce`。做完后 `style-src 'self' 'nonce-…'`。 |
| 2026-11-09 | main / git、ssh 子进程环境 | `hostChildEnv` 是白名单（基础变量加 `LC_` / `XDG_` 前缀），不传 `GIT_*`、`GIT_SSH_COMMAND` 这类自定义 git 变量；依赖它们的用户，Desktop 自己发起的 git / ssh 会和终端里的行为不一样。 | 有反馈再在 `HOST_ENV_PREFIXES` 加 `GIT_`，加之前评估 `GIT_CONFIG_*` 的注入面。 |
| 2026-11-09 | 实机验证 | 这一轮的五项只有自动化覆盖，没有实机结果：打包版与 dev 下打开 DevTools 看 CSP 有没有违规（mermaid、代码高亮、KaTeX、图片附件预览、文档面板编辑、统计页、mermaid 下载 PNG）；Browser Bridge「选择源码扩展」的目录对话框和校验；Agent bash 里 `env` 看不到搜索 Key；远程主机凭据重启后还在。 | 升级 Electron 46 时把 CSP 走查并进去一起做。 |

## v1 历史债务记录

以下条目保留原日期与旧实现语境，不作为当前 v2 漏洞、缺陷或可直接执行的修复计划。重新立项前须按当前源码核实；当前安全边界见 [执行安全](../design-docs/execution-safety/README.md)。

| 日期 | 区域 | 债务描述 | 为什么会存在 | 计划中的后续动作 |
| --- | --- | --- | --- | --- |
| 2026-05-29 | Agent-core / 安全 | 读取类工具（`read_file`/`grep`/`glob`/`list_directory`）已放开 workspace 边界（`resolveReadablePath`），主 Agent 理论上可读任意本机文件（含 `~/.ssh`、密钥文件等）。 | 上下文压缩需要模型回读 `<userData>/tmp` 的 bash 落盘文件和 `<userData>/sessions` 的完整历史，这些都在 workspace 之外，workspace 硬边界会挡住正常回读（见 `context-compression.md`「读边界放开」）。 | 补「敏感路径 blocklist + 按需读审核」：读类工具命中敏感路径（如家目录密钥、系统配置）时拒绝或升级为审核，而非恢复 workspace 硬限制。 |
| 2026-07-03 | Bash 后台任务 / 收割 | app 崩溃（非正常退出）时 before-quit 不触发，detached 后台进程可能残留。 | 收割依赖正常退出钩子；崩溃场景无进程内兜底。 | 可选：spawn 时记 pid 文件，启动时清理上次残留进程组。 |
| 2026-07-04 | Bash 沙盒 / 网络 | 沙盒 profile 内 `(allow network*)` 全放行：沙盒内命令可连任意域名 / Unix socket，网络维度无隔离。 | 域名过滤需要本地 CONNECT/SNI 代理（profile 全拒网络只放行代理端口 + 子进程注入 HTTP_PROXY），是自研路线最大增量，E5 第一期裁掉。 | 网络代理阶段单独立项；落地后引入 `requiredPermissions: ["full_network"]`。 |
| 2026-07-04 | Bash 沙盒 / 违规归因 | 违规标注只有输出模式匹配一条腿（EPERM / Operation not permitted 等），无 `log stream` 精确归因；程序吞掉错误输出时模型可能拿不到升级证据。 | log stream 监听（按 Seatbelt `with message` tag 过滤 + 降噪）约 200+ 行，不阻塞升级闭环，第一期裁掉。 | 参照 srt `startMacOSSandboxLogMonitor` 补第二条腿。 |
| 2026-07-04 | Bash 沙盒 / 跨平台 | Linux 无 bwrap 沙盒实现：非 darwin 一律真实环境执行且权限层不放宽（回到 allowlist ask）。 | 桌面产品当前只发 macOS。 | Linux 发布前按设计文档 bwrap 路线补齐。 |

## CI 与工程化遗留

2026-11-08 CI 重新上线时发现、但不在那一轮处理的事项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | CI / 评估文档 | [评估测试](../../packages/harness-evolution/harness-evaluation/src/test/docs.test.ts)直接读取的两篇设计文档都被 [CI 路径规则](../CICD.md#路径过滤)排除。 | 同步检查 `push.paths` 与 PR 的 `changes`。调整前，本地运行该定向测试。 |
| 2026-11-08 | Desktop main / git | `runGitCommand` 用 `execFile` 跑 git 并等 stdio 关闭；用户全局 `core.fsmonitor=true` 时，git 会为仓库拉起 fsmonitor 守护进程并继承管道，一次 `git status` 要等 20–30 秒才返回。测试侧已用 `GIT_CONFIG_GLOBAL=/dev/null` 隔离，产品侧没动。 | 在产品的 git 调用里加 `-c core.fsmonitor=false`（或改为 `spawn` + 只等 exit），用开启 fsmonitor 的真实仓库复验。 |
| 2026-11-08 | 测试环境 | `runtime-v2-output-reference-flow.test.ts` 对 `bash -lc` 的输出按行数断言；shell 启动时若有 nvm 等打印告警（如 `npm_config_prefix`），多出的行会让它失败。GitHub runner 上没这个问题，只在装了 nvm 的开发机上出现。2026-12-21 补充：在装了 nvm 的云端 Linux 虚拟机上，用 `pnpm test`、`pnpm exec vitest` 跑它是通过的，用 `npx vitest` 跑才失败：`npx` 给子进程设了 `npm_config_prefix`，nvm 加载时为此多打两行。 | 断言改成只看目标行，或给测试用的 shell 传 `--noprofile --norc`。 |
| 2026-11-08 | Release / Windows | Windows 便携 ZIP 的 EXE 仍保留 Electron 资源。2026-12-17 核对 `57f15b07` 成品，FileDescription 和 ProductName 为 Electron，FileVersion 为 45.2.3，应用和清单为 `0.2.0-rc.1`。尚无 Authenticode 签名，可能出现系统信誉检查提示。 | 按发行需求接入 Windows 图标、版本资源及签名，使用实际成品核对属性和签名。签名需要在具备证书的发布环境执行。 |
| 2026-11-10 | Release / macOS 签名 | 配了 `ACTSPACE_MAC_CODESIGN_IDENTITY` 时，`release-package.sh` 会给随包 Python 逐个签名（`.so` / `.dylib`，解释器带 `scripts/python-runtime/entitlements.plist`），签完再跑 `verify-python-runtime.mjs` 和 `codesign --verify`。这一段没执行过：`release.yml` 至今只在 PR 上跑过，每次这个变量都是空的，macOS 包的 manifest 是 `signed: false`。 | 第一次配 Developer ID 证书打包时，看签名之后的 `verify-python-runtime.mjs` 这一步过不过；不过就按报错调 entitlements 或签名顺序。 |
| 2026-11-08 | Release | 四个平台的完整产物经 Actions artifact 中转到 Release（每次 tag 约 700 MB，保留 1 天）；若将来 artifact 配额紧张，评估缩短中转保留时间，并维持仅最终发布任务有写权限。 | 观察 Settings › Billing 的 Actions storage，超过一半再改。 |
| 2026-11-09 | CI / `build` job | `ci.yml` 的 `build` job 和 `release-package.sh` 仍走逐包 `pnpm --filter ... build`，没有接 `setup-workspace` 的 `tsc -b` 缓存（原因见 `docs/histories/2026-11/20261109-1400-ci-speedup.md`）。`build` 不是最长的 job，而且 release 链需要确认 `tsc -b` 产物与逐包 build 完全等价（esbuild 包、prompts 拷贝、默认 harness）才能换。2026-11-13 更新：`pnpm build` 不再把同一批包构建两遍后（`docs/histories/2026-11/20261114-0215-ci-speedup-round2.md`），`build` 在 PR 上从约 150 s 降到 82–125 s（八轮实测，随 runner 快慢变），和最慢的一片桌面端测试、CodeQL 的 JS 分析在同一水平；其中逐包构建占 39–60 s，`release.yml` 的每个平台和 `pnpm package:agent-cli` 也各付一遍。同日比对过两种方式在 CLI 依赖闭包（1885 个文件）和 desktop 依赖闭包（1909 个文件）上的产物：共有文件的哈希全部相同；逐包 build 多一个 `packages/context/context-compaction/dist/OPEN_CODE_LICENSE.txt`（该包 `build` 脚本拷贝的许可证，`tsc -b` 不产生），`tsc -b` 多出各包 `dist/` 里的 `.tsbuildinfo`。 | PR 上的 `build` 验证的就是发布用的这条逐包构建链，只把这一个 job 换成 `tsc -b` 等于少验一条路径，要换得连 release 链一起换：先让 `tsc -b` 那条路径也拷贝上面那个许可证文件、发布包里不带 `.tsbuildinfo`，再比对一次 renderer 和 Electron 主进程的产物。 |
| 2026-11-08 | Release / 首次实发 | 合并后自动公开桌面版本的完整流程尚未在远端实发验证。 | 首次自动发布时按 `docs/CICD.md` 核对标签指向、Pre-release 或 Latest 标记、六个应用包、来源证明、清单、SBOM 与校验和。 |
| 2026-11-08 | Electron 45 | 升到 Electron 45 后只在 Linux 的 `xvfb` 下用 CDP 验过启动和 preload 桥；macOS 真实桌面上的窗口、审批弹层、保存再读回 API key、图片和文件的三种复制粘贴没有走查记录。 | 下次 macOS 实机验收时顺带走一遍。 |
| 2026-11-01 | 文档检查 | 能力目录 README 里「包之间怎么连」一节靠人工同步，`check-package-readmes` 不核对依赖方向。包表的类别、默认两列已经不在这一条里：2026-12-22 起它们对照源码里的插件清单（`scripts/plugin-catalog-source.mjs`），不装依赖、不构建也核对，必需的「仓库基础检查」里生效（`docs/histories/2026-12/20261222-2040-readme-check-from-source.md`）。 | 没有排期。要核对的话，谁用谁的服务在各包 manifest 的 `injects` 和 `contributions.services` 里。 |
| 2026-11-09 | 测试环境 / 增量刷新 | `session-persistence-jsonl` 的 `refresh` 在文件大小不变时只比 `dev:ino:birthtimeMs:size:mtimeMs:ctimeMs`，同一个时间戳粒度内的等长改写会被当成没变。`refresh.test.ts > same-size rewrite falls back to a full read` 因此在部分机器上失败（`expected 'unchanged' to be 'replaced'`，2026-11-14 在云端 Linux VM 上复现），GitHub runner 上通过。 | 先让用例不依赖时间戳粒度；日志正常只追加，等长改写只会来自外部改文件，要不要给这种情况加内容校验另行决定。 |
| 2026-11-14 | CI / 包测试 | `main` 上 `CI` 的「包测试」连续两次失败，失败的用例不同，都是 2026-11-12 子智能体简化带进来的、和等待时间有关的用例：`bf566305` 那次是 `packages/subagent/subagent` 的 `external.test.ts > runs a Codex task in the background, records it like any subagent and notifies the parent`（`expected [] to deeply equal ['root']`）；`d0ca51c7` 那次是 `packages/shell/tool-shell` 的 `node-ports.test.ts > runs subagent commands in the foreground and kills them at the time limit`（`expected 'failed' to be 'completed'`）。 | 两条用例各自在 runner 上反复跑，分清是测试里的等待太紧还是产品逻辑有竞态，再修。 |
| 2026-12-19 | 构建 / 前端包体积 | 启动预算（`pnpm check:startup-budget`）给桌面渲染端和 Web 的首屏 JS、CSS 设了上限，超过才失败。三样东西不在检查里：懒加载分块的大小；没登记在预算 `renderer.singleCopy` 里的库被打进两份（现在只登记了 highlight.js，Web 端一个都没登记）；上限以内的慢慢变大（首屏 JS 的上限比登记时多 3%，桌面端约 52 kB；CSS 多 5%）。 | 懒加载分块里查出重复依赖时把那个库登记进 `singleCopy`；分块明显变大时再给分块总量加上限。每次调高上限时在 PR 里写明多出来的是什么。 |
| 2026-12-20 | 构建 / 安装包体积 | 只有渲染端用的库不再装进安装包、评估用的 Linux 命令行包从两份并成一份之后（Linux x64 的下载包，CI 打出来 285 MB；本机实测约 287 MB，解开约 743 MB），查出来的两处。① 桌面端自己的 `node_modules`。2026-12-21 桌面端不再依赖 `@actspace/agent-host`（主进程用的三个函数搬到 `@actspace/host-lock`，见 `docs/histories/2026-12/20261221-2234-desktop-host-lock.md`），同一个干净工作区里改前改后各打一次：59.0 MB、5,487 个文件、140 个包 → 23.3 MB、595 个文件、24 个包，模型 SDK 不装了。剩下的 23.3 MB 里，从主进程和 preload 的编译产物沿 import 静态能走到的只有 0.8 MB、153 个文件；走不到的有 15 个包、21.6 MB，其中 `typescript` 19.9 MB。大头有两个来路。一是 `@actspace/cordis-adapter` 和它的依赖（`typescript`、cordis 的几个包、`js-yaml`）：`@actspace/sandbox`、`@actspace/session-persistence-jsonl`、`@actspace/session-journal` 的 `dependencies` 里都有它，主进程只用这三个包里不引它的入口（`@actspace/sandbox/node-ports`，JSONL 的 `writer-lease` 和 `process-start`，日志包的 `errors`），而 `pnpm deploy` 按包的 `dependencies` 装，不看引的是哪个入口。二是 `@actspace/context-texts` 和它用的 `yaml`（共 0.6 MB）：根 `package.json` 的 `dependencies` 里有它，`pnpm deploy --legacy` 把根项目的生产依赖也放进了部署目录，没有任何包引用。同样的包在 `service/node_modules` 里还有一份，那一份才是本机服务在用的。② 在跑过 `pnpm build:deps`（增量构建，`tsc -b`）的工作区里打包，各包的 `dist/.tsbuildinfo` 会被带进安装包：实测 136 个文件、10.7 MB。评估用的 Linux 命令行包（`scripts/package-agent-cli.mjs`）也一样：本机打出来多带 98 个，每份 37.8 MB，CI 打的是 35.5 MB。CI 是干净检出后直接打包，没有这些文件，所以只影响本机打包和本机量体积。 | ① 剩下的 21.6 MB 有两种去法，要用户定。一种是把主进程用的这几样（找随包 nono 的两个函数、写入租约、`SessionError`）放到不依赖 `cordis-adapter` 的包里，桌面端的生产依赖里就没有 `@actspace/sandbox`、JSONL 包和日志包了；写入租约的用例和存储的用例混在 `storage.test.ts`、`recovery-boundaries.test.ts` 里，要一起拆。另一种是不动包的划分，打包时按编译产物的引用删掉走不到的包；`scripts/check-desktop-runtime.mjs` 的部署模式能核对删完之后引用都还解析得到，但它只认字面量的 `require` 和 `import`。哪种做完都要改 `scripts/test/desktop-runtime.test.mjs` 里的名单。根 `package.json` 那一条另外查：`@actspace/context-texts` 该不该在根项目的 `dependencies` 里。② `scripts/prune-deploy-dir.sh` 里删掉 `*.tsbuildinfo`，`scripts/package-agent-cli.mjs` 压包之前也删掉。量安装包体积时，改前改后要在同一个、没跑过别的构建的工作区路径里各打一次。 |
| 2026-12-19 | renderer 测试 / 报错守卫 | `apps/desktop/src/renderer/test/setup.ts` 接的报错守卫只管 `console.error`，不管 `console.warn`；renderer 全套件现在有 4 条 warn，都是「Approval decision was not accepted」。用例结束时还在路上的更新，守卫只查由 Promise 串起来的那一类（界面卸载前先让出微任务），计时器、`requestAnimationFrame`、懒加载组件的结果不查。把那次等待临时改成等 50 毫秒的计时器跑全量，有 29 个用例因为后一类报 act 警告，每次报出来的不完全一样：进入动画的那一帧、流式文字的逐帧输出、按帧合并的会话事件、子智能体面板的定时刷新、`React.lazy` 的分块，分布在 `app-new-session-agent`、`app-workbench-context`、`app-worktree-create`、`composer`、`composer-ime`、`composer-slash-menu`、`model-settings`、`render-isolation`、`right-panel-object-menu`、`right-panel-remote`、`right-panel-side-chat`、`session-ime`、`settings-archive-open`、`space-entry`、`user-message` 这些测试文件里。平时不报，是因为界面先卸载：组件卸载时取消了自己的计时器和动画帧，按帧合并的事件和懒加载的结果到的时候界面已经不在了。 | 升级 React、Radix、Vitest 或 Testing Library 后这些用例报 act 警告时，按 [bridge 与 mock 规范](../design-docs/frontend/front-preload-bridge与mock规范.md) §8，用 `findBy*` / `waitFor` 等界面上的结果。warn 里出现过真问题时，再把 `console.warn` 也纳入守卫。 |
| 2026-12-23 | 依赖 / `pnpm.overrides` | 根 `package.json` 里的 `domutils: 4.1.2` 越过了 `css-select 6.0.0` 声明的 `^3.2.2`，换的是大版本（OSV 的 6 条通告从 4.1.0 起才修复，见 `docs/histories/2026-12/20261223-1317-fix-osv-domutils.md`）。它只经 `astro → svgo → css-select` 进来：SVGO 调 css-select 时传自己的适配器，官网也没有打开 SVG 优化，所以现在 `domutils` 只被加载、它的函数一个都不会被调用，官网产物改前改后逐字节相同。`css-select 7.0.0` 已经自己依赖 `domutils ^4`，但最新的 `svgo 4.1.0` 还停在 `css-select ^6`。 | `svgo` 换到 `css-select 7` 以上、锁文件里不再有要求 `domutils ^3` 的包之后，删掉这一行 override。在那之前升级 astro 或 svgo、或者给官网打开 SVG 优化时，重新比一次官网产物。 |

## 测试套件遗留

2026-12-19 给测试套件加完整性检查、性能守卫和启动预算（history `20261219-1530-test-suite-guards.md`）时查出来、这一轮没有处理的缺口。前两条同时登记在 `scripts/test-suite-manifest.json` 里，解决一条就删一条登记。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-19 | 测试 / 手动开关 | 7 组用例靠环境变量打开，没有 workflow 设这些变量（清单的 `envGates` 里写了 `manual` 的那几条）。它们要真实音频设备、支持 PSEC 的 Windows、解压好的安装包、付费账号，或者会把磁盘写满，只能手动跑。要真实音频设备的那一组在 `speech-playback.test.ts` 里，它也是清单 `platformUncovered` 里剩下的唯一一个文件。 | 列进发布前的人工验收清单。 |
| 2026-12-19 | 测试 / 渲染端 | `editor-poc.test.tsx` 的输入法用例在 jsdom 中仍跳过。触发工程检查时，[CI](../../.github/workflows/ci.yml) 的浏览器回归覆盖长会话滚动、Composer 加号面板、文件授权范围弹层和控件边界，另有截图对比和 axe 检查。[原生测试](../../scripts/test/platform.test.mjs)覆盖不可用数据目录、窗口挂载、preload 与 Host 就绪、正常退出，Linux 还测主进程启动预算。发消息、打开设置和切换会话仍需按[前端验收指南](../FRONTEND_VERIFICATION.md)走查。 | 选择常用路径在原生启动测试旁补 CDP 冒烟用例，另行记录真实交互覆盖。 |
| 2026-12-21 | 测试 / 手动验收脚本 | 还有两个用 Playwright 的验收脚本没有接进 CI，只能手动跑。① `scripts/acceptance/desktop-layout.mjs`（11 档宽度、5 档缩放、浅深两套主题下的工作台布局和设置导航）：2026-12-21 在 `main` 上跑通过，4 核机器上 43 秒；它要先另起一个 `dev:renderer`，`playwright-core` 靠 `NODE_PATH` 从仓库外找。② `apps/desktop/scripts/verify-trajectory-electron.mjs`（真实 Electron 里的轨迹页、preload 和 IPC）：在 `main` 上已经跑不起来，写会话夹具时就报 `Surface operation must not carry a node (old Session format)`，还没走到启动 Electron 那一步；它仍然靠 `ACTSPACE_PLAYWRIGHT_MODULE` 找 Playwright。 | ① 让脚本自己起开发服务器、直接用 desktop 的 `playwright-core`，加进「桌面端浏览器回归」。② 按现在的 Session 格式重写夹具，跑通之后再决定要不要放到 `build` 的 Electron 用例旁边；不打算维护就删掉。 |
| 2026-12-19 | 测试 / git 配置 | `pnpm test` 用 `GIT_CONFIG_GLOBAL` 给各包的测试隔离了用户级 git 配置。直接跑 `pnpm --filter @actspace/workspace test`（以及别的会真的执行 `git commit` 的包）没有隔离：开发机开了提交签名或 fsmonitor 时，这些用例会慢到超时。桌面端是在自己的 `src/main/test/setup.ts` 里隔离的。这个隔离还漏了一种情况：经产品自己的 `runGitCommand` 起的 git 拿不到它，因为 `hostChildEnv` 只放行名单里的环境变量，`GIT_CONFIG_GLOBAL` 不在名单里。在开了 SSH 提交签名的机器上用 `pnpm test` 跑 `@actspace/workspace`，提交照样走签名：跑完后临时目录里留下 6 个 git 签名时写的 `.git_signing_key_tmp*`。 | 把隔离挪进这些包自己的 Vitest setup 文件，入口就不用再管。经 `runGitCommand` 的那些用例要换一种隔离办法：`HOME` 在放行名单里，测试可以把它指到一个空目录。 |
| 2026-12-22 | 测试 / 耗时 | 2026-12-22 在 `main` 的 `05700069` 上重新量（4 核 16 GB 的云端 Linux 机器，Vitest 5.1.2；量法和全部数字见 `docs/histories/2026-12/20261222-2014-test-duration-remeasure.md`）。全量 `pnpm test` 约 13 分钟（120 个单元，12 分 56 秒），2026-12-19 是约 23 分钟。这三天 `pnpm test` 怎么分批、同时跑几个没有改过，快下来的是用例本身，有两处，各占多少没有分开量。性能清单「启动」S1（2026-12-20）之后，Host 启动和原地应用插件修改不再重新解析内置插件的模块，启动真实 Host 的用例都跟着快了。桌面端的测试也快了（不渲染组件的改到 node 里跑，要 DOM 的换到 vmForks 池，换池前后桌面端一遍约 227 秒和 133 秒），见下一行「测试 / 渲染端耗时」。**脚本那一段**（`pnpm test:scripts`：各项 `check:*` 加 `scripts/test/` 下的 569 条用例）5 分 17 秒。77 个文件 4 个同时跑，各文件耗时加起来 895 秒，最长的三个占 59%：`host-roundtrip-process.test.mjs` 295 秒（35 条用例各启动一次 Host；单独跑 225 秒，12-19 是 507 秒）、`plugin-edit-process.test.mjs` 140 秒、`desktop-forwarding.test.mjs` 96 秒。一个文件里的用例是一条接一条跑的，所以这一段再怎么并行也快不过最长的那个文件。**各包**合起来 7 分 39 秒。每个包单独跑了两遍，第二遍先删掉 Vitest 的转换缓存，两遍的总数相差不到 3%，下面是第二遍的数字：104 个包、1,102 个 Vitest 测试文件、9,937 条用例，文件耗时加起来 943 秒，最慢的 10 个文件占 43%（12-19 是 1,064 个文件、54%）。四个包占了 86%：`apps/desktop` 279 秒（369 个文件）、`plugin-manager` 247 秒（17 个文件）、`runtime` 227 秒（67 个文件）、`apps/cli` 61 秒。最慢的文件：`runtime` 的 `src/harness/plugin-roundtrip.test.ts` 115 秒（默认 Harness 的每个条目一条用例，现在 49 条，平均每条 2.3 秒；占全部文件耗时的 12%，12-19 是 21%），`plugin-manager` 的 `passive.test.ts` 73 秒（25 条）、`edits.test.ts` 56 秒（23 条）、`agents.test.ts` 30 秒，`apps/cli` 的 `check-command.test.ts` 31 秒。**CI**（同一个提交的那一轮）：「包测试」两片的测试步骤 227 秒和 253 秒，「仓库脚本与进程级测试」313 秒，「桌面端测试」三片 58～73 秒。`plugin-manager` 192 秒，现在是最慢的包（`passive.test.ts` 113 秒、`edits.test.ts` 86 秒、`agents.test.ts` 45 秒）；`runtime` 179 秒（12-19 是 360 秒），其中 `plugin-roundtrip.test.ts` 150 秒（原来 295 秒）；`apps/cli` 99 秒（原来 181 秒），其中 `check-command.test.ts` 89 秒（原来 174 秒）。2026-11-13 时 `runtime` 和 `apps/cli` 各 20 秒上下。`runtime` 依赖 98 个包，所以 `pnpm test:changed` 改任何一个插件包都会带上它。**现在慢在哪**（CPU 采样，单个 worker）。`passive.test.ts` 的 68 秒里，40% 停在启动子进程这一步上：25 条用例一共起了 4,537 次 git，平均每条 181 次，每次主线程停约 6 毫秒（夹具建仓库和产品代码 `harness-repo` 起的都算在里面，没有分开数）；34% 是插件修改的类型检查（`packages/harness-evolution/plugin-manager/src/build.ts` 的 `checkTypes`），它每次都新建一个 TypeScript Program，把类型声明重新解析一遍，解析占了其中一小半。`plugin-roundtrip.test.ts` 的 96 秒里，38% 是主线程在等（子进程和文件读写，没有再往下分），19% 是同一个 `checkTypes`，6% 是启动 git。这两处都是产品代码：用户让 Agent 改一次插件也要走。这些用例启动真实的 Host，机器的 CPU 被占满时 `session-copy-safe`、`context-bundle`、`inspect-context`、`in-place-tools` 的钩子会撞 30～60 秒的时限，`pnpm test` 为此把并发限在 CPU 数以内。 | 三件都还没做，先后没有定。① `checkTypes` 把解析过的类型声明在进程里留着，下一次检查接着用（声明目录的内容变了要作废）。做之前先量检查一次插件修改在 Host 里要多久。② 数清楚 git 起了多少次：夹具建一个仓库起多少次，产品代码提交一次修改、读一次审查各起多少次，有没有对同一个引用重复读。③ 把 `host-roundtrip-process.test.mjs` 拆成两三个文件，让它们同时跑；拆之前先看几个文件同时各启动一个 Host 时有没有用例撞时限。`logs/test/last/timings.txt` 有每个单元的耗时，可以据此给单个包的测试时间设上限。 |
| 2026-12-21 | 测试 / 渲染端耗时 | 不渲染组件的 `.test.ts` 改到 node 里之后（`docs/histories/2026-12/20261221-2045-renderer-test-speed.md`），桌面端测试的时间几乎都在要 DOM 的文件上（现在 244 个）。2026-12-22 升级到 Vitest 5.1，这些文件换到 vmForks 池（`docs/histories/2026-12/20261222-1800-vitest-5-upgrade.md`）：桌面端测试一遍（369 个文件）在 4 核机器上、转译缓存是空的时约 133 秒，换池之前约 227 秒；各 worker 累计的时间里，起 jsdom 环境从 17% 降到 2%，用例本身占 74%。代价是内存：各进程常驻内存合计的峰值约 3.3 GB（换池之前约 2.2 GB），靠配置根上的 `vmMemoryLimit: "800MB"` 压着，不设时量到约 5 GB。macOS、Windows 上没有跑过 vm 池，CI 只在 Linux 上跑这些测试。还能省的有两处。① **jsdom**：2026-12-23 升到 31.3（`docs/histories/2026-12/20261223-0855-follow-bottom-jsdom31-cn-rewrite.md`）。27.4 的 `getComputedStyle` 比 26.1 慢一倍，31.3 把这部分时间还回来了：同一棵代码、Vitest 5.1.2、vm 池下交替各量两遍，31.3 是 100.5、101.2 秒，27.4 是 129.2、130.7 秒（快约 29 秒、22%）。留下一处垫片：Vitest 5.1 的 jsdom 环境给 `URL.createObjectURL` 垫了一层，要把 jsdom 的 `Blob` 转成 Node 的，靠 jsdom 内部的 `implForWrapper`，按 `jsdom/lib/generated/idl/utils.js`、`jsdom/lib/jsdom/living/generated/utils.js` 两个路径去找；jsdom 31 把这个文件改名成了 `webidl2js-api.js`，找不到就抛「Vitest cannot read the bytes of a jsdom Blob」（Vitest 5.1.2 和 5.2.0-beta.3 找的都还是旧路径）。`apps/desktop/src/renderer/test/setup-dom.ts` 接住这一种错，发一个不重复的 `blob:` 地址，不读字节。Vitest 的同一层垫片也管 `Request` 的 `Blob`、`FormData` 请求体，现在没有用例用到，用到时会抛同一个错。jsdom 31.3 声明要 Node 22.22.2 以上（或 24.15 以上），本机和 CI 现在是 22.24。② **每个要 DOM 的文件的 setup**：换池之前量的是每个文件约 0.35 秒，其中 mock bridge 约 0.15 秒、Radix Tooltip 约 0.07 秒、jest-dom 约 0.04 秒；换池之后 setup 在累计时间里占 6%。量过、没有用的（Vitest 4 上，同一批 60 个文件，基线 38.8、39.7 秒）：Node 的编译缓存 40.8 秒，线程池（`--pool=threads`）39.0 秒；线程池加编译缓存 36.7 秒，只量了一次，没有再追。 | jsdom 的垫片：升级 Vitest 时把 `setup-dom.ts` 里 `URL.createObjectURL` 那一段去掉，跑 `test/setup-dom-environment.test.ts`，两条用例还过就说明 Vitest 已经能读 jsdom 31 的 `Blob`，垫片可以删。mock bridge 的 0.15 秒可以试试改成用例第一次用到时才加载。在 macOS 或 Windows 上跑渲染端测试，遇到只在 vm 池里有的问题时，先加 `--pool=forks` 绕过，再回来登记。 |
| 2026-12-22 | 测试 / 冷加载 | `apps/desktop/src/renderer/test/main-bridge-install.test.ts` 的「renders a fatal page instead of the App when a production build has no bridge」在用例里 `import("../main")`，整个 App 的冷加载算在这条用例自己的时间里，默认超时 5 秒。2026-12-22 要 DOM 的测试换到 vmForks 池之后，这一条不紧了：转译缓存是空的时单独跑 0.73–0.77 秒，三个分片里约 0.2 秒，限到两个核是 0.44 秒（4 核机器空闲时量的，单独跑量了三遍）。但加 `--pool=forks` 单独跑仍是 2.5–2.6 秒，和换池之前一样；CI 的机器之间快慢能差到 1.6–1.75 倍。哪天这些测试换回 forks 池，它又成了那一片里第一个加载 App 的，就可能偶发超时（`docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md` 说的那一类）。 | 换回 forks 池之前先处理：把冷加载挪出这条用例的计时，比如在 `beforeAll` 里先把 App 模块加载一遍（钩子有自己的时限）。不要直接调大这一条的超时：放宽超时要先问用户。改完按那篇学习文档比一遍各片里每条用例的耗时。 |
| 2026-12-23 | 测试 / 渲染端用例对先后顺序的依赖 | 修「资源占用」测试的偶发失败时（`docs/histories/2026-12/20261223-1947-resource-usage-test-race.md`），换了一份调度器把渲染端整套跑了两遍：act 之外的每次提交之后都让出，后面的任务排到已经排下的计时器后面（办法见[学习文档](../learnings/2026-12/element-appeared-before-its-effects-ran.md)）。除了修掉的两条，另有 11 个文件的 17 条两遍都失败，还有 1 条只在一遍里失败，清单在那篇 history 里。它们在正常的调度器下全部通过；这个条件比真实情况苛刻得多，没有逐条查它们在真实环境里碰不碰得上。2026-12-22 以来 main 的 CI 上，这 18 条里只有一条失败过：`apps/desktop/src/renderer/test/computer-use-approval.test.tsx` 的「restores the actual approval in App…」（`7cadb4987`，第一步等「始终允许」按钮等满 1 秒）。它在上面的条件下失败在另一行，不是同一处，所以这次的扫描没有解释那一次；第一步等的按钮在 `React.lazy` 的 `ComputerUseLine` 里，之后按冷加载处理，给那一次等待写了 10 秒上限（按日志推断，没有复现）。 | 哪一条在 CI 上真的失败了，先按那篇学习文档的办法确认是不是这一类，再改那一条的等待，不要直接调大超时。要不要把 18 条都改掉、要不要让 mock bridge 的 `emit` 在没有订阅者时报错、要不要把这份调度器做成随手能跑的检查，都还没定。 |
| 2026-12-19 | 测试 / 覆盖率 | `pnpm test:coverage` 的数字只算每个包自己的 Vitest 测试跑到的自己的源码，别的包的测试（经 `dist`）和 `scripts/test` 下的进程级测试跑到的不算。2026-12-19 全量：语句 81.1%、分支 73.7%、函数 80.6%；2,001 个源文件里有 87 个（2,197 条语句）是 0%。其中进程入口（`apps/desktop/src/main/index.ts`、`apps/cli/src/runtime-v2/host.ts` 和 `host-command.ts`）由进程级测试启动，只是没算进来；worker 线程文件（`session-persistence-jsonl` 的 `query-reader-worker.ts`、`workspace` 的 `review-git-worker.ts`）也是 0%，没有核对是没测还是没算。`desktop` 之外没测到的语句最多的是 `connections`（49.6%，1,276 条）、`stats-read-model`（73.0%，1,033 条）、`site`（27.7%，824 条）。之前按测试行数之比点名的 `shared` 是 82.3%，行数之比不准。 | 先看 `connections` 的数字低是真的没测，还是靠别的包在测。要把跨包和进程级的也算进来，得让所有进程都写 V8 覆盖率（`NODE_V8_COVERAGE`），再按 source map 合回 `src`，没有试过。 |
| 2026-12-19 | CI / 合并闸门 | `main` 的 ruleset 只把 `仓库基础检查` 设成了必需检查，`CI 汇总`（lint、类型检查、全部测试、三端构建）没有设。Agent 的 PR 又都是维护者绕过评审规则合并的，绕过时必需检查也不拦：#135 合并时 `仓库基础检查` 已经失败。最近合并的 30 个 PR（2026-11-16 到 12-19）里，4 个的 `CI 汇总` 最后是红的：#135、#136 合并时已经红了，#163、#165 在 CI 跑完前合并、之后红在偶发失败上，其中一条（A11）背后是产品里的竞态。另有 3 个（#137、#141、#155）也在 `CI 汇总` 跑完前合并，最后是绿的。2026-12-20 到 12-23 又有一批红着合并的：#249 让 `main` 连着红了几次（装包名单、启动预算），#256 才修好，期间合并的 PR 都看不出自己有没有问题；事后审查在 #249 里又找到两处缺陷（`docs/histories/2026-12/20261223-2045-post-merge-ci-aftermath.md`）。同期 `CI 汇总` 还常因为 GitHub 没分到 macOS arm64 机器而红（`not acquired by Runner`，约 15 分钟后取消），设成必需检查后遇到这种要重跑那一个 job。 | 都要维护者在仓库设置里做，Agent 改不了。顺序：先把 `CI 汇总` 加进必需检查（见 `docs/CICD.md`「哪些 check 可以设为必需」）；2026-12-18 到 12-19 在 CI 上见到的这几条偶发失败已经修了（A11 的竞态、渲染端测试跑完后才触发的计时器、两条等待方式不对的用例、PowerShell 探测超时、启动 Host 的用例抢端口），必需检查不会再被它们卡住。再让绿的 PR 不用绕过就能合并，绕过才成为例外——把必需的批准数改成 0，或者让 Agent 用独立账号提 PR、由维护者批准。 |
| 2026-12-19 | 守卫 / 放宽要同意 | 测试清单、各项检查的基线、性能守卫、启动预算都规定「只能收紧，放宽要用户同意」。PR 上的「守卫数据检查」（`guard-data.yml`）会在这些数据被放宽时失败并列出放宽了什么，维护者加 `允许放宽守卫` 标签后通过。检查脚本里的例外名单多一项、代码里多一处 `perf-allow`、`test:scripts` 或 `scripts/ci.sh` 少跑一项检查，它也报。还剩三处没有管住：它还不是必需检查，失败了不挡合并；Agent 的 PR 用的是维护者自己的账号，GitHub 上分不出标签是谁加的，「Agent 不自己加标签」靠约定，代码所有者评审也因此用不上（GitHub 不允许批准自己提的 PR，见 `docs/CICD.md` 的「代码所有者」）；守卫测试里的断言被改松、检查脚本里名单之外的改动（规则、扫描范围、写在判断里的豁免）、工作流文件里拿掉一步、`typecheck` / `lint` / `test` 这几条脚本被改，它都看不出来，完整的列表在 `docs/CICD.md` 的「守卫数据检查」末尾。 | 维护者在 ruleset 里把「守卫数据检查」加为必需检查。要真正的强制，让 Agent 用独立的机器账号或 GitHub App 提 PR，再打开 Require review from Code Owners。工作流里被拿掉的步骤和其余入口脚本可以接着加进同一个检查，要先想好怎么不对发布工作流的日常改动误报。 |
| 2026-12-22 | 测试 / 截图比对与 axe 的范围 | `test:visual` 和 `test:a11y`（[前端验证约定](../FRONTEND_VERIFICATION.md)「截图比对与可访问性检查」）只开 7 个静止的场景：空态、长会话（宽、窄）、审批卡、轮尾交付、侧栏、设置 › 通用。没有覆盖的：设置的其余分区、使用统计和 Harness 统计、轨迹视图、右侧面板、Space、子 Agent 与后台任务、Deep Search 和文档工具行；所有要点开才有的状态（菜单、弹层、悬停、对话框）；聊天正文的全元素排版（`markdown` 场景默认打开的是流式回放，截到哪一帧不一定，收不了）。另外三件跟环境有关：基线只能在 Linux x64 上出，macOS 和 Windows 上改了界面要等 CI 画完再用 `--accept` 收；`playwright-core` 一升级浏览器就换，基线要重出，所以 Dependabot 不再自动升它；跨机器逐像素一致的数据只有三组：基线是在 Ubuntu 24.04、Xeon 上出的，CI 的 `ubuntu-26.04` 镜像在 Xeon Platinum 8573C 和 AMD EPYC 9V45 上各跑过一次，14 张全部相同；runner 的 CPU 型号不由仓库定，别的型号和以后的镜像没有数据。 | 改到哪块界面、现有场景又守不住时再加场景，不一次铺开（每个场景两张图，公共外观一改全部要换）。要收 `markdown`，先给它加一个只显示历史那一条、不起流式回放的参数。要点开的状态按需在 `SCENES` 的 `ready` 里点开。CI 上出现「没改界面却只差一两级颜色」的失败时，先看日志第一行的 Chromium 版本和 CPU 型号，确认是环境造成的再考虑给 `visual-compare.mjs` 加容差，并写明放掉了什么。 |

## 代码库审查修复遗留

这里保留 2026-11-10 [代码库审查](../histories/2026-11/20261110-1950-review-fixes-session-host-web-shell.md)和后续复查发现的工具实现问题。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 文件编辑 | `tool-fs-write` 的 `edit_file` 单次删除行尾会吞掉后续 LF。CRLF、批量和跨行整行删除可留下空行。已在临时文件上复现，见[换行边界样例](../learnings/2026-06/20260602-text-delete-and-diff-hunks.md)。 | 确认整行删除对批量及跨行匹配的约定，修复行尾拼接并覆盖 LF、CRLF、文件末尾和差异计数。 |
| 2026-11-10 | 图片生成 / 下载地址检查 | `packages/image/tool-image-generation/src/node-ports.ts` 的 `downloadImage` 自己有一份公网地址检查，是 `web_fetch` 修之前的写法：检查时解析一次域名、`fetch` 再解析一次；带方括号的 IPv6 主机名被当成域名；域名解析出 `::ffff:7f00:1` 这种写法的回环地址时判成公网。网址来自用户配置的图片服务商的响应，不是模型给的。 | 把 `packages/web/tool-web/src/public-request.ts` 的地址检查和固定地址的请求抽到两个包都能用的位置，`downloadImage` 改用它。 |
| 2026-11-10 | `web_fetch` / 环境代理 | 设置了 `NODE_USE_ENV_PROXY=1` 时 `web_fetch` 仍然走 `fetch`：连的是代理，目标域名由代理解析，固定不了地址，检查的地址和代理实际连的地址可以不同。 | 需要时改成自己向代理发 `CONNECT` 到检查过的地址；先确认有没有用户在这种配置下使用。 |
| 2026-11-10 | Agent Host / 产物错误 | `NodeArtifactStore` 在产物不存在、产物不属于这个会话时抛普通 `Error`，设备收到的是 -32603 `Host operation failed`，看不出是哪种情况（Host 日志里有）。 | 这两种情况改抛 `HostError`（`NOT_FOUND`、`FORBIDDEN`）。 |
| 2026-11-14 | 构建配置 / `baseUrl` | `tsconfig.base.json` 的 `"baseUrl": "."` 让声明文件里出现 `import("packages/…/dist/x.js")` 这种以仓库根目录为起点的路径（2026-11-14 时 634 个声明文件里 4 处）。apps 解析不到，那个类型悄悄变成 `any`，`skipLibCheck` 下不报错。审查修复计划里的 PR 9，没有做。 | 去掉 `baseUrl`，重新构建后在 `dist/**/*.d.ts` 里搜 `import("packages/` 确认为 0。 |
| 2026-11-10 | 格式化 | 审查修复计划里的 PR 8（全量格式化、CI 加格式检查、`.git-blame-ignore-revs`）没有做。现行约定是格式化不强制、不进 CI，见 `docs/coding-standards/lint-conventions.md`。 | 要强制时挑没有大 PR 并行的时候做：全量格式化单独一个提交并登记到 `.git-blame-ignore-revs`。 |
| 2026-11-09 | `@actspace/shared` / 入口与拆包 | 契约分层只做了第一步（按领域拆文件、加边界规则，#75）。没评估的两项：`apps/desktop` 要不要改成从 `@actspace/shared/ipc` 这类子入口引用；被后端包引用的部分（模型目录、上下文估算、Harness 统计）和只被客户端引用的部分（IPC、会话投影、设置快照）要不要拆成两个包。 | 子入口只影响可读性，没人提就不做。拆包要改 45 个左右的 `package.json`，挑没有大 PR 并行的时候单独立项。 |
| 2026-11-13 | LLM 重试 / `LlmRetryScope` | `agent-llm-core-pi.md` §13 设计的 `LlmRetryScope`（一个 lease 覆盖一个逻辑请求的全部尝试和退避等待）没有实现。现在每次尝试的 lease 在它的流结束时归还，重试时重新取一次；退避期间 registration 被完整注销的话，重试报 `LLM registration … is disposed.`，这一步失败。生产里走不到：路由随 Harness generation 一起注册和注销，进行中的 Run 持有那个 generation 的 lease。直接使用 `LlmService` 并自己注销路由的调用方没有这层保护。见[当前实现与目标](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md#13-重试-generation-所有权)。 | 出现不经 Harness 就使用带重试的 LLM 调用的地方，或者 Run 持有 generation lease 的做法要改时，在 `llm-service` 里实现 `LlmRetryScope`，并补 §13 的回归测试（退避期间旧 registration 被注销）。 |
| 2026-11-13 | Agent Loop / `llm/stream` 钩子 | `llm/stream` 钩子在派发之后抛错时，那条已经派发的流没有人读，也没有人中止：路由的 lease 会归还，但这次请求要等回合被中止或 Provider 那边结束才停。适配器拿到的是整个回合共用的 signal，没有只属于这一次请求的中止手段；生产适配器也都没有实现 `cancel`。目前没有生产插件注册 `llm/stream` 钩子。 | 有插件要注册 `llm/stream` 钩子之前，给每次请求派生自己的 `AbortSignal`（回合的 signal 触发时跟着触发），钩子在派发后抛错时中止这一次请求。 |
| 2026-11-14 | Agent Loop / `agent/pre-step`、`agent/turn-stopping` | 事件规范原来写 `agent/pre-step` 可以「接受、改写或跳过候选 step」，`agent/turn-stopping`「返回第一个继续/停止决策」。Loop 没有实现过这两种能力：`agent/pre-step` 的返回值只写进 `step/start` 的 `metadata`，`agent/turn-stopping` 的返回值没有人读。2026-11-14 给干预点加类型契约时，规范和契约都按代码写了。目前没有生产插件注册这两个干预点。 | 需要让插件跳过一步，或者在一轮结束前让它继续时，先在 `packages/core/agent-loop/src/hooks.ts` 的契约里定下返回值的形状，再让 Loop 读它，规范的表跟着改。 |
| 2026-11-14 | Harness 选择 / Host 契约摘要 | [Runtime](../../packages/core/runtime/src/harness/agent-runtime-plugin.ts)按本次安装准备共享模块和服务版本。[Harness 启动](../../packages/harness-evolution/harness-control/src/service.ts)重新绑定当前契约并校验候选。服务版本仍统一写 1，事件与编解码器产物列表为空，摘要不能证明所有接口变化都可被识别。旧的模块数和遇到摘要差异直接拒绝的描述已不适用。 | 定义共享服务何时提升版本，补接口变化与自定义选择跨版本恢复的验证。启动失败的跳过和回退见[装配规则](../design-docs/agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)。 |
| 2026-11-14 | LLM 兼容传输命名与测试 | [选择规则](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)第 7、14 节已同步。`LegacyProxyWireEngine` 的名称仍易让人以为配置代理就会进入兼容路径。桌面端 `custom-connection-protocol.test.ts` 和 `runtime-v2-thinking-options.test.ts` 模拟的包入口带有未导出的同名键。 | 核对引擎内部代理分支和单测是否保留，修正模拟导出。如改类名，同步 `scripts/check-transitional-names.mjs` 和代理隔离用例。 |
| 2026-11-21 | 任务队列 / 运行被阻塞时无提示 | Harness `acquire` 抛 `RECOVERY_BLOCKED` / `DURABILITY_BLOCKED` / `STORE_LOCKED` 时，`SessionRunManager` 暂停队列并调 `onFailure`，但 `ManagedRuns`（`packages/core/runtime/src/harness/managed-runs.ts`）没把 `onFailure` 传给 `AgentService`，原因不上界面：用户只看到「已暂停」，点「继续发送」立刻又被暂停，只能重启应用。2026-11-21 的「误触发送后发不出消息」就是这样（根因是选择存储租约被误判丢失，已修）。 | 把这类失败作为会话通知送到 renderer，在队列行上写明原因和「重启应用」的出路；可恢复的阻塞（如 `STORE_LOCKED`）继续自动重试。 |

## Web / PWA 客户端遗留

2026-10-17 `apps/web` 首版留下的事项，以及之后登记的远程客户端问题：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | Web 连接提示 | [Web](../design-docs/frontend/front-web-pwa客户端规范.md) 的连接页和设置页即使使用 TLS 仍提示未加密，失败时还可能提示改用 HTTP。 | 按实际目标协议区分提示，覆盖明文、TLS、直连码和来源被拒。 |
| 2026-10-17 | 发布 / Host | web 构建产物没有打进 agent-cli 包，`webRoot` 要手动指向 `apps/web/dist`，服务器部署得先在仓库里构建。 | 发布流程把 `dist` 带进 agent-cli 包，`webRoot` 缺省时默认托管内置页面；配置里显式写 `webRoot` 时仍以配置为准。 |
| 2026-10-17 | 前端 token | `apps/web/src/styles/tokens.css` 是 desktop `tokens.css` 的拷贝，两边靠人工同步。 | 出现第三个消费者（如官网要复用）时，抽成共享包，两端都从包里引入。 |
| 2026-10-17 | web 包体 | 业务代码一个块 325 kB（gzip 64 kB），React / Markdown / 其他依赖已分块；没有按页面懒加载。2026-12-19 复查：模型目录移出后，这个块是 233 kB（gzip 73 kB）。 | 手机首屏变慢时，再把会话详情（Markdown、diff）按路由懒加载。 |
| 2026-10-17 | web 运行计时 | 状态行「运行中 · Ns」从页面第一次看到这个 Run 开始计时，打开页面时已在跑的 Run 会少算。 | Host 的 tasks 快照带上 Run 开始时间后改用它。 |
| 2026-10-18 | web 时间线规则 | 按轮拆分、Worked for 时长、本轮用量行顺序是桌面端 `turns.ts` / `turnUsageModel` 的重写（`apps/web/src/sessions/turn-model.ts`），两边靠测试和人工对齐。 | 把这几段纯函数抽到 `@actspace/client`，desktop 和 web 共用。 |
| 2026-10-17 | Host 列表通知 | Host 每次 projection 更新都发 `sessions-changed`，流式输出时每个片段一次；web 端已改成 300ms 窗口内只刷新一次，但事件本身仍很密。 | Host 侧合并：只在会话元数据（标题、updatedAt 分钟级、归档等）变化时发。 |
| 2026-11-05 | 远程底稿回放测试 | 桌面远程适配器（`remote-hosts/desktop-adapter.ts`）的底稿回放、web 的 `session-observer.ts` 没有自动化测试。 | 给两处各补一条「运行中切走再切回，未定稿文字补回、不重复」的测试。 |
| 2026-12-12 | Web / PWA 多连接 | `apps/web` 会同时连上保存的每个服务，把各处的审批合在一起。服务边界这一轮保留这个行为。 | 按[服务边界决定 28、46](../design-docs/架构优化/03-服务与客户端边界设计.md)改成只连选中的一个服务。经它看其他服务，核对审批的来源和去重。 |

## Browser Use 遗留

2026-11-01 功能减法把浏览器改成默认不加载的可选插件，当时进行中的「Chrome 扩展连接、启动与使用体验闭环」计划（2026-09-28 立项）随之暂停。工程实现已合入，没补完的是 macOS + Google Chrome 上的实机验收：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-11-01 | Chrome 扩展连接 / 实机验收 | 16 个验收点里通过的有 A01 首次启动、A04 自动连接、A07 多 profile、A08 真实对话里使用浏览器；A09 授权、A10 停止与断线只覆盖了一部分（批准、拒绝、等待中停止）。其余各点都还有没覆盖的范围：A02 随包安装、A03 Chrome 引导、A05 晚加载与忙碌 Runtime、A06 再次启动、A11 分层恢复、A12 主动断开、A13 更新回滚、A14 高级开发入口、A15 主题与窄窗口、A16 制品与隐私；其中应用重启后恢复、主动断开跨重启保持验过。 | 把 Browser Use 恢复成默认能力之前重新立项补验。原计划和各验收点的定义用 `git show d0ca51c7:docs/exec-plans/completed/20260928-chrome-connect-experience.md` 查看。 |

## 子智能体与后台任务遗留

2026-11-03 子智能体与后台任务重做、2026-11-12 子智能体简化之后留下的：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 子智能体选模 | [内置委派](../design-docs/collaboration/agent-subagent-runtime.md)的 `tools.ts` 为 `agent`、`agent_fork` 声明了 `model`，构造 `spawn`、`spawnFork` 参数时未传该字段。管理器只有收到模型才走显式选模分支。 | 确认两个入口的显式选模契约，分别覆盖普通、分叉委派以及不可用模型。 |
| 2026-11-03 | 通知文案 | 应用退出导致中断（`lost`）的通知行，展开后显示的是给模型看的英文摘要（`Subagent … was interrupted because the app exited…`）。 | 展开内容给 `lost` 单独写一句中文说明，模型看到的原文不变。 |
| 2026-11-03 | 外部子智能体 / 记录路径 | 按 2026-11-03 的核对，Claude Code 对很长的工作区路径会截断并加哈希；`claudeRecordPath`（`packages/external-engine/engine-driver/src/claude.ts`）只做字符替换，极长路径的工作区里算出来的记录文件路径可能对不上。 | 照 Claude Code 的规则补截断与哈希，用一个超长路径对照。 |
| 2026-11-03 | 外部子智能体 / 进程残留 | Host 被强杀时 Codex / Claude Code 子进程可能留下；下次启动只把那次运行补记成 `lost`，不清理进程。 | 启动外部 CLI 时记 pid，启动时清理上次留下的进程。 |
| 2026-11-12 | 同步子智能体 / 停止 | 同步运行的子智能体不进后台任务登记表，模型不能用 `task_stop` 停它（父会话本来就在等它），只有用户能在界面上停。 | 暂不处理；出现「模型需要中途放弃同步子智能体」的场景再议。 |
| 2026-11-12 | 同步转后台 / 登记失败 | 同步子智能体等满 30 分钟转后台时如果登记失败，它会被直接停掉、不发通知，界面上没有单独提示；转后台这条路径只有单测。 | 登记失败时给父会话一条说明；实机上把等待时间调短验一次转后台。 |
| 2026-11-12 | 官网文档 | `apps/site/src/content/docs/subagents.md` 还是 2026-11-04 的说法：默认在后台运行、做完可以继续派活、停掉后仍可续派、子智能体之间互相发消息、面板显示模型和第几轮。现在是默认等结果、做完就结束、兄弟之间不能发消息、列表不显示模型。 | 按[子智能体运行规范](../design-docs/collaboration/agent-subagent-runtime.md)重写「默认在后台运行」「在右侧查看」两节和 `description`。配图 `subagent-running.png` 已在 2026-12-20 用示例数据重拍（现在的界面），正文改完后对一下图注。 |
| 2026-11-12 | 插件页说明 | `packages/subagent/subagent/src/manifest.ts` 的 `display.description` 还是「子智能体的创建、续派、插话、中断与完成通知」，显示在 扩展 › 插件 里；续派和中断工具都没有了。 | 改成现在的能力（创建、消息、停止、完成通知）。 |
| 2026-11-07 | 对话里的通知行 | 子智能体完成通知在 `groupMessagesIntoTurns` 里被跳过，来信走 `SubagentMessageCard`，所以 `BackgroundNoticeRow.tsx` 里 `taskKind` 为 `subagent`、`agent_message` 的分支（标题、展开内容、「打开子智能体」按钮）在桌面端对话里走不到，只有 `background-notice-row.test.tsx` 在用。 | 确认 Web 端也不用之后，把这些分支和对应用例删掉，组件只留 Bash 通知。 |
| 2026-12-12 | 服务重启后的后台进程 | [V1 重启](../design-docs/架构优化/服务边界-V1-04-重启.md) 已测命令登记后才放行。进程组身份和停止用模拟端口验证，未做原生 Seatbelt、Linux、Windows 完整重启测试。 | 在隔离目录分别测直接后台、前台转后台，核对重启后只清理身份匹配的进程组，身份不明时保留。 |

## 上下文引擎遗留

2026-11-14 把上下文规范对着代码合并时发现的。生产里建 Loop 时总是带 Context 来源（`packages/core/runtime/src/harness/agent-factory-plugin.ts` 两处 `new AgentLoop` 都传 `contextSources`），下面几样是来源接入之前的做法留下的（2026-12-19 复查，都还在）：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 路径满额文案 | [面板](../design-docs/frontend/front-Context面板规范.md)提示新项会先睡眠，实际按[周期规则](../design-docs/上下文管理引擎设计/agent-progressive-disclosure.md)重新排序，新项可进入活跃。 | 确认满额提示文案，分别验证新项进入或未进入活跃的情况。 |
| 2026-11-14 | `prompt` / 旧请求组装 | Loop 里不带 Context 来源的分支已随 [#94](https://github.com/WakeUp-Jin/actspace-agent/pull/94) 删除，`testing.ts` 默认带来源。留下的是只有测试还在用的旧组装件：`packages/context/prompt/src/` 的 `assembler.ts`（`RequestAssembler`）、`registry.ts`（`ContributorRegistry`）、`context-bridge.ts`（`contextFromCandidate`），`agent-factory-plugin.ts` 的 `createModeContributorActivation`，`ContributorKind` 的 `request-fact`；`packages/english-learning/english-learning/src/test/lifecycle.test.ts` 还在用 `RequestAssembler` 和 `contextFromCandidate`。 | `lifecycle.test.ts` 改用来源，然后删上面这几样和对应测试。`request-snapshot.ts` 里的 `LogicalRequestCandidate`、`PreparedRequestMetadata` Loop 还在用，留下。 |
| 2026-11-14 | `context-engine` / 旧组装器 | `packages/context/context-engine/src/assembly.ts` 的 `ContextAssembler`、`ContextAssemblerService` 只有 `src/test/assembly.test.ts` 在用，却从包入口导出，还用着服务名 `context.assembly`（生产里这个服务由 `@actspace/context-assembly` 提供）。 | 删文件、测试和导出。 |
| 2026-11-14 | `context-engine` / reducer | `ContextReducerRegistry`（`packages/context/context-engine/src/reducers.ts`）接在 `context.engine` 上，`reconcile` 对每条新事件都调用它，但没有任何插件注册 reducer，只有测试注册，等于空转。 | 披露和压缩确认不用之后，删注册表和 `reconcile` 里的调用；要用就先写进[上下文引擎规范](../design-docs/上下文管理引擎设计/agent-context-engine.md)。 |
| 2026-11-14 | `context-engine` / 包清单 | `packages/context/context-engine/src/modules.ts` 的 `CONTEXT_PLUGIN_PACKAGES`、`contextPluginPackage` 只有 `src/test/modules.test.ts` 在用；包表已经由 `packages/context/README.md` 和 `pnpm check:docs` 管。 | 删文件和测试。 |
| 2026-11-14 | 插件页说明 | `packages/context/context-disclosure/src/manifest.ts` 的 `display.description` 写「按需把工作区路径和文件摘要告诉 Agent」，显示在 扩展 › 插件 里；披露只列路径和工具给的简短说明，不生成文件摘要。同一句还在 `apps/desktop/src/renderer/mock/plugins-fixture.ts` 和 `docs/design-docs/架构优化/02-插件结构设计.md`。 | 三处一起改成「把读过和产生的文件路径列给 Agent」。 |

## 自写插件底座遗留

2026-11-29 自写插件底座交付（history `20261129-1926-agent-plugin-authoring.md`）时留下的：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-11-29 | 工具权限 | tool-runtime 的登记表对没写权限的工具默认放行；只有经 `@actspace/plugin-sdk` 登记的工具会补一个每次询问的 `ask`。不经 SDK 直接登记、又没写权限的自写工具仍默认放行。 | 决定登记表对自写插件（`custom.` 前缀）的工具是否改成默认询问。 |
| 2026-11-29 | 插件页 / 回退提示 | 插件页按插件 id 把回退记录对应到失败的修改，因为 `harness_inspect` 的 edits 里没有"这次尝试的提交"。同一个插件有两个失败修改时，可能对应错。 | 在 `InspectEdit` 加 `attemptedCommit`，插件页改成按提交对应。 |
| 2026-11-29 | 命令行 Host | 命令行远程 Host（`apps/cli/src/runtime-v2/host.ts`）的启动回退没有进程级测试，只靠运行时 `launch.test.ts` 和桌面端测试覆盖回退循环。 | 加一条 `host serve` 的回退进程测试。 |
| 2026-12-01 | 插件页 / 状态刷新 | 设置页的插件修改状态只在进入页面和窗口回到前台时重新读；用户一直停在设置页时，「等待空闲」变成「已生效」或失败不会自己刷新。生效路径合一的验收首轮观察到一次，复验没专门验。 | 让服务在修改状态、`runtime.pending` 变化时发事件，经主进程转给设置页，设置页订阅后刷新。 |
| 2026-12-20 | 插件制品 / 语法错误不报位置 | 有语法错误的模块发布时报 `Syntax error in <文件>`，没有行号和列号。`.ts` 的语法错误在构建时已经由 TypeScript 报出位置；走到这里的是插件包里手写的 `.js` / `.mjs`，以及 Node 能执行、TypeScript 读不了的那几种写法（列在 `packages/composition/cordis-adapter/README.md`），后一种作者看不出错在哪。 | 导入表记下出错的位置，报错写成 `文件:行:列`。 |
| 2026-12-20 | 插件制品 / 导入核对靠 TypeScript 的读法 | 核对导入的前提是 TypeScript 对合法 JavaScript 的读法和 V8 一致。这一点只做过一次性的对照（history `20261220-2025-import-check-node-reading.md`），脚本没有进仓库，TypeScript 升级之后不会重跑。仓库里的用例只固定了三种绕过的写法和实现依赖的两处 TypeScript 细节（`parseDiagnostics` 字段、函数体里的 `import` / `export` 不报语法错误）。 | 把生成器和「在 V8 里真的执行一遍，看它去加载了什么」的对照收进仓库，升级 TypeScript 的 PR 上跑。不要直接换成 acorn：`await class {}` 后面和换行后的 `of` 后面的 `/`，它读成正则的开头，里面的 `import()` 看不到，V8 会执行（acorn 8.19.2 实测）。 |

## 目录布局遗留

2026-12-01 主目录与桌面端目录重构（[目录布局设计](../design-docs/core-directory-layout.md)）之后仍未处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-01 | 规则文件 | 规则链超过 64 KB 时，后面的文件被跳过，提示放在 `RuntimePromptSource.notices`，界面没有展示位置，用户看不到。放进 `warnings` 会让整轮失败，所以没放。 | 给 `notices` 找一个展示位置（上下文面板的规则分类或输入框提示），再把设计文档第 5 节「给出一条警告」写成实际行为。 |
| 2026-12-01 | 旧附件路径 | 旧记录可能仍引用原桌面临时目录下的 `tmp/composer-attachments/`。当前粘贴图片在[桌面端目录](../design-docs/core-directory-layout.md)的 `artifacts/composer-attachments/` 中，已发送的会话制品另存。 | 清理旧目录前核对草稿、排队任务和历史引用，分别验证发送、回读和备份，不能假定已有迁移。 |

## 种子 Agent 与「手」遗留

2026-12-02 种子 Agent 与「手」V1（[设计规范](../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)）在 Docker arm64 容器里验收通过后仍未处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-02 | 真实环境 | Docker arm64 容器和一台真实 x64 云服务器（Ubuntu 24.04，普通用户安装）都验过，公网 IP 直连 2026-12-07 在测试服务器 EV2 上走通；没验的是 root 在真实服务器上安装、arm64 真机、npm 真正发布。 | 发布时用户给组织名并 `npm login`，步骤见 `docs/todo.md`「种子 Agent 与「手」」。 |
| 2026-12-02 | 桌面端 / 撤销后的表单 | 设备被撤销后，服务器条目显示红点「设备授权已撤销」，但「添加服务器」表单里还留着上一次成功连接的绿色「已连接」横幅。 | 条目状态变化时清掉表单的上次结果。 |
| 2026-12-02 | 桌面端 / 移除服务器 | 设置里「移除」没有确认框，也不会在服务器上撤销这台设备，服务器侧 token 仍有效。 | 移除时先调用撤销本设备（在线时），再删本地记录；加确认框。 |
| 2026-12-02 | 桌面端 / 完全权限文案 | 「完全权限」确认框说 Bash 命令不在沙箱中运行，但远端调用的权限会被压到「默认」，仍进沙箱、仍要审批。 | 有远端服务器连接时，在确认框里补一句远端仍按默认处理。 |
| 2026-12-02 | 配对 / 提示 | 配对码输错 5 次作废后，再输正确码的提示仍是「配对码无效或已过期」。 | 是否单独提示「已作废，请重新生成」需要权衡（区分提示会透露码曾经有效）。 |
| 2026-12-02 | 远端面板 | 远端会话的上下文面板缺少轮次、步数、压缩统计（显示「—」）；停止、后台输出全文、子 Agent 实时动态没有接，按钮已隐藏，因为 Host 没有对应入口。 | Host 补 `sessions.panel` 的统计字段和这几个操作入口后再接。 |
| 2026-12-02 | 安装脚本 | `upgrade` 版本没变也重新下载并校验 Node；`uninstall` 删掉命令链接后，再 `--purge` 只能用完整路径执行。 | Node 版本已是最新 v22 时跳过下载；`uninstall` 输出里提示 `--purge` 的完整命令，或文档写明直接用 `uninstall --purge`。 |
| 2026-12-09 | 桌面端 / 添加服务器 | 添加服务器步骤 ① 现在是开发阶段的本机命令（`pnpm deploy:dev:agent <别名>`）。 | 安装包发布到 npm 后换成在服务器上运行的一行安装命令，标题改成「在服务器上运行」。 |
| 2026-12-09 | 桌面端 / 添加服务器 | `wss://` 域名的服务器暂时没有添加入口（手填表单已去掉，连接码只覆盖直连和走 SSH）。 | 有域名部署需求时，设计连接码里带 `wss://` 地址的路径。 |
| 2026-12-09 | 桌面端 / 文案 | 添加服务器等待超过 8 秒的提示里还写着「通过 SSH 隧道连接时……」，没有统一成「走 SSH」。 | 在 `host-copy.ts` 把该提示改成「走 SSH」。 |

## Harness 自进化遗留

2026-12-02 Harness 自我改进第二版交付后仍未处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 自进化筛选 | 若名册含 `agt_main`，`EvolutionAgentFilter.tsx` 可按这个 ID 选中默认 Agent，`host-methods.ts` 经 `sessionAgentOwner` 把筛选归一为空。[自进化协议](../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md)用 `main` 指底座。 | 用底座和两个 Agent 各有修改的名册，核对全部、底座、默认 Agent、普通 Agent 的待审数和历史，确认默认 Agent 的产品口径。 |
| 2026-12-02 | 改进历史 / 来源 | `harness-repo/src/evolution-history.ts` 写来源时只记 `{kind:"user", sessionId}`，没有会话标题。页面现在用会话列表反查标题，会话被删后只能显示编号。 | 写历史时一并记下会话标题，页面优先用记下的标题。 |
| 2026-12-02 | Harness 仓库 / AGENTS.md | 已经存在的 Harness 仓库里的 AGENTS.md 不会更新到第二版的写法（`reason`/`evidence` 必填、被动修改状态），模板只在新建仓库时写入。 | 由用户决定要不要在启动时给老仓库补写，或在 `harness_inspect` 里提示。 |
| 2026-12-02 | 评估 / 旧结果 | 修复 HV2-03 之前产生的「未评估」记录，`report.json` 里的原因仍是原始 JSON。 | 在页面上重新评估即可；不做迁移。 |
| 2026-12-02 | Harness 工程师 / 提示词 | 第一条任务文案、会话标题格式，以及「连续两次安静才算结束」的判断是实现时自己定的。 | 真实用几轮后按工程师会话的轨迹再调。 |
| 2026-12-16 | 评估 / 页面 | 评估运行中，自进化页的「处理中」和后台任务里都没有取消入口（`EvolutionProcessing.tsx` 评估中没有按钮）。验收时只能中断对应的 Harbor 进程来停。 | 给评估中的修改加取消入口，取消时停掉对应的 Harbor 进程和容器。 |
| 2026-12-20 | 评估 / 复制出来的评估插件 | 评估插件从自己的文件位置一层层往上找应用里放 Linux 命令行包的目录（`harness-evaluation/src/resources.ts` 的 `evaluationResources`）。内置的那一份在应用目录里，找得到。把评估插件复制出来改（[V1-02](../design-docs/自进化的方案设计/V1-02-自写插件底座-仓库与插件包.md) 6.3）之后，产物放在主目录的 `harness/artifacts/` 下，往上找不到应用目录：把它原样复制、提交之后，调用产物里的 `evaluationResources()`，报「找不到 Linux 命令行包」。只有主目录恰好在仓库或应用目录里面时才找得到。Host 的往返测试只验证复制之后能挂载、能跑一轮对话，不跑评估，所以没有拦住。V1-02 6.4 的规则是不用 `import.meta.url` 找应用的安装位置。 | 放命令行包的目录改由 Host 交给插件（和内置 Harness、插件源码的位置一样放在 `RuntimeInstallation` 里）；适配器仍用插件自己文件夹里的那一份。 |

## 手机端 V2 遗留

2026-12-03 手机端 V2（[设计规范](../design-docs/frontend/front-web-pwa客户端规范.md)）浏览器验收通过后仍未处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-03 | 新建会话 | 列表底部新建是「先建会话再发消息」两步，第二步失败时空会话留在列表里；Host 协议没有删除会话的方法。 | Host 加 `sessions.delete`（或建会话时带首条消息的原子入口）后，发送失败时删掉空会话。 |
| 2026-12-03 | 点击区 | 时间线工具行没有补到 44×44（行密集、整行可点，故意不加）。 | iPhone 上真用觉得难点再看。 |
| 2026-12-03 | Deep Search | 手机上只显示一行「深度搜索 <问题>」，没有专门的展开视图。 | 有需要时按桌面端的 Deep Search 视图做精简版。 |

## Space V1 遗留

从[Space 第一版](../design-docs/多智能体协作/agent-space-V1-01-总览.md)开始登记的未决事项。功能范围见对应专题，实机验收记录另列。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-05 | Host 一侧条目的自进化 | Agent 的修改碰到 Host 一侧条目时一律 `check-failed`，写明「整个应用只有一份」。和「所有插件都能改」冲突。 | 等用户定：引擎类和外壳是否永远不让 Agent 改；资源类哪些先搬进 harness；定了再改 `plugin-manager/src/edits.ts` 和进程级用例。 |
| 2026-12-05 | 两边都装的插件 | `llm-service`、`context-texts` 的 bundle 补丁只改 harness 那份，Host 自己那份没有替换路径。 | 加「显式指定 Host 一侧、重启生效」的补丁。 |
| 2026-12-05 | 会话投影 | 投影封存后能追加新 id；但一个 Agent 改已有投影的逻辑（形状不变）时沿用先装上的实现，修改不生效。 | 投影注册表按 harness 分，读模型按会话归属取。 |
| 2026-12-22 | 会话归属 / 子会话的子会话 | 挂在别的会话下面的会话（侧聊、子 Agent）归属跟父会话走，两处往上看的层数不一样。会话列表（`globalSessionSummaries`）用的是父会话解析之后的归属；按单个会话查（`inspect`、`summaryOf`，`acquireSession` 用它选 Harness）只看直接父会话自己记的归属，父会话自己没记就算底座 Agent。所以归某个 Agent 的会话，它的侧聊里派出去的子 Agent 在列表里归这个 Agent，单查时归底座 Agent。`packages/core/runtime/src/session/session-summaries.test.ts` 里 `nested` 那一项钉的是单查的现状。 | 先确认这种会话有没有因此用错 Harness；再定一条规则（一直往上找到记了归属的那一级，还是只看一级），两处用同一个实现。 |
| 2026-12-05 | 订阅 | 2026-12-12 独立 Host 已接设置插件的订阅密钥端口和订阅方法。 | 一次性 CLI、无头运行的订阅能力另行核对。 |
| 2026-12-05 | 删除 Space | [删除操作](../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md)会归档而非抹掉本机相关会话。Space 目录内的收件副本随目录删除，[确认框](../design-docs/多智能体协作/front-space-库.md)尚未提醒用户另存。 | 先补收件副本提示与验证，再随通用会话删除能力明确会话文件的处理方式。 |
| 2026-12-23 | Space 工作树 | [本地 Worker](../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md) 创建工作树依赖 `WORKTREE_HOST_PORT_ID`。已有工厂和测试注入，未查到生产注册，后续成员可能共用原目录。 | 核实各 Host 的端口接入和目录提示，覆盖非 Git、创建失败与多个本地成员。 |
| 2026-12-23 | [外部回复重试](../design-docs/多智能体协作/front-space-消息流收敛.md) | `reply-failed` 可能没有含正文的 `reply` 记录，`ReplyRow` 先显示「还没回复」，失败和重试入口可能不可见。 | 从首次发送失败复现，验证回复文本、错误和重试，核对重复发送。 |
| 2026-12-23 | [审批托盘](../design-docs/多智能体协作/front-space-成员权限与审批托盘.md) | 「以后不再问」忽略敏感操作的例外。最后一条本机审批已移出、切权失败时托盘可能已卸载。 | 核对文案、失败后实际权限和用户可见反馈，分别覆盖空队列和仍有审批两种情况。 |
| 2026-12-23 | [名册详情](../design-docs/多智能体协作/front-space-V1-界面规范.md) | `AgentDetailView` 打开 Space 记录按当前成员定位，`SpaceWorkbench` 会关闭已移出的标签。详情还可能给内置 `agt_main` 显示删除入口，名册服务拒绝删除内置记录。 | 核对移出后和再加入时进入的会话，验证只读记录入口及默认身份可用操作。 |
| 2026-12-23 | [成员模型](../design-docs/多智能体协作/front-space-V1-界面规范.md) | 修改名册成功提示覆盖所有地方，`managed-runs.ts` 中已保存的会话模型优先于 Agent 默认值。 | 用已有会话、新会话和当前正在运行的成员分别核对提示和实际请求模型。 |
| 2026-12-04 | 实机 | 2026-12-04 Codex 用开发版 Electron 做了基础验收，11 项 10 过（报告在本地 tmp，不进仓库）；没覆盖真实飞书/邮件/GitHub、自进化非空数据、Webhook 实际投递。 | 用户手动验收；来源各用测试账号实跑一次。 |
| 2026-12-04 | 审批数量 | 审批数量变化没有专门事件，托盘在状态变化时重读。 | 后端补事件后托盘改成订阅。 |
| 2026-12-04 | 「你停下了这一轮」 | 没有数据来源，界面没做。 | 后端给出「用户停止」的记录后补。 |
| 2026-12-04 | 信的正文 | Agent 之间消息正文在界面只有 80 字预览。 | 需要看全文时加按需读取正文的接口。 |
| 2026-12-04 | 跨包集成测试 | 订阅服务和 im-webhook 之间没有跨包集成测试。 | 补一条从 webhook 请求到订阅投递的测试。 |
| 2026-12-04 | 右栏会话面板 | 只验了「上下文」，Review、子 Agent、文件等面板在 Space 标签下没验。 | 手动验收时逐个点一遍。 |

## 没有实机验证记录的功能

下面这些功能交付时只有自动化测试和浏览器 mock，没有在 Electron 里验过的记录（日常使用可能已经覆盖了一部分）。验过一项就删掉一行，发现问题另行登记。

| 交付日期 | 功能 | 没验的内容 |
|---|---|---|
| 2026-11-01 | 统一验收没覆盖的边界 | 真实触发步数上限和三小时审批超时；外部改文档后靠窗口聚焦触发「重新加载」；运行中、带用量的失败请求的未知费用口径；统计图表的悬停；英语学习的朗读（没有语音凭据）；从读文件工具行打开 HTML / TS。 |
| 2026-11-02 | 上下文面板「Bash 命令」卡片 | 老会话第一次打开时补齐、调用次数和轨迹一致；新调用几秒内计入（含失败数、子命令展开）。 |
| 2026-11-07 | 编辑重发与回退 | 编辑态外观、变淡淡出、提问条点击、空闲发送不闪托盘、回退后重载、`recovery/` 里的归档。 |
| 2026-11-07 | 统计页重做 | 使用统计、Harness 统计两页在真实数据下的走查。 |
| 2026-11-08 | 内置服务商改用 pi-ai | DeepSeek、Kimi、Anthropic、OpenAI、OpenRouter、自定义中转各发一条带工具调用的消息（开、关思考各一次）；代理可用和代理地址写错两种情况。 |
| 2026-11-08 | 模型目录价格锁定 | 启动后设置页的价格、回复尾部的花费显示正常。 |
| 2026-11-09 | 内置工具插件拆分 | Chat / Plan / Agent 三种模式各自的工具集合；自进化工具只在 Agent 模式可见；旧数据目录升级后自动换到新内置产物；子智能体的上下文里没有后台任务清单；压缩后披露状态恢复；`--mock` 下文件与 Bash 工具报不可用。 |
| 2026-11-10 | 脚本执行 | default 模式下内联 `python3 -c` 出单次审批卡、`echo $(id)` 被拒绝且文案给出改法；批准 `python3 scripts/a.py` 并勾选会话复用后 `scripts/b.py` 不再问、`python3 ../outside.py` 仍然问；打包版里对一份 PDF 说「把第 3 页的表格导出成 xlsx」：用 `actspace-python` 完成、不弹 `pip install`，临时脚本在会话临时目录、关闭应用后消失，设置 › 扩展 › 插件 › 命令行 里有「脚本运行时」面板；「下载数据扩展」前后的 `import pandas`；Bash 卡片的脚本形态（超过 12 行折叠、`# script:` 后的文件名打开右侧面板、审批卡标题），浅色深色各一遍。 |
| 2026-11-11 | 简化思考过程 | 真实模型下思考行保持一行、点标题看全文、多段思考、回复完成后收进 Worked、关闭开关后回到原样。 |
| 2026-11-11 | 三层字号 | 浅色、深色下的历史会话；用户消息、正文、输入框字号一致；展开 `Worked for`；界面字号调到 12 和 18。 |
| 2026-11-12 | 子智能体简化 | 同步子智能体、后台子智能体与通知、面板停止与 `task_stop`、结束后 `send_message`、改动前的老会话。Codex 子智能体的成功链路从 2026-11-03 起就没验过（当时本机 Codex CLI 不能用）。 |
| 2026-11-29 | 自写插件底座 | Electron 验收 E1–E12 已在开发版上用 CDP 跑过，全部通过（三处失败修好后复验）。还没覆盖的：原生窗口和菜单层面；真实模型下 Agent 照 `actspace-docs` 写插件的成功率；`构建并更新` 后打包版的启动器、重建、回退，以及"立即重启"能不能自己重开窗口（开发模式下不会）。 |
| 2026-12-02 | Harness 自进化 | P7 的 Electron 1–10 项在开发版上用 CDP 跑过并通过，验收后的修复（HV2-01 失败原因显示、HV2-02 候选评估启动、HV2-04/05/06 页面细节）只过了单测和浏览器截图，没有在 Electron 里复验。Daytona 云端评估、带 Linux 命令行包的正式安装包、真实 Bearer 服务凭据都没有实跑。 |
| 2026-12-03 | 手机端 V2 | 已用桌面 Chrome 交互和 Chromium、WebKit 移动视口回归。iPhone Safari 真机的配对、流式回复、两种审批、添加到主屏幕后重开、横竖屏和软键盘仍待验，步骤见 `docs/todo.md`「手机端 V2 的真机验收」。 |
| 2026-12-13 | 服务边界 V1–V3 | 真实验收只用了 DeepSeek 和 ad-hoc 签名的包。没验：`actspace space present`（只有外部引擎成员有命令交付入口）；Developer ID 签名和公证；审批预览的截断（真实运行没触发）；加密直连（公网直连用的是明文 `ws`）；网页端「结果未知」的真实样本；出借端独立策略直接拒绝；多设备同时答复；真实断电；跨机时钟偏差和 6 小时保留期。 |
| 2026-12-19 | 深色主题启动不闪、原生控件跟随深色、渲染出错的兜底 | 只在 Linux 的 Xvfb 下用 Electron 验过，系统深色是用 `--force-dark-mode` 模拟的。没验：macOS、Windows 上深色主题的启动（窗口刚出现时的底色；升级后第二次启动起不再闪）；系统真的切成深色、应用选「跟随系统」时的启动；macOS 上「界面出错了」那一页顶部能不能拖动窗口。已知：Linux 下窗口刚出现时还有 2–4 帧纯色浅灰，不是页面画的，等页面画好再显示窗口（`show: false` 加 `ready-to-show`）试了三次，分别剩 3、1、0 帧，没有采用。 |
| 2026-12-19 | 会话每一轮、主栏、侧栏、Web 端的渲染出错兜底 | 主栏和侧栏的两层在 Linux 的 Xvfb 下用 Electron 验过（空的数据目录）。每一轮的提问和回复那两层只在 Chrome 加 mock 数据下验过：Electron 的空目录里没有会话，也没有可用的模型。Web 端的整页兜底只在 Chrome 的手机和桌面宽度下验过，没在手机浏览器和装成 PWA 之后验。macOS、Windows 都没验。 |

## 外部引擎 Agent 遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-07 | engine-runner / 免审批读 | 允许读引擎记录文件的精确路径登记在内存里，应用重启后清空；旧会话要再跑一轮才重新登记，在那之前读这些路径会弹审批。 | 有用户反馈再改成从会话日志 `request/header` 的 `engine.recordPath` 启动时重建。 |
| 2026-12-12 | 服务 / 对外连接 | 服务器上的服务默认监听所有网卡，不加密也能连，配对令牌明文传输。服务与客户端边界设计的决定 22 定了这一轮不改。 | 做对外加密时一起改：默认只听本机，对外要 `wss://` 或走 SSH。 |

## 服务边界 V1–V3 遗留

2026-12-13 服务边界（#153）真实验收时记下的非必改问题。之后没有逐条复查，改到对应区域时先确认还在不在。各包复验时的未验范围在 `docs/histories/2026-12/` 的 `20261212-1750-service-boundary-v1.md`、`20261212-2333-service-boundary-v2.md`、`20261213-0026-service-boundary-v3.md`。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-13 | 服务器 / 入口 | 远程服务器没有新建实例的界面或命令行入口；服务器 CLI 不能列出实例和会话，也没有删除模型连接的命令；本机 `apps/cli` 不能连接远程服务；手机网页端没有实例名册。 | 按使用反馈排。 |
| 2026-12-13 | 模型连接 | 「更换模型」或移除后再添加会留下重复连接；桌面下发的连接把 `providerId` 写成 `openrouter`，实际地址是 DeepSeek；没有模型的实例只显示「默认模型」。 | 改服务器模型配置时一起修。 |
| 2026-12-13 | 审批与权限的文案 | 离线改权限时报英文 `Peer disconnected`；展开拒绝结果后仍显示 `Denied`；「替我审批」受权限上限约束变成「自动」时没有提示；两台设备给出相反答复时，没生效的一方没有提示；托盘不显示请求在沙箱外执行的理由；借手 `glob`、`grep` 的审批卡不显示匹配模式。 | 改审批卡或托盘时一起修。 |
| 2026-12-13 | 会话显示 | 中断后续跑达到上限时只显示 `Worked for 34s`；设备被撤销后会话页停在「已断开 / 加载中」；命令运行中切走再回来，工具行丢失命令预览；同名默认成员在托盘和库里难以区分；成员改名或移出后，库里的来源名称不自动刷新。 | 有用户反馈再排。 |
| 2026-12-13 | 手机网页端显示 | 第一条命令待批时，把排队的第二条标成「执行了 1 个命令」；约 25 秒的一轮显示成「工作了 1 秒」；已中止的读取、搜索块仍写「读取了 / 搜索了」。 | 改 `apps/web` 时间线时一起修。 |
| 2026-12-13 | 状态和记录 | 刷新后有时打开另一条普通会话；快照到达前快速发送，可能把默认值写进会话；Agent 查询失败的结果会被缓存，窗口内不重试；旧审批清理可能中止完全同号的新执行；断线时没送达的取消会占用待提交判断的名额。 | 有复现再修。 |
| 2026-12-13 | 交付文件 | 最终文件落地和交付收据之间没有跨文件的原子事务：整份意图或收据被手工删掉可能重复放置，中止可能留下空暂存文件或临时记录。只在本机 APFS 上用 SIGKILL 验过，没验跨文件系统和断电。 | 有重复交付的反馈再做。 |
| 2026-12-13 | 测试 | 全量测试在负载下偶发超时，涉及 `packages/external-engine/engine-driver/src/test/driver.test.ts`、`packages/harness-evolution/harness-repo/src/test/evolution-history.test.ts`、`packages/harness-evolution/plugin-manager/src/test/refresh.test.ts`，单个 worker 复跑都通过，没查到具体原因。另外 2026-12-20 在 #196 的 Windows CI 上，`packages/space/space/src/test/member-calls.test.ts` 的「rejects old presets and tightens every unsent letter…」跑了 43 秒，超过 25 秒时限；同一文件里其他用例也普遍要好几秒，只见过这一次。 | 再次偶发时查原因。 |
| 2026-12-19 | 服务器设置 / 界面残留 | 配对凭据现在写在本机服务的 `secrets.json` 里，不再用系统钥匙串，但配对进度的第三步还叫「保存到本机钥匙串」，等待和超时提示还在说钥匙串和密钥环（`apps/desktop/src/renderer/components/settings/hosts/HostPairingProgress.tsx`、同目录 `host-copy.ts`、`packages/connections/connections/src/pairing.ts`）。服务器换模型不再重启，`modelConnections.applyRemote` 只有 `write` 一步、只会报 `rejected` 和 `error`，但界面还留着「重启服务」「重新连接」两步和「重启中」状态（同目录 `HostModelSteps.tsx`、`use-host-model-change.ts`，类型 `HostModelStage`）。2026-12-19 核对文档时发现，没有改代码。 | 文案改成「保存本机凭据」一类的说法；换模型的进度收成一步，删掉用不到的阶段和失败码；[设置页规范](../design-docs/frontend/front-设置页规范.md) §9 和[部署后直接可连](../design-docs/agent-plugin-runtime/agent-seed-deploy-and-remote-model.md)第 6 节跟着改。 |
| 2026-12-23 | 远程实例单聊 | 静态核对发现，[名册](../../apps/desktop/src/renderer/components/space/use-space-shell.tsx)只给 [App](../../apps/desktop/src/renderer/App.tsx) 传 `agentId`，缺少匹配的 `hostId` 时[参数校验](../../apps/desktop/src/main/ipc/guards.ts)拒绝。选择器会选 Host，但[首次发送](../../apps/desktop/src/renderer/session/session-gateway.ts)走远端分支时未传 `agentId`，[创建处理器](../../apps/desktop/src/main/remote-hosts/sessions.ts)会回退到默认实例 | 分别从名册详情、选择器选非默认实例，核对首次发送的地址、会话实际归属和历史。实机交互待验 |
| 2026-12-23 | 远程成员加入前提示 | 反向调用可用时，用户仍可能无法查看过程或答复审批。服务内部检查未在加入前向用户解释这一限制，见[成员协议](../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) | 核定加入前的提示要求，并用只允许反向调用的双机环境验证 |
| 2026-12-23 | 桌面端退出 | 服务进程收尾完、已经放掉写锁却不退出时，桌面端不会结束它。`DesktopService.stop()`（`apps/desktop/src/main/service.ts`）等 15 秒后只在它还持有写锁时才 SIGKILL，之后一直等它退出；`quitDesktop` 的 35 秒兜底让主进程以退出码 1 退出，服务进程留在后台。2026-12-23 给[内存采样工具](../tools/heap-monitor/README.md)接服务进程时量到：另一个调试器连着服务进程的调试端口不断开（连着调试器的 Node 进程退出前等调试器断开），两次都是 35.0 秒后退出码 1，`host-launcher/.writer-lock` 留下，服务进程留到调试器断开，这期间再启动 app 正常。服务进程靠事件循环排空退出，收尾后还留着没关的定时器或 socket 时按代码也会这样，没有复现过。 | 要用户定：子进程对象还没报告退出时，它的 pid 不会被别的进程占用，可以不看写锁直接结束它；或者保持现状，只在有反馈时处理。 |

## 文档遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 官网 / 交付范围 | [路线图](../roadmap.md)将 Computer Use 列为待办，macOS 15.2 及以上已有单窗口操控。一行安装标为完成，[官网](../../apps/site/src/content/docs/servers-and-hands.md)说明从源码部署，[本地打包](../../scripts/release-agent-cli.mjs)不执行发布。 | 与官网首页和发布渠道一起核对。区分已交付平台、后续目标、安装脚本与公开包可用性。 |
| 2026-12-23 | 官网 / 借用工具 | [服务器说明](../../apps/site/src/content/docs/servers-and-hands.md)仍按带前缀的工具和离线 60 秒移除来写。当前[远端工具](../../packages/hand/tool-remote-hand/src/manifest.ts)入口是 `remote_hand`。 | 按[服务端能力](../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)联动修订官网示例，核对工具选择、离线反馈和凭据保存位置。 |
| 2026-12-19 | 设计文档 / 进程归属 | 早期复查按进程名称搜索，可能漏掉只列文件名的归属说明。[服务边界文档](../design-docs/架构优化/README.md)已区分历史方案和当前路径。 | 迁移接口时，对照[桌面路由](../../packages/util/shared/src/desktop-bridge/routes.ts)和对应服务的注册点复核调用两端。重启流程见[服务重启](../design-docs/架构优化/服务边界-V1-04-重启.md)。 |
| 2026-12-19 | 官网 / 手机端文档 | 官网没有手机网页端的使用文档。（首页的手机端截图已在 2026-12-21 补上：真实的 Host 加一个按脚本回复的假模型，拍法见 `apps/site/SCREENSHOTS.md`。同一天登记的 Space 截图、「Actor」用词、Space 和 Harness 自进化的使用文档，已在首页 V7 里处理。） | 写一篇手机网页端的使用文档（配对、看进展、审批），截图按 `SCREENSHOTS.md` 里手机那张的办法拍。 |
| 2026-12-20 | 官网 / 首页 V8 的遗留 | ① 首页「要用的都有」里「用量」一张（[用量截图](../../apps/site/src/assets/screenshots/docs/usage.png)）是文档页现成的，不是示例数据拍的，界面比其他截图旧（原来同样情况的读写文件、Review、Skills、模型四张已在 2026-12-21 随页签一起换掉）。② 1180px 以下首屏舞台改纵向，插件排在窗口下面，首屏里看不到插件。③ 博客草稿 `why-a-self-improving-harness.md`（`draft: true`）是 Agent 按首页原来的五条主张扩写的，封面借用了别的文章的图。④ 只在 Linux 的 Chrome 上看过，没在 Safari 和真实手机上看过。 | ① 用桌面端浏览器演示模式重拍，参数记进 `apps/site/SCREENSHOTS.md`。② 看要不要把插件挪到窗口上面或收成一行。③ 作者读过、改成自己的话、配好封面后去掉 `draft`。④ 上线前在 Safari 和手机上过一遍首页和一篇文档。 |
| 2026-12-21 | 官网 / 内页的遗留 | ① 文档「Browser Use」缺一张网页任务的截图（`SCREENSHOTS.md` 编号 30）：桌面端浏览器演示模式里没有对应场景，要接真实的 Chrome 扩展跑一次才能拍；正文现在只有文字。② 文档搜索、博客目录、更新日志折叠、长代码块折叠只在 Linux 的无头 Chrome 上验过，没在 Safari、Firefox、真实手机和读屏软件上试过；长代码块「页内查找时自动展开」没有在真实浏览器里按 Ctrl/⌘F 试过。③ 首页更新条的最新标题常有几个字不在标题字体子集里（走分片，显示正常，多几个请求）。 | ① 接上扩展跑一次公开网页的读取任务后拍，参数记进 `apps/site/SCREENSHOTS.md`。② 上线前各过一遍。③ 发布记录更新后跑 `pnpm --filter @actspace/site build && pnpm --filter @actspace/site fonts`。 |
| 2026-12-21 | 官网 / 首页页签和动效的遗留 | ① 首页的动效（「Harness 自进化的流程」那一夜自己循环播、页签切换、区块进场）只在 Linux 的无头 Chrome 上用脚本操作、截图和录屏看过，没在 Safari、Firefox 和真实手机上看过，也没在慢机器上看过会不会掉帧。那一夜靠「鼠标在面板上动过才暂停」来区分有意停留和鼠标碰巧搁在那里，触控板、触控笔和真手指上的手感只能在真机上看；一圈约 24 秒、早上停 6 秒是估的，没有找人试读过。② 「Harness 自进化的流程」的夜色变晨色用 `@property` 给颜色做过渡，Safari 16.4、Firefox 128 以前的版本会直接换色（不影响内容）；没有脚本时它停在早上等批准的画面，前面五个阶段看不到。③ 首屏舞台右下角的「内置插件还有 60 多个」是按插件目录的条数手写进 `PluginStage.astro` 的（`CATALOG_SIZE = 79`），目录增减不会自动跟着变。④ 手机那张截图的拍图脚本（假模型服务、配对和发消息）没有进仓库，只在 `SCREENSHOTS.md` 里写了步骤。 | ① 上线前各过一遍，重点看那一夜的暂停和继续（iOS Safari、安卓 Chrome 各一台）和手机上的页签栏；节奏不对就改 `home-overnight.ts` 开头的几个常量。② 要处理就在 `noscript` 里把六张画面按时间顺序摊开。③ 目录条数变化超过十个时改一下，或改成构建时读 `plugin-catalog.ts`。④ 下次要重拍时把脚本收进 `apps/site/scripts/`。 |

## 产品宣传片遗留

2026-12-19 重剪产品宣传片（`apps/promo-video`）后留下的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-19 | 宣传片 / 常驻服务器 | `src/scenes/server.js` 演的部署命令是开发阶段的 `pnpm deploy:dev:agent <别名>`；正片和 32 秒短版（横屏、竖屏两个画幅）都用这一镜。 | 安装包发布到 npm 后换成一行安装命令，正片和短版的两个画幅都重新渲染，和「桌面端 / 添加服务器」步骤 ① 那一条一起改。 |
| 2026-12-19 | 宣传片 / 怎么用 | `src/scenes/howto.js` 写的是预发布版本「0.2.0 RC」。 | 正式版发布后改掉版本标注并重新渲染。 |
| 2026-12-19 | 宣传片 / 竖屏画幅 | 短版的竖屏画幅给平台界面让开的三块地方（顶部 10%、底部 24%、右侧 18% 从画面一半往下），数字出自一篇第三方的整理，它自己注明要以实测为准。没有在真机上量过，也没有发到抖音、视频号、小红书上看过实际盖住多少。 | 第一次发布后在手机上各看一遍；有东西被挡住，或者留得太多，改 `apps/promo-video/src/short/vertical.css` 开头的四个变量，跑 [画幅检查](../../apps/promo-video/scripts/safe-zone.mjs) 再重新渲染。 |
| 2026-12-19 | 宣传片 / 渲染 | 短版的竖屏画幅渲染两遍，视频流不一定逐字节相同（音轨相同）。Space 那一镜里成员「工作中」的呼吸圆点，边缘的几个像素偶尔在个别帧里差几个灰度级：把同一段帧抓两遍逐帧比，第 380–600 帧比了两回，分别有 3 帧和 2 帧不同，最多差 7 级；整片 960 帧比了一回，全部相同。两次整片渲染出来的成片有 230 帧不同，逐帧比 PSNR 最低 51.3 dB，画面上看不出来。横屏短版没有见到：同一段比了两回、整片比了一回，全部相同。按代码，两遍里动画停在同一个时刻，原因没有查清。试过给 Chrome 加 `--run-all-compositor-stages-before-draw`，不同的帧更多（两回分别 14 帧、9 帧），没有采用。 | 拿静帧或成片逐字节比对来确认「画面没变」时，竖屏的 Space 那一镜（10.7–18.7 秒）对不上先重抓一遍再下结论。要解决，从呼吸圆点的 `pulse` 动画（`apps/promo-video/src/styles/cards.css`）和 `apps/promo-video/scripts/lib/chrome.mjs` 的启动参数查起。 |
