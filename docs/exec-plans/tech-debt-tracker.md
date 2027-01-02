# 技术债追踪

这里记录暂时不阻塞任务、但值得留档的技术债。性能问题在[性能待办](perf-backlog.md)，等用户亲手做的事在[待办](../todo.md)。条目解决后直接删掉；重新立项前先按源码核实。

## 密钥与凭据（优先处理）

这两条涉及密钥明文，排在其他条目前面。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 工具参数进日志 | 工具声明的 `sensitiveArgumentPaths` 只对 `computer_use` 生效：`packages/util/shared/src/runtime-v2/core-events.ts` 的 `loggedToolArguments` 遇到别的工具名直接返回原参数，`tool/call` 事件和助手消息里的工具调用都按明文写进会话日志（`remote_hand` 另有一段只遮 `args` 的处理）。自写工具声明了敏感字段也一样。`packages/harness-evolution/plugin-sdk/src/tool.ts` 里这个字段的注释写「参数里要在记录中遮住的字段路径」，与实际不符；官方技能的 `references/api/tools.md` 由 `scripts/generate-actspace-docs.mjs` 从这条注释生成。 | 让 `loggedToolArguments` 按工具登记的路径遮蔽，被拒绝、没走到登记的调用按工具名兜底。修之前先把 SDK 注释改成实际行为并重新生成技能文档。 |
| 2026-12-23 | 文件工具能读 `secrets.json` | ActSpace 主目录里的 `secrets.json`（明文密钥）不在 `packages/core/tool-runtime/src/permission/file-resource.ts` 的 `classifyFileResource` 分类里，文件工具把它当 `normal`，只有命令沙箱拒读。`full-access` 下 `read_file` 不经审批就能读到它。现状写在[权限模型](../design-docs/execution-safety/agent-tool-permission-model.md)第 9 节和[安全约束](../SECURITY.md)「读取风险」。 | 是否把它列为 `protected` 由用户定。列入时文件读、写、搜索三类工具一起覆盖，并补符号链接和大小写路径的用例。 |

## macOS 单窗口操控

- **酷狗音乐后台输入** 本机原生助手在访达保持前台时，能点开搜索建议，但切换「单曲」和输入一个拉丁字母均收到 `sent` 且画面未变。仍需用已获准的测试窗口验证自绘控件在非活动状态下的点击与文字输入，以及从 ActSpace 会话单次批准到目标实际响应的完整路径。按[专项验收规范](../COMPUTER_USE_VERIFICATION.md#改动涉及真实应用时)记录原画面、投递后的画面和等待复查结果，不凭回执判成功。

- **酷狗音乐恢复窗口** 已修复将应用自行置前判为 `target_in_use`、将已绑定窗口遮挡判为手动暂停的问题，隔离窗口已验证。实机复验时进程和授权均在，系统将两个主窗口标为不在当前屏幕。一次不激活的恢复请求后，仍无可绑定窗口，返回 `window_unavailable`，没有输入。稍后系统重新列出一个窗口，连续两次指定应用观察均返回只读图，复用同一绑定。尚无法确认恢复请求生效。需按[专项验收规范](../COMPUTER_USE_VERIFICATION.md#改动涉及真实应用时)和 A11 区分最小化、其他桌面和应用自行置前，复验能否在保留用户焦点的条件下恢复、取得首帧和操作真实窗口。

- **操控反馈和授权复验** [自动回归](../../scripts/acceptance/computer-use/README.md#自动回归)已覆盖应用更新、跨版本审批和隔离原生窗口的点击、轨迹、输入与遮挡。真实 Mole 的切页、搜索输入、逐字删除和未发键恢复已有工程验证。仍需在签名安装包实测原生拖入、重启和跨会话重开。用测试账户在微信连续输入，同时由模型操作可见的酷狗音乐，核对焦点、输入和光标反馈。已用隔离应用验证一次置前和遮挡下的定向输入，用原生助手验证真实 Mole 首次打开和往返切页。真实酷狗仅确认遮挡下单击投递，未证明搜索框新获焦点。仍需在完整会话实测第三方应用遮挡输入、硬件输入冲突与无法成为键窗口的自绘界面。

- **按应用审批**：真机上的缺权提示、由本人打开系统授权、撤权、按系统要求重启后恢复，单次跳转和授权后的窗口与焦点恢复（A12），以及两次临时签名更新间的定向重置和正式签名更新后的保留（A09），要在干净的 macOS 账户用签名安装包补验，步骤见[验收清单](../../scripts/acceptance/computer-use/verification.md#系统权限和应用审批)。窗口同名或同进程多窗时只保留一个目标，不能隔离时保持暂停。
- **[单窗口操控](../design-docs/tool-system/agent-computer-use.md)发布前补测**：系统取消、拒权与撤权、拖动中急停、动态遮挡下的点击穿透、可见光标和受控窗口紫色细框与模型收图同轮对照、真实应用间切换时的边框交接、独立计算器及前台交接，见[验收清单](../../scripts/acceptance/computer-use/verification.md)。连续采样有间隙，不能据此承诺所有应用全程无干扰。
- **兼容性缺口**：后台自绘区域可能忽略单击，部分原生应用的全选、撤销和重做无效，WKWebView 和 Electron 对相同页面的响应不同，见[已测范围](../../packages/computer-use/computer-use-macos/README.md#后台)。窗口元数据不能确认另一应用内部的编辑焦点，应用也可能自己置前或改变层级。要在支持的系统版本和常用应用上逐一复验；独立操控不激活应用、不自动重放。单次直接操作需本人另行确认。

## Windows 原生隔离

- [Windows 命令执行](../design-docs/tool-system/agent-windows-shell.md)只在一台 Windows 10 上实测了 AppContainer 离线隔离，MXC 只测了不可用分支。AppContainer 跳过依赖树与源硬链接，只回写新增和修改，不支持同步删除与重命名。要在支持 ProcessContainer 和拒绝路径规则的 Windows 上以 `ACTSPACE_TEST_WINDOWS_SANDBOX=1` 跑后端测试，验证受限父子进程并复测读取 Git 配置的兼容性。确认原生隔离前，发布说明保留能力限制。

## Windows 桌面体验

- **实机没验的**：桌面「允许」按钮（单次允许是测试客户端点的）、真实外部引擎账号、休眠恢复、多屏。有文件符号链接权限的 Windows 环境还要跑工作区的 4 项文件链接用例。已验范围见 `docs/histories/2026-12/20261214-2208-windows-compatibility.md`。
- **和 macOS 的差别**：只能用默认应用和资源管理器打开文件，没有关联应用列表。便携 ZIP 未签名，靠手动更新。空配置首窗和 Host 就绪是两个指标，高负载下要分别记录。
- **PowerShell 探测的耗时只在 runner 上量过**：就绪和退出时间是在 GitHub 的 Windows runner 上对比的（`docs/histories/2026-12/20261221-1621-pwsh-probe-windows-measure.md`、`docs/histories/2026-12/20261221-2132-pwsh-probe-cancel.md`），那些机器的实时扫描关着。实时扫描开着的真机没量，桌面端的退出时间没量。每次启动的 4 次 PowerShell 见[性能待办](perf-backlog.md)「启动」S12。
- **沙箱后端的探测不能取消**：`appcontainer.exe --probe` 最多 15 秒，`wxc-exec.exe --probe` 5 秒，nono 两次各 3 秒，seatbelt 3 秒。探测还在跑时退出 Host，要等它结束或超时。Windows 上带沙箱组件时，前两个在 Host 就绪后马上在后台开始。
- **改名盖掉旧文件会被拒绝**：写临时文件再改名的地方，目标文件正被别的句柄开着时改名报 `EPERM` / `EBUSY`，这一次写入失败（原理见[学习文档](../learnings/2026-07/atomic-json-registry-write-transactions.md)第 5 节）。用 `@actspace/shared` 的 `replaceFileWithRetry` 短暂重试的有五处：自进化状态、工作区配置、工作区文档、写文件工具、Markdown 会话记录。同样写法、没有重试的约 27 处（按 `rename(` 搜，去掉改目录名的和目标一定不存在的），分布在 `append-store`、`roster`、`space`、`im/subscription`、`agent-service`、`harness-repo`、`harness-evaluation`、`plugin-manager`、`boot`、`agent-host`、`settings`、`session-persistence-jsonl` 和桌面端主进程。没有逐处判断哪些会在写的同时被读到（同一个进程里自己的一次读也算），有些失败时也不清理临时文件。要做的：逐处看读和写会不会重叠，会的换成 `replaceFileWithRetry`；再考虑收成一个公共的原子写函数。

## Agent 存储遗留

- **没有存过摘要的会话**第一次列出时仍然整份读、整份折叠，见[性能待办](perf-backlog.md)「启动」S8。真实大历史上的峰值内存没有量。不恢复通用层直接读 JSONL 偏移的做法。
- **编辑重发移除的轮次，附件留着**（用户定的，见[编辑重发的设计](../design-docs/agent-runtime/agent-edit-resend-rewind.md)第 6 节）。两种少见的情况下附件仍会被解除绑定、满 24 小时后删掉：待核对名单 `host-uploads/unsettled.json` 缺失、损坏或结构不受支持，[上传服务](../../packages/host/agent-host/src/uploads.ts)重新枚举条目；任务被接纳后把附件移出名单的那次写盘失败，Host 重启之前这一轮又被移除。要分得出来，得去 `recovery/` 的归档日志里找这次提交，或者在附件的状态文件里记下任务被接纳过。没有做。

## 模型连接与计量

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 估算来源 | [模型目录](../design-docs/model-context/agent-model-catalog-and-usage-cost.md)可跨商选同名价格。手动添加会预填近似项，与原定的同商、同区和主动确认要求有出入。 | 确认跨商选价和近似项的默认行为，覆盖同名、日期变体、区域和中转场景。 |
| 2026-12-23 | 统计悬浮卡 | [明细](../../apps/desktop/src/renderer/components/usage/usage-stats-model.ts)把 CNY 快照的原始单价和估算分项直接标成美元，合计已折算。缺快照的历史费用也可能被标作服务商返回。 | 用 CNY 快照和缺来源的历史非零记录核对单价、分项、合计与来源，统一币种和来源提示。 |
| 2026-12-23 | 移除模型后的默认项 | [设置合并](../../packages/llm/llm-service/src/model-settings.ts)能把其他连接上首个已启用的模型写成默认项，未做完整可用性检查，撤销提示却让用户重新选择。 | 确认自动改选是否符合预期，统一[用途规则](../design-docs/model-context/agent-multi-provider-llm.md)、界面提示与测试。覆盖删除、撤销和无可用模型。 |
| 2026-12-23 | 连接详情 | [连接页](../../apps/desktop/src/renderer/components/settings/models/ConnectionDetailPage.tsx)里，Anthropic 未设缓存时下拉框显示 5 分钟，聊天请求可用 1 小时。 | 核对缓存默认值、显式设置和实际请求，在界面区分跟随模式与固定时长。 |
| 2026-12-23 | 切换到容量未知的模型 | [上下文估算](../../packages/util/shared/src/context-estimate.ts)可能沿用上一模型的窗口，与当前模型事实和[面板](../design-docs/frontend/front-Context面板规范.md)显示有差异。 | 复查已知到未知的切换、恢复和压缩阈值，明确历史窗口能否沿用。 |
| 2026-12-23 | 轻量任务 | [用途选择](../design-docs/model-context/agent-multi-provider-llm.md)不检查 Key。`utility` 无法解析时跟随服务默认项，可能把标题或摘要送至和当前主会话不同的服务商。 | 确认候选约束、回退目标和提示。用不同连接分别绑定会话、服务默认与轻量任务，验证停用、删除和缺凭据。 |
| 2026-12-23 | 历史计量 | [统计读取](../../packages/util/shared/src/usage-cost.ts)会将有限负数截为零。Host 的 `configured` 价格快照也不区分手填、目录和服务商有效价。 | 覆盖无效历史费用、缺币种和可信零值。确认需要保留的价格来源和降级提示，不回写旧 Journal。 |
| 2026-12-23 | 模型适配 | [兼容分支](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)对 DeepSeek 图片依赖字面 providerId，未知 Anthropic 模型的部分推理参数依赖字面值 `custom`。新连接 ID 有随机后缀。旧签名缺回放信封时也可能跨连接透传。 | 分别核验新旧连接的图片、上传、签名和跨服务商切换，记录期望兼容边界。 |
| 2026-12-23 | 凭据轮换 | [请求准备](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)后重试复用已绑定的 Key。轮换或撤销对已准备的请求无法保证立即生效。 | 确认撤销与轮换的生效边界，覆盖准备后变更、重试和连接失效，防止回退到无关连接。 |
| 2026-12-23 | 图片检查 | [图片检查](../design-docs/tool-system/agent-image-inspection-tool.md)在 Host 上使用默认聊天路由，有端口时先读制品再准备请求。设置里另有看图用途。 | 确认可用性检查时机和选模约定，覆盖两类绑定不同、没有凭据及重试时配置变化。 |
| 2026-12-23 | 图片生成 | [生图要求](../design-docs/tool-system/agent-image-generation-tool.md)以用户明确意图为前提。工具校验证明不了用户意图，普通子智能体也可能继承这个工具。 | 确认意图校验放在哪一层、子智能体该不该继承。分开核对工具可见、请求发出和实际费用。 |
| 2026-12-26 | 参照已知模型填 | [连接详情](../../apps/desktop/src/renderer/components/settings/models/ConnectionDetailPage.tsx)给目录里没有的模型填上下文和价格时，只能参照各连接里已经有的目录模型。界面层读不到整份[模型目录](../design-docs/model-context/agent-model-catalog-and-usage-cost.md)。 | 确认要不要给界面层加一个读目录的接口，让用户能从整份目录里挑；定下来之前保持现状。 |

## 前端设计 token 遗留

设计 token 收口后留下的写死值和没统一的控件：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-09-26 | renderer 间距 | 组件里还有 `p-[7px]`、`gap-[9px]`、`py-[5px]` 这类间距写死值，按文件计数记在 `scripts/spacing-literal-baseline.json`，`check:frontend-tokens` 守住只减不增。存量集中在 `right-panel/`、`space/`、`messages/`。`w-[…]` / `h-[…]` / `max-w-[…]` 等尺寸任意值不在此列。 | 不做一次性全量替换（会改几十个文件的视觉，无法逐个复看）。改到哪个文件就把它的任意值收到相邻刻度并收紧基线，规则见 token 规范 §6。 |
| 2026-09-26 | 内容边界 CSS | `styles/markdown.css`、`diff.css`、`tool-result.css`、`web-tool.css` 内部仍用 px 字号。 | 这些文件服务模型输出和第三方 DOM，改为 `var(--text-act-*)` 前需逐个对照渲染结果。 |
| 2026-11-09 | 图标尺寸 | renderer 与 web 里约有 190 处 `size={13 / 15 / …}` 等非档位值（档位见 `front-视觉token规范.md` §12），没有纳入 `check:frontend-tokens`。 | 按区域在 Electron 里对照收敛到相邻档位（13→14、15→16），改完再给脚本加 `size` 档位规则；期间不新增非档位值。 |
| 2026-09-26 | 未迁移的按钮形态 | 菜单项（Composer 命令菜单、模型列表）、下拉触发器（Composer 模式 / 模型选择器）是各自的样式常量；Composer 附件删除按钮、Sidebar 会话行置顶 / 归档等内联按钮没有改成 `IconButton`。原生按钮数由 `check:frontend-tokens` 的基线守住。 | 改到 Composer 时迁移；分段控件见「基础组件」一行。 |
| 2026-12-20 | 文字对比度：检查脚本看不到的三类 | `check:frontend-theme` 只比 token 的色值，下面三类看不到（数字是浅色 / 深色）。一、文字或图标上再叠 `opacity`：回复下方的操作图标（`conversation/TurnActions.tsx` 的 `opacity-65`）不悬停时 2.77 / 3.07，图形的门槛是 3；设置 › Agent 服务器里离线那一行（`HostServerRow.tsx` 的 `opacity-60`）的地址 2.52 / 2.82。二、语义色：危险色、信息色在页面底色、`surface-subtle` 和各自的浅色底上是 4.0–4.5。三、代码高亮色（`markdown.css` 的 `--md-hl-*`）：浅色主题的注释 2.27、字符串 2.83、函数名 3.58，深色的注释 3.84。禁用态和流式尾巴的淡入也不到门槛，没有算进来。 | 一：这两处换一档文字色，不叠透明度；改完可以让脚本拦 `text-text-faint` 和 `opacity-*` 写在同一个类串里。二：语义色连同各自的浅色底一起调，单独出方案。三：换一套在代码块底色上过 4.5 的高亮色，浅色、深色对照着改。 |
| 2026-12-21 | 轨迹页样式的遗留 | 一、`styles/trajectory.css` 里约 20 个类名在组件里找不到（`.tjb-control*`、`.tj-historyLoading*`、`.tj-eventHeader`、`.tj-message*`、`.tj-resultBlocks*`、`.tj-attachments*`、`.tj-toolUpdatePayload`）。二、助手色块里「等首个 token」那一段的对比度是 2.11 / 2.52，图形的门槛是 3。三、JsonTree 的语法色（`--act-json-*`）和聊天区代码高亮（`--md-hl-*`）是两套。四、`tokens.css` 的六个 `--act-analysis-*` 没有组件用。五、键盘焦点框是 1px（「加载更早的历史」按钮 2px），全局 `:focus-visible` 是 3px、按钮 2px。六、被时间范围或搜索排除的行靠 `opacity` 调暗，对比度没有量。 | 一：对照 DSH 确认不会再用后删掉。二：换成不靠明度区分的画法（比如描边加浅色填充）。三：等代码高亮换色时一起定一套。四：确认没有计划中的用处后删掉。五：在密集的表格里试 2px，看行和页签会不会显得太重，再定。 |
| 2026-12-22 | 旧别名变量 | `styles/tokens.css` 的别名层（不带 `act` 前缀的 `--font-mono`、`--color-text-muted`、`--radius-md` 这一类）是给存量 CSS 读的，还剩 19 个、一百多处引用，集中在 `markdown-editor.css`、`diff.css`、`markdown.css`、`tool-result.css`、`web-tool.css`、`deep-search.css`。`check:frontend-theme` 只核对 `var(--act-*)` 的引用有没有定义，别名写错名字不会报。Web 端那份 `tokens.css` 不带这一层。 | 按文件把引用换成对应的 `--act-*`，一个别名的最后一处引用换掉后删掉它那一行；不新增别名。全部换完后删掉这一层，并让 `check:frontend-theme` 拦不带 `act` 前缀的 `var()`。 |
| 2026-12-23 | 拼类名的写法 | 用数组 `.filter(Boolean).join(" ")` 拼类名的有 3 处（`components/Composer.tsx`、`components/sidebar/SessionRow.tsx`、`components/messages/ThinkingBlock.tsx`），和 `cn` 等价。`check:frontend-tokens` 只拦直接写在 `className` 上的模板字符串，先赋给变量再传进去的不拦。 | 改到这三个文件时顺手换成 `cn`。赋给变量的写法多起来的话，让检查按变量名（`…Class`、`…ClassName`）也拦。 |
| 2026-12-22 | 检查脚本报的行号 | `check:frontend-tokens` 报的行号会比实际的小：`check-frontend-design-tokens.mjs` 的 `stripComments` 删注释时把块注释里的换行、整行注释前面的空行一起删了，前面有几行这样的注释就差几行。所有规则都受影响。 | 删注释时保留换行（换成同样行数的空行），并给行号补一条测试。 |
| 2026-12-25 | 手机端文字扫光 | `apps/web/src/styles/web.css` 的 `web-shimmer` 循环改 `background-position`，过程行进行中时每一帧都重画。登记在 `scripts/check-frontend-design-tokens.mjs` 的 `LOOP_ANIMATION_ALLOWLIST`。 | 改成桌面端 `.tool-log-shimmer` 的写法（[动画规范](../design-docs/frontend/front-动画规范.md) §3），然后删掉例外。 |

## Desktop 前端组件遗留

Desktop 组件拆分、操作反馈与会话状态上的问题：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-30 | 长会话代码块键盘访问 | 桌面端可访问性检查在 480 像素宽的长会话亮暗主题下各报 20 个代码块滚动区域无法聚焦。改动前的 a69f0ae8f 也可复现。 | 检查有横向溢出的代码块能否用键盘聚焦和滚动，修复后重跑 `pnpm --filter @actspace/desktop test:a11y`。 |
| 2026-12-23 | 工作区 Git 操作 | [工作区服务](../../packages/workspace/workspace/src/workspace-environment-service.ts)在子目录预检及暂存，提交命令没有路径限制。在隔离仓库用 `git commit --dry-run` 核对，勾选和不勾选「包含未暂存的变更」时，预览均包含其他目录已暂存的文件。 | 确认预期提交范围。按[环境与 Git](../design-docs/frontend/front-environment-and-git-actions.md)补验仅有会话读权限的工作树、失败提示和推送目标预检。 |
| 2026-12-23 | 工作树创建失败 | [回滚保护](../design-docs/frontend/front-workspace-git-worktree-context.md)要求保留既有目录和用户内容。[准备服务](../../packages/workspace/workspace/src/workspace-git-context-service.ts)在分配前查重，失败后强制清理前缺少二次归属和内容检查。 | 在隔离仓库覆盖并发占用目录、分支冲突、创建后用户已写入等情况。无法证明归属和安全时保留现场。 |
| 2026-12-23 | MCP 占位页 | `ExtensionsPage.tsx` 仍有未提供功能的 MCP 页，与[入口规范](../design-docs/frontend/front-文案与状态表达规范.md)冲突。 | 确认隐藏入口或接入可用功能，验收键盘导航和直达入口。 |
| 2026-12-23 | Chat 模式提示 | `ComposerPalette.tsx` 称「纯对话，不使用工具」，与[实际模式能力](../design-docs/agent-runtime/agent-forms-and-modes.md)冲突。 | 更新入口说明，分别核对普通与启用深度搜索时的工具列表。 |
| 2026-12-23 | Plan 模式提示 | `SideChatView.tsx` 称「只用只读工具」。[模式规则](../design-docs/agent-runtime/agent-forms-and-modes.md)还允许维护待办等操作。 | 让侧边对话提示和实际工具范围一致，分别检查主会话与侧边对话。 |
| 2026-12-23 | 会话统计 | [输入框](../design-docs/frontend/front-聊天输入框规范.md)的工具用时只覆盖已载入记录。长会话往前翻页时，数字会随快照变化。 | 确认应展示整段会话还是已载入范围，并在重开、翻页、实时增量时核对用时和提示。 |
| 2026-10-06 | renderer / 文件行数 | 超过 500 行的文件：`App.tsx`、`settings/SettingsPrimitives.tsx`、`trajectory/builder.ts`、`workspace/WorkspaceChromeControls.tsx`、`stats/stats-ui.tsx`、`components/Composer.tsx`、`components/WorkbenchLayout.tsx`、`harness-stats/HarnessStatsCards.tsx`、`settings/models/ConnectionDetailPage.tsx`。SettingsPrimitives 剩下的组件都被两个以上设置文件使用，再降要拆成多个文件。 | `App.tsx` 见「`App.tsx` 装配层」一行。SettingsPrimitives 按行 / 表单控件 / 菜单拆成 `settings/primitives/`；WorkspaceChromeControls 按控件拆；`builder.ts` 按事件种类拆成 `trajectory/builders/`（纯函数，带单测）；`stats-ui.tsx` 把 `DataTable`、环形图、`StatsCard` 各自成文件；HarnessStatsCards 按卡片拆；WorkbenchLayout 先把用量统计的读取（`loadUsageStatistics`、`cancelUsage`、进度状态和三个 ref）拆成 `workbench/use-usage-statistics.ts`；Composer 和 ConnectionDetailPage 刚过线，改到时一起收。 |
| 2026-12-19 | renderer / `App.tsx` 装配层 | 会话列表、当前会话读取、工作区与模型、任务队列与审批、发送与中止、evict、会话动作、侧边对话八件事写在 `App.tsx` 的一个函数体里。拆分计划（每件事拆成一个 `use-*` hook，App 只留装配，目标 300 行以内；Context 字段和 `WorkbenchLayout` 的 prop 不变，`test/app-*.test.tsx` 不改就通过）没有开始。 | 要做时重新立项。原计划带每件事的行数、目标文件和里程碑顺序：`git show d7be2aaf:docs/exec-plans/active/20261110-app-assembly-split.md`。 |
| 2026-10-06 | renderer / 手写弹层 | `right-panel/RightPanelTabStrip.tsx` 的标签溢出菜单（菜单项里嵌「关闭标签」按钮）没有迁到 `components/ui/`，自己监听 Escape 和外部点击。 | 先改交互（关闭按钮挪出菜单项或改子菜单）再换 `ui/Menu`。 |
| 2026-10-06 | renderer / 死入口 | `ProviderKeyModal` 打不开：`SettingsPage` 传下去的 `onConnectProvider` 在 `settings/sections/` 里没有调用方。 | 确认 Provider Key 是否已全部改由模型连接向导录入；是就删掉 `ProviderKeyModal` 和这条 prop，否则补上入口。 |
| 2026-10-06 | renderer / 窄窗 | 窗口最小宽度 480 时打开侧栏覆盖层，会话右键菜单的「复制」子菜单（208px）左右都放不下，翻到左侧后左边约 52px 出界。Radix 只翻转，不在水平方向挪。 | 子菜单加 `max-w-[calc(100vw-16px)]` 并允许文字截断，或窄窗下把两个复制项平铺到主菜单。 |
| 2026-10-06 | renderer / Composer 跨会话状态 | Composer 不按会话重挂：远端会话 A 发送中切到 B，B 的发送按钮也被 `sending` 禁用，直到 A 的请求结束；A 里选的模型运行时选项会带到 B。A 发送中切走、随后失败时，附件只靠 App 的恢复草稿（不带预览）找回，原来的预览 URL 不释放。 | `sending` 按 `draftKey` 记；运行时选项按会话存；失败时把附件写回 A 的附件草稿，和 `draftRestore` 的顺序一起定。相关代码在 `composer/use-composer-send.ts`、`use-composer-model.ts`，单独做一个「Composer 草稿按会话隔离」小计划。 |
| 2026-11-10 | renderer / 无障碍 | Biome a11y 组按 `recommended` 打开，有 8 条是 warn；存量大、修法等于重做交互语义的 6 条关着：`useSemanticElements`、`useAriaPropsSupportedByRole`、`noStaticElementInteractions`、`noNoninteractiveElementInteractions`、`noNoninteractiveTabindex`、`useFocusableInteractive`，主要是 `div` / `tr` 上的 `onClick` 和手写 `role`。分层与各条原因见 `docs/coding-standards/lint-conventions.md`。 | 先清 warn 并升 error（`useKeyWithClickEvents` 的多数可以直接换 `PlainButton`）；6 条 off 的规则等桌面端 a11y 专题，按 `right-panel/`、`trajectory/`、`settings/` 分批打开。 |
| 2026-12-19 | renderer / 基础组件 | `components/ui/` 没有 `Textarea`：输入框是 Composer 自己的。分段控件（预览 / 源码切换）是各自的样式常量。 | 先盘点各处输入框、分段控件的真实复用点，再各做一个切片；规范写进 `docs/design-docs/frontend/front-组件与交互模式规范.md`。 |
| 2026-12-21 | renderer / 勾选行 | 两处「整块可点」的勾选没有并进 `ui/Checkbox`：模型能力的勾选 chip（`settings/models/model-fields.tsx` 的 `Chip`）和「获取可用模型」对话框里的模型行（`settings/models/FetchModelsDialog.tsx`）。它们是 `role="checkbox"` 的按钮，只共用了方块 `CheckMark`，行的样式、禁用和已选的处理各写各的。 | 出现第三处时，在 `ui/Checkbox.tsx` 里加一个整块可点的勾选行，三处一起换；规范见组件规范 §11。 |
| 2026-12-23 | renderer / 状态点 | 设置页的 `StatusDot`（`settings/SettingsPrimitives.tsx`）是圆点加文字的叠加写法，和[文案规范](../design-docs/frontend/front-文案与状态表达规范.md) §4「有文字位置的状态只写文字」不一致。 | 设置页改版触及时改成只留文字。 |
| 2026-12-23 | renderer / 失败只写控制台 | 在 IDE 中打开失败（`App.tsx` 的 `handleOpenWorkspace`）和「归档全部」部分失败（`handleArchiveWorkspace`）只 `console.error`，界面没有提示。要求见[左侧会话栏规范](../design-docs/frontend/front-左侧会话栏规范.md)。 | 两处各给一条可见的失败提示，部分失败时写明没归档的个数。 |
| 2026-12-22 | renderer / 窄窗 | 模型菜单的选项面板（Thinking、Effort）在窄窗口里两边都放不下时叠在菜单上（`composer/model-options-placement.ts`；跟进输入框在窗口窄于约 530px、新建页的输入框在窄于约 570px 时）。① 面板盖住菜单右边一条，别的行的「编辑」和选中的勾被盖住，要换一个模型编辑得先收起面板；按 Esc 关的是整个菜单，不是只收起面板。② 面板的底色是 96% 不透明的，叠在菜单上时下面的字会透出一点，深色主题下看得出来。 | 窄窗口下改成在同一张卡片里换页（Skills 下钻的做法，带返回），或者让 Esc 先收起面板；面板叠着时底色换成不透明的。 |
| 2026-12-22 | renderer / 模型菜单 | 模型菜单点「编辑」时，选项面板本该贴着被编辑的那一行，实际总是和菜单顶边对齐：`composer/ModelPicker.tsx` 拿列表的高度减面板的估计高度（`MODEL_OPTIONS_ESTIMATED_HEIGHT_PX`，292）当 `top` 的上限，而列表最高只有 290px，上限恒为 0。 | 要贴行，就用量出来的面板高度代替估计值，和 `composer/model-options-placement.ts` 的 `modelOptionsShiftUp` 合在一起算；不打算贴行，就把这段算式和估计高度的常量删掉。 |
| 2026-12-22 | renderer / 点击目标 | 按元素的盒子量，最短边不到 24px 的可点控件：轨迹页请求分界上的圆点按钮（`tj-requestBoundaryControl`）；输入框工具行的「上下文用量」；压缩分隔线上的「在轨迹中查看」；使用统计明细表里的文字按钮；「还有 N 个在处理中」「显示全部 N 个」；交付卡的「更多打开方式」；`Switch` 本身；轮次导航的刻度。量的是盒子，不是实际点得到的范围；WCAG 2.5.8 对周围留够空的目标有例外，哪些算得上例外没有逐个核对。 | 先逐个看周围 24px 里有没有别的可点控件，没有的不用改。要改的用伪元素扩可点区域，不改外观（`sidebar/WorkspaceSection.tsx` 的图标槽、`sidebar/SessionRow.tsx` 的标题按钮是现成的写法），并在 `apps/desktop/scripts/test-control-bounds.mjs` 里补上对应的检查。轮次导航的刻度是这个控件的形态，不按这条处理。 |
| 2026-12-19 | renderer / Composer `@` 文件引用 | 编辑器内的 `@` 文件引用没有实现：Composer 正文是原生 `textarea`，仓库里只有 ProseMirror 依赖和 `test/editor-poc.test.tsx` 的可行性验证。 | 目标设计在 `docs/design-docs/frontend/front-composer-file-mentions-and-response-annotations.md` 第 4 节。要做时重新立项，原子计划和验收清单：`git show d7be2aaf:docs/exec-plans/active/20260928-composer-mentions-annotations/pb-editor-file-mentions.md`。 |
| 2026-12-19 | renderer / 错误边界覆盖 | 渲染抛错的兜底（`components/ui/ErrorBoundary.tsx`）包的位置见[组件规范](../design-docs/frontend/front-组件与交互模式规范.md) §1。没有单独一层的：① `ConversationView` 里轮次以外的部分（分轮、横幅、轮次导航、吸顶提问、轨迹视图）抛错，换掉的是整个主栏，输入框跟着没了。在滚动区里再包一层的话，重试后滚动容器是新元素，`conversation/use-conversation-scroll.ts` 的观察者还挂在旧元素上，贴底跟随会坏。② Space 工作台里面：标签内容抛错换掉整个主栏，在 Space 里切标签、进出 Space 设置不会自动重试，要点「重试」；Space 右栏抛错落到整窗。③ `apps/web` 只有根部一层，某一页抛错时列表和其他页一起换掉。④ 懒加载的分块加载失败时，局部的「重试」没有用（`React.lazy` 会记住失败的结果），要靠整窗的「重新加载」。 | ① 先让 `use-conversation-scroll.ts` 在滚动容器换了元素时重新挂观察者（高频路径，按 `docs/coding-standards/perf-memory-conventions.md` 验证），再包。② Space 的标签内容和右栏各包一层。③ Web 按页包（会话页、设置页），兜底里留返回。④ 加载失败后换一个新的 `lazy` 组件再试。新包的位置写进组件规范 §1，并在 `test/error-boundary.test.tsx` 里各补一条。 |
| 2026-12-19 | renderer / 错误日志 | 主窗口页面的报错写进 `desktop-v2.log`（`apps/desktop/src/main/renderer-error-log.ts`，条目见[稳定性与可运维性](../RELIABILITY.md)「本地排障入口」）。没做的：① 日志里的堆栈是压缩后脚本的 `行:列` 和短函数名，生产构建不出 sourcemap，对不回源码。② 主进程只拿得到控制台文本：`console.error("…", error)` 里的错误对象只剩一行消息，普通对象是 `[object Object]`。打了堆栈文本的只有错误边界、没接住的异常和 Promise 拒绝三处。③ 资源监控悬浮窗的页面没接。④ `apps/web` 的报错只在浏览器控制台里，没有落到 Host。⑤ 日志只在启动时滚动，所以按应用一次运行 500 条封顶，写满后这次运行里新的报错不记。⑥ 脱敏只认 `sk-` / `key-` / `token-` 开头的密钥、Bearer 令牌和网址里的用户名密码。 | ① 发布构建另存一份 sourcemap（不随安装包分发），加一个按 `文件:行:列` 查源码的脚本。② 要事后排查的失败改成打 `error.stack`。③ `ResourceMonitorController` 建窗口时同样挂 `RendererErrorLog`。④ 等 Web 端有上报通道再做。⑤ 日志改成运行中也滚动后，去掉这个上限。⑥ 有新的密钥格式时加进 `renderer-error-log.ts` 的 `redact`；日志外发前人工看一遍。 |
| 2026-12-21 | renderer / 读屏结构 | 聊天页每轮的标题和结束时的播报见[中间消息区规范](../design-docs/frontend/front-中间消息区规范.md)「读屏结构」。没做的：① 没有用真实的读屏软件（NVDA、JAWS、VoiceOver、Orca）听过，只在 Chrome 里核对了可访问性树和播报区的内容；播报区整段替换、`h1` 上的 `aria-label`、标签上的 `aria-level` 各家怎么念没有验证。② 没挂载或视口外还没渲染过的轮不在可访问性树里（每一轮是 `content-visibility: auto`），要靠滚动或轮次导航让它渲染出来；点了轮次导航的按钮，焦点还留在按钮上；消息区窄于 640px 时没有轮次导航。③ 播报不能关，也不能只念「回复完成」不念内容。④ 队列里还有下一条时，上一条的结果可能不念：Host 紧接着开始下一条，界面没有回到空闲。⑤ 不在当前会话时跑完的一轮、等待审批的后台会话不念，只有侧栏的圆点。⑥ `apps/web` 的会话页是另一套组件，没有标题和播报。 | ① 在 Windows（NVDA）和 macOS（VoiceOver）上各走一遍：按标题跳、发一条消息听结束时的播报、触发一次审批。② 检测到辅助技术时（Electron 的 `accessibility-support-changed`，只有 macOS 和 Windows 有）不给轮次加 `content-visibility`，代价是长会话变慢，先量；点轮次导航后把焦点移到那一轮的提问标题上。③ 做成设置项之前先问用读屏软件的人要哪一种。④⑤ 要补就在 `App.tsx` 处理运行结束和审批事件的地方念，不靠当前会话的界面状态。⑥ 随 Web 会话页的下一次改动补。 |
| 2026-12-23 | renderer / 贴底跟随 | 跟随逻辑把自己确认过的底部位置记下来，滚动事件拿它来比。覆盖不到一种顺序：回复里某一块变矮之后是别的代码强制了布局（`scrollTop` 的收回发生在跟随逻辑之外），同一帧里内容又在一次不经过 `apps/desktop/src/renderer/components/conversation/use-conversation-scroll.ts` 的提交里变高，然后滚动事件先于 ResizeObserver 到。只看位置，这和「用户往上滚了 25px、同时内容变高」分不开。没有复现过，背景见 `docs/histories/2026-12/20261223-0855-follow-bottom-jsdom31-cn-rewrite.md`。 | 真的遇到再处理。要让改变高度的提交自己经过跟随逻辑：回复内部的提交（逐字显示那一步）在提交后调一次跟随，收回就一定发生在跟随逻辑里。代价是每一步多一次同步布局，要量。不改成按输入事件（滚轮、触摸、键盘）判断，原因见[学习文档](../learnings/2026-07/scroll-navigation-needs-one-scroll-source-of-truth.md)「位置变小不等于用户上滚」。这是高频路径，按 `docs/coding-standards/perf-memory-conventions.md` 验证。 |
| 2026-12-22 | renderer / 切换会话后的滚动位置 | 从一个会话切到另一个、两边会话区内容的总高度又正好相同时，视图停在中间，不在底部。切换时会话区先按占位高度排一遍并滚到底，可见的轮排出真实高度后本该由 `ResizeObserver` 通知、再滚一次；总高度正好相同时，这一帧里内容的高度从旧值变到占位值又变回旧值，观察器不通知。只在两个内容一样、轮数不超过第一帧挂载数（1440×900 的窗口是 6 轮）的合成会话之间见到，没有在真实会话里见到过。 | 换会话之后的下一帧再核对一次位置，不只靠 `ResizeObserver`。改之前先写一个在真实浏览器里能复现的脚本（jsdom 没有布局，复现不了）：两个内容一样、各 3 或 6 轮的会话来回切两遍，读会话区离底的距离。 |
| 2026-12-22 | renderer / 入场动画播完不留在元素上，真机没验 | 入场动画播完不留在元素上（[中间消息区规范](../design-docs/frontend/front-中间消息区规范.md)「入场动画」）只在没有显卡的 Linux 机器上量过，合成和光栅都是软件做的。没验证的：① Windows（ClearType）上淡入结束的那一下，字从灰度抗锯齿换成次像素抗锯齿，会变锐一点，碍不碍眼没有人看过。② macOS 上 Chrome 应当不做次像素抗锯齿，那样就看不出变化；这是推断。③ 有显卡的机器上的流式：软件合成下合成的开销少了一半，光栅多了约四分之一到三分之一，原因没有查实。 | 在 Windows、macOS 真机上各看一次：打开会话、发一条消息、看一条带代码块的长回复流式输出。流式时觉得卡，就在那台机器上录一次 Performance 面板。淡入结束时的变化碍眼的话再定：只回退流式块那一处（文字改成流式结束时整条一起换），或者整项回退（提交是单独的，见[性能待办](perf-backlog.md)已完成表）。 |
| 2026-12-19 | shared / 自定义模型推理配置的残留 | `packages/util/shared/src/custom-model-reasoning.ts` 的四个运行时导出（`REASONING_REFERENCE_MODELS`、`validateCustomModelReasoning`、`resolveCustomModelReasoning`、`applyCustomModelReasoning`）只有它自己的单测在用；`ModelDefinition.reasoningConfig` 除了类型定义没有读写方。设置页用的是 `thinking.levels` / `thinking.default`。官网 `apps/site/src/content/docs/model-selection.md`「自定义模型的推理配置」一节还写着「参考已知模型的能力」，设置页里没有这个选项，配图没有核对。 | 确认这套配置确实被 `thinking` 取代后，删掉模块、字段和单测，同步官网并核对配图。 |
| 2026-12-22 | renderer / axe 查出的存量 | `test:a11y` 在 7 个场景上报 5 条规则，按场景计数记在 `scripts/a11y-baseline.json`。一、`aria-allowed-attr`（WCAG 4.1.2）：消息输入框是 `textarea`，带着 `aria-expanded` 和 `aria-haspopup="listbox"`（`composer/ComposerInput.tsx`），文本框角色不允许 `aria-expanded`，`/` 命令菜单开没开可能读不出来。二、`label-content-name-mismatch`（WCAG 2.5.3）：按钮上看得见的字不在它的 `aria-label` 里，用语音控制的人照着屏幕上的字喊不中它。空态的「选择和谁开始」「选择工作区」「选择运行位置」，设置 › 通用的三个「编辑…」，轮尾的「展开全部 N 个交付文件」和「查看 <文件> 的改动」。三、`region`：标题栏的会话导航（`WindowChromeBar.tsx` 的 `div`，有 `aria-label` 没有角色）、标题的 `h1`、侧栏宽度分隔条不在任何地标里。四、`page-has-heading-one`：设置页没有一级标题。五、`color-contrast`（WCAG 1.4.3）：除一处外都是「文字对比度：检查脚本看不到的三类」一行登记的代码高亮色和危险色；另一处是侧栏会话行的「待审批」（`text-warning` 在选中行底色上 4.24，11px）。 | 一：`/` 菜单打开时把输入框做成 `role="combobox"`，或者去掉 `aria-expanded`、靠菜单自己的播报；要用读屏实测。二：标签以看得见的字开头（「Review：查看工作区变更」），或者去掉 `aria-label`、把补充说明放进 `aria-describedby`。三：导航改成 `nav`，标题栏放进 `header`。四：设置页的当前分区名做成 `h1`。五：「待审批」和警示色的方案跟语义色一起出。修掉一批就 `test:a11y --update` 收紧基线。 |

## Desktop 安全遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-11-09 | renderer / CSP `style-src` | `style-src` 仍含 `'unsafe-inline'`。headless Chrome 实测：`style-src 'self'` 下 innerHTML 的 `<style>` 和 `style` 属性都被拦，DOMParser + `importNode` 的 `style` 属性能活、`<style>` 不行，`adoptedStyleSheets` / `el.style.cssText` 可用；但 CodeMirror 的 style-mod 用 `<style>` 标签注入、Vite dev 也注入 `<style>`，要去掉 `'unsafe-inline'` 需三处同时改。 | mermaid 改 DOM 挂载 + `<style>` 转 `adoptedStyleSheets`；CodeMirror 传 `EditorView.cspNonce`，nonce 由 main 每次启动生成并随 CSP 头与 preload 下发；Vite dev 配 `html.cspNonce`。做完后 `style-src 'self' 'nonce-…'`。 |
| 2026-11-09 | main / git、ssh 子进程环境 | `hostChildEnv` 是白名单（基础变量加 `LC_` / `XDG_` 前缀），不传 `GIT_*`、`GIT_SSH_COMMAND` 这类自定义 git 变量；依赖它们的用户，Desktop 自己发起的 git / ssh 会和终端里的行为不一样。 | 有反馈再在 `HOST_ENV_PREFIXES` 加 `GIT_`，加之前评估 `GIT_CONFIG_*` 的注入面。 |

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

CI、发布和构建上没处理的事项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | CI / 评估文档 | [评估测试](../../packages/harness-evolution/harness-evaluation/src/test/docs.test.ts)直接读取的两篇设计文档都被 [CI 路径规则](../CICD.md#路径过滤)排除。 | 同步检查 `push.paths` 与 PR 的 `changes`。调整前，本地运行该定向测试。 |
| 2026-11-08 | Desktop main / git | `runGitCommand` 用 `execFile` 跑 git 并等 stdio 关闭；用户全局 `core.fsmonitor=true` 时，git 会为仓库拉起 fsmonitor 守护进程并继承管道，一次 `git status` 要等 20–30 秒才返回。测试侧已用 `GIT_CONFIG_GLOBAL=/dev/null` 隔离，产品侧没动。 | 在产品的 git 调用里加 `-c core.fsmonitor=false`（或改为 `spawn` + 只等 exit），用开启 fsmonitor 的真实仓库复验。 |
| 2026-11-08 | 测试环境 | `runtime-v2-output-reference-flow.test.ts` 对 `bash -lc` 的输出按行数断言，shell 启动时多打了告警行就失败。装了 nvm 的机器上用 `npx vitest` 跑会这样（`npx` 给子进程设了 `npm_config_prefix`，nvm 加载时多打两行）；用 `pnpm test`、`pnpm exec vitest` 跑通过，GitHub runner 上没这个问题。 | 断言改成只看目标行，或给测试用的 shell 传 `--noprofile --norc`。 |
| 2026-11-08 | Release / Windows | Windows 便携 ZIP 的 EXE 带的是 Electron 的图标和版本资源（FileDescription、ProductName 为 Electron），没有 Authenticode 签名，可能出现系统信誉检查提示。 | 按发行需求接入 Windows 图标、版本资源及签名，用实际成品核对属性和签名。签名要在具备证书的发布环境执行。 |
| 2026-11-10 | Release / macOS 签名 | 配了 `ACTSPACE_MAC_CODESIGN_IDENTITY` 时，`release-package.sh` 会给随包 Python 逐个签名（`.so` / `.dylib`，解释器带 `scripts/python-runtime/entitlements.plist`），签完再跑 `verify-python-runtime.mjs` 和 `codesign --verify`。这一段没执行过：`release.yml` 里这个变量一直是空的，macOS 包的 manifest 是 `signed: false`。 | 第一次配 Developer ID 证书打包时，看签名之后的 `verify-python-runtime.mjs` 这一步过不过；不过就按报错调 entitlements 或签名顺序。 |
| 2026-11-08 | Release | 四个平台的完整产物经 Actions artifact 中转到 Release（每次 tag 约 700 MB，保留 1 天）。 | 观察 Settings › Billing 的 Actions storage，超过一半再缩短中转保留时间；维持仅最终发布任务有写权限。 |
| 2026-11-09 | CI / `build` job | `ci.yml` 的 `build` job 和 `release-package.sh` 走逐包 `pnpm --filter ... build`，没有接 `setup-workspace` 的 `tsc -b` 缓存；`release.yml` 的每个平台和 `pnpm package:agent-cli` 也各付一遍逐包构建。两种方式在 CLI 和 desktop 依赖闭包上的产物比对过：共有文件的哈希全部相同；逐包 build 多一个 `packages/context/context-compaction/dist/OPEN_CODE_LICENSE.txt`（该包 `build` 脚本拷贝的许可证），`tsc -b` 多出各包 `dist/` 里的 `.tsbuildinfo`。 | PR 上的 `build` 验证的就是发布用的这条逐包构建链，只换这一个 job 等于少验一条路径，要换得连 release 链一起换：先让 `tsc -b` 那条路径也拷贝那个许可证文件、发布包里不带 `.tsbuildinfo`，再比对一次 renderer 和 Electron 主进程的产物。 |
| 2026-11-08 | Release / 首次实发 | 合并后自动公开桌面版本的完整流程没有在远端实发验证。 | 首次自动发布时按 `docs/CICD.md` 核对标签指向、Pre-release 或 Latest 标记、六个应用包、来源证明、清单、SBOM 与校验和。 |
| 2026-11-01 | 文档检查 | 能力目录 README 里「包之间怎么连」一节靠人工同步，`check-package-readmes` 不核对依赖方向（包表的类别、默认两列对照源码里的插件清单核对）。 | 没有排期。要核对的话，谁用谁的服务在各包 manifest 的 `injects` 和 `contributions.services` 里。 |
| 2026-11-09 | 测试环境 / 增量刷新 | `session-persistence-jsonl` 的 `refresh` 在文件大小不变时只比 `dev:ino:birthtimeMs:size:mtimeMs:ctimeMs`，同一个时间戳粒度内的等长改写会被当成没变。`refresh.test.ts > same-size rewrite falls back to a full read` 因此在部分机器上失败（`expected 'unchanged' to be 'replaced'`，2026-11-14 在云端 Linux VM 上复现），GitHub runner 上通过。 | 先让用例不依赖时间戳粒度；日志正常只追加，等长改写只会来自外部改文件，要不要给这种情况加内容校验另行决定。 |
| 2026-11-14 | CI / 包测试 | 两条和等待时间有关的用例在 `main` 的「包测试」上各偶发失败过一次：`packages/subagent/subagent` 的 `external.test.ts > runs a Codex task in the background, records it like any subagent and notifies the parent`（`expected [] to deeply equal ['root']`）；`packages/shell/tool-shell` 的 `node-ports.test.ts > runs subagent commands in the foreground and kills them at the time limit`（`expected 'failed' to be 'completed'`）。 | 两条用例各自在 runner 上反复跑，分清是测试里的等待太紧还是产品逻辑有竞态，再修。 |
| 2026-12-19 | 构建 / 前端包体积 | 启动预算（`pnpm check:startup-budget`）给桌面渲染端和 Web 的首屏 JS、CSS 设了上限，超过才失败。三样东西不在检查里：懒加载分块的大小；没登记在预算 `renderer.singleCopy` 里的库被打进两份（只登记了 highlight.js，Web 端一个都没登记）；上限以内的慢慢变大。 | 懒加载分块里查出重复依赖时把那个库登记进 `singleCopy`；分块明显变大时再给分块总量加上限。每次调高上限时在 PR 里写明多出来的是什么。 |
| 2026-12-20 | 构建 / 安装包体积 | ① 桌面端自己的 `node_modules` 有 23.3 MB，从主进程和 preload 的编译产物沿 import 静态能走到的只有 0.8 MB；走不到的 21.6 MB 里 `typescript` 占 19.9 MB。来路有两个。一是 `@actspace/cordis-adapter` 和它的依赖（`typescript`、cordis 的几个包、`js-yaml`）：`@actspace/sandbox`、`@actspace/session-persistence-jsonl`、`@actspace/session-journal` 的 `dependencies` 里都有它，主进程只用这三个包里不引它的入口，而 `pnpm deploy` 按包的 `dependencies` 装，不看引的是哪个入口。二是 `@actspace/context-texts` 和它用的 `yaml`：根 `package.json` 的 `dependencies` 里有它，`pnpm deploy --legacy` 把根项目的生产依赖也放进了部署目录，没有任何包引用。② 在跑过 `pnpm build:deps`（`tsc -b`）的工作区里打包，各包的 `dist/.tsbuildinfo` 会被带进安装包（约 10 MB），评估用的 Linux 命令行包（`scripts/package-agent-cli.mjs`）也一样。CI 是干净检出后直接打包，只影响本机打包和本机量体积。 | ① 两种去法，要用户定。一种是把主进程用的这几样（找随包 nono 的两个函数、写入租约、`SessionError`）放到不依赖 `cordis-adapter` 的包里；写入租约的用例和存储的用例混在 `storage.test.ts`、`recovery-boundaries.test.ts` 里，要一起拆。另一种是不动包的划分，打包时按编译产物的引用删掉走不到的包；`scripts/check-desktop-runtime.mjs` 的部署模式能核对删完之后引用都还解析得到，但它只认字面量的 `require` 和 `import`。哪种做完都要改 `scripts/test/desktop-runtime.test.mjs` 里的名单。`@actspace/context-texts` 该不该在根项目的 `dependencies` 里另外查。② `scripts/prune-deploy-dir.sh` 里删掉 `*.tsbuildinfo`，`scripts/package-agent-cli.mjs` 压包之前也删掉。量安装包体积时，改前改后要在同一个、没跑过别的构建的工作区路径里各打一次。 |
| 2026-12-19 | renderer 测试 / 报错守卫 | `apps/desktop/src/renderer/test/setup.ts` 的报错守卫只管 `console.error`，不管 `console.warn`。用例结束时还在路上的更新，守卫只查由 Promise 串起来的那一类，计时器、`requestAnimationFrame`、懒加载组件的结果不查：进入动画的那一帧、流式文字的逐帧输出、按帧合并的会话事件、子智能体面板的定时刷新、`React.lazy` 的分块都属于后一类。平时不报，是因为界面先卸载。 | 升级 React、Radix、Vitest 或 Testing Library 后这些用例报 act 警告时，按 [bridge 与 mock 规范](../design-docs/frontend/front-preload-bridge与mock规范.md) §8，用 `findBy*` / `waitFor` 等界面上的结果。warn 里出现过真问题时，再把 `console.warn` 也纳入守卫。 |
| 2026-12-23 | 依赖 / `pnpm.overrides` | 根 `package.json` 里的 `domutils: 4.1.2` 越过了 `css-select 6.0.0` 声明的 `^3.2.2`，换的是大版本（原因见 `docs/histories/2026-12/20261223-1317-fix-osv-domutils.md`）。它只经 `astro → svgo → css-select` 进来：SVGO 调 css-select 时传自己的适配器，官网也没有打开 SVG 优化，`domutils` 只被加载、函数不会被调用。 | `svgo` 换到 `css-select 7` 以上、锁文件里没有要求 `domutils ^3` 的包之后，删掉这一行 override。在那之前升级 astro 或 svgo、或者给官网打开 SVG 优化时，重新比一次官网产物。 |
| 2026-12-23 | CI / 没分到 runner 时自动重跑 | `ci-rerun.yml` 合并当天（2026-12-24）在 `main` 上真的走了一遍：合并后那次 CI 的 macOS 构建没分到 runner，它重跑了失败的作业，第 2 次通过，「发布」跟着触发（运行 `51544899876`，经过见 `docs/histories/2026-12/20261223-2231-ci-rerun-unassigned-runner.md`）。还有两样没有真的发生过：PR 触发的运行没分到 runner，这时要用 Actions 令牌读打开的 PR；重跑后又没分到、接着重跑第 2、第 3 次。另有三处限度。最多重跑 3 次、中间不另外等，救不回全部：按历史上相应时段排队的别的作业估，重跑 1 次救回三到五成，3 次七到八成，是估计不是实测；一直分不到时，这次 CI 比不重跑晚 45 分钟以上才定下来是红的；缺 runner 的时段比一小时长时救不回来。查「是不是最新」和发起重跑之间不到 1 秒，这中间有新推送时重跑会取消新的那次运行（按并发组的规则推出来的，没有在运行记录里见过）。`release.yml` 的打包作业没分到 runner 时不处理，最近 100 次「发布」运行里有 7 次只因为这个失败，都是 PR 演练。 | 手动运行一次「CI 自动重跑」，填一个 PR 触发的历史运行编号（例如 `51297153710`），摘要里应该是「不重跑。没有打开的 PR 停在这次提交上…」：这一步会用 Actions 令牌读 PR，读不出来会报是哪个请求失败。第一次连着重跑时，看第 4 次失败后那条「CI 自动重跑」的记录是不是 skipped。跑一两周后数一下：没分到 runner 的运行里，重跑后变绿的占几成、各重跑了几次。和估计差得远就调上限（`ci-rerun.yml` 的 `if` 和脚本里的 `MAX_RERUNS`），或者改成隔一阵再重跑；「发布」要不要同样处理，等这一个跑稳了再定。 |

## 测试套件遗留

测试套件的完整性检查、性能守卫和启动预算之外的缺口。前两条同时登记在 `scripts/test-suite-manifest.json` 里，解决一条就删一条登记。测试清单、各项检查的基线、性能守卫、启动预算只能收紧，放宽要用户同意。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-19 | 测试 / 手动开关 | 7 组用例靠环境变量打开，没有 workflow 设这些变量（清单的 `envGates` 里写了 `manual` 的那几条）。它们要真实音频设备、支持 PSEC 的 Windows、解压好的安装包、付费账号，或者会把磁盘写满，只能手动跑。要真实音频设备的那一组在 `speech-playback.test.ts` 里，它也是清单 `platformUncovered` 里剩下的唯一一个文件。 | 列进发布前的人工验收清单。 |
| 2026-12-19 | 测试 / 渲染端 | `editor-poc.test.tsx` 的输入法用例在 jsdom 中仍跳过。触发工程检查时，[CI](../../.github/workflows/ci.yml) 的浏览器回归覆盖长会话滚动、Composer 加号面板、文件授权范围弹层和控件边界，另有截图对比和 axe 检查。[原生测试](../../scripts/test/platform.test.mjs)覆盖不可用数据目录、窗口挂载、preload 与 Host 就绪、正常退出，Linux 还测主进程启动预算。发消息、打开设置和切换会话仍需按[前端验收指南](../FRONTEND_VERIFICATION.md)走查。 | 选择常用路径在原生启动测试旁补 CDP 冒烟用例，另行记录真实交互覆盖。 |
| 2026-12-21 | 测试 / 手动验收脚本 | 两个用 Playwright 的验收脚本没有接进 CI，只能手动跑。① `scripts/acceptance/desktop-layout.mjs`（11 档宽度、5 档缩放、浅深两套主题下的工作台布局和设置导航）要先另起一个 `dev:renderer`。② `apps/desktop/scripts/verify-trajectory-electron.mjs`（真实 Electron 里的轨迹页、preload 和 IPC）跑不起来：写会话夹具时报 `Surface operation must not carry a node (old Session format)`，走不到启动 Electron 那一步；它靠 `ACTSPACE_PLAYWRIGHT_MODULE` 找 Playwright。 | ① 让脚本自己起开发服务器，加进「桌面端浏览器回归」。② 按 Session 格式重写夹具，跑通之后再决定要不要放到 `build` 的 Electron 用例旁边；不打算维护就删掉。 |
| 2026-12-19 | 测试 / git 配置 | `pnpm test` 用 `GIT_CONFIG_GLOBAL` 给各包的测试隔离了用户级 git 配置。直接跑 `pnpm --filter @actspace/workspace test`（以及别的会真的执行 `git commit` 的包）没有隔离：开发机开了提交签名或 fsmonitor 时，这些用例会慢到超时。桌面端在自己的 `src/main/test/setup.ts` 里隔离。经产品自己的 `runGitCommand` 起的 git 也拿不到这个隔离：`hostChildEnv` 只放行名单里的环境变量，`GIT_CONFIG_GLOBAL` 不在名单里，开了 SSH 提交签名的机器上提交照样走签名。 | 把隔离挪进这些包自己的 Vitest setup 文件。经 `runGitCommand` 的那些用例换一种办法：`HOME` 在放行名单里，测试可以把它指到一个空目录。 |
| 2026-12-22 | 测试 / 耗时 | 全量 `pnpm test` 在 4 核机器上约 13 分钟，量法和全部数字见 `docs/histories/2026-12/20261222-2014-test-duration-remeasure.md`。慢在三处。脚本那一段里最长的三个文件（`host-roundtrip-process.test.mjs`、`plugin-edit-process.test.mjs`、`desktop-forwarding.test.mjs`）占一半以上，一个文件里的用例是一条接一条跑的，再并行也快不过最长的那个文件。各包里 `apps/desktop`、`plugin-manager`、`runtime`、`apps/cli` 四个包占八成多；`runtime` 依赖 98 个包，`pnpm test:changed` 改任何一个插件包都会带上它。`plugin-manager` 和 `runtime` 的慢用例主要花在两处产品代码上：启动 git 子进程（`passive.test.ts` 平均每条用例 181 次），以及插件修改的类型检查（`packages/harness-evolution/plugin-manager/src/build.ts` 的 `checkTypes` 每次新建一个 TypeScript Program，把类型声明重新解析一遍）。用户让 Agent 改一次插件也要走这两处。这些用例启动真实的 Host，CPU 被占满时钩子会撞 30～60 秒的时限，`pnpm test` 为此把并发限在 CPU 数以内。 | 三件都没做，先后没有定。① `checkTypes` 把解析过的类型声明在进程里留着，下一次检查接着用（声明目录的内容变了要作废）；做之前先量检查一次插件修改在 Host 里要多久。② 数清楚 git 起了多少次：夹具建一个仓库起多少次，产品代码提交一次修改、读一次审查各起多少次，有没有对同一个引用重复读。③ 把 `host-roundtrip-process.test.mjs` 拆成两三个文件同时跑；拆之前先看几个文件同时各启动一个 Host 时有没有用例撞时限。`logs/test/last/timings.txt` 有每个单元的耗时，可以据此给单个包的测试时间设上限。 |
| 2026-12-21 | 测试 / 渲染端耗时 | 桌面端测试的时间几乎都在要 DOM 的文件上，这些文件跑在 vmForks 池里（`docs/histories/2026-12/20261222-1800-vitest-5-upgrade.md`）。代价是内存，靠配置根上的 `vmMemoryLimit: "800MB"` 压着。macOS、Windows 上没有跑过 vm 池，CI 只在 Linux 上跑这些测试。留着一处垫片：Vitest 5.1 的 jsdom 环境给 `URL.createObjectURL` 垫了一层，靠 jsdom 内部的 `implForWrapper` 把 jsdom 的 `Blob` 转成 Node 的；jsdom 31 把那个文件改名成了 `webidl2js-api.js`，找不到就抛「Vitest cannot read the bytes of a jsdom Blob」。`apps/desktop/src/renderer/test/setup-dom.ts` 接住这一种错，发一个不重复的 `blob:` 地址，不读字节。Vitest 的同一层垫片也管 `Request` 的 `Blob`、`FormData` 请求体，用例用到时会抛同一个错。每个要 DOM 的文件的 setup 里，mock bridge 的加载占得最多。 | 升级 Vitest 时把 `setup-dom.ts` 里 `URL.createObjectURL` 那一段去掉，跑 `test/setup-dom-environment.test.ts`，两条用例还过就说明 Vitest 已经能读 jsdom 31 的 `Blob`，垫片可以删。mock bridge 可以试试改成用例第一次用到时才加载。在 macOS 或 Windows 上跑渲染端测试，遇到只在 vm 池里有的问题时，先加 `--pool=forks` 绕过，再回来登记。 |
| 2026-12-22 | 测试 / 冷加载 | `apps/desktop/src/renderer/test/main-bridge-install.test.ts` 的「renders a fatal page instead of the App when a production build has no bridge」在用例里 `import("../main")`，整个 App 的冷加载算在这条用例自己的时间里，默认超时 5 秒。vmForks 池里它不紧（不到 1 秒），加 `--pool=forks` 单独跑是 2.5–2.6 秒，CI 的机器之间快慢能差到 1.6–1.75 倍。哪天这些测试换回 forks 池，它就可能偶发超时（`docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md` 说的那一类）。 | 换回 forks 池之前先处理：把冷加载挪出这条用例的计时，比如在 `beforeAll` 里先把 App 模块加载一遍（钩子有自己的时限）。不要直接调大这一条的超时：放宽超时要先问用户。改完按那篇学习文档比一遍各片里每条用例的耗时。 |
| 2026-12-23 | 测试 / 渲染端用例对先后顺序的依赖 | 换一份调度器把渲染端整套跑了两遍（act 之外的每次提交之后都让出，后面的任务排到已经排下的计时器后面，办法见[学习文档](../learnings/2026-12/element-appeared-before-its-effects-ran.md)），有 11 个文件的 17 条两遍都失败，另有 1 条只在一遍里失败，清单在 `docs/histories/2026-12/20261223-1947-resource-usage-test-race.md`。它们在正常的调度器下全部通过；这个条件比真实情况苛刻得多，没有逐条查它们在真实环境里碰不碰得上。 | 哪一条在 CI 上真的失败了，先按那篇学习文档的办法确认是不是这一类，再改那一条的等待，不要直接调大超时。要不要把 18 条都改掉、要不要让 mock bridge 的 `emit` 在没有订阅者时报错、要不要把这份调度器做成随手能跑的检查，都还没定。 |
| 2026-12-19 | 测试 / 覆盖率 | `pnpm test:coverage` 的数字只算每个包自己的 Vitest 测试跑到的自己的源码，别的包的测试（经 `dist`）和 `scripts/test` 下的进程级测试跑到的不算。进程入口（`apps/desktop/src/main/index.ts`、`apps/cli/src/runtime-v2/host.ts` 和 `host-command.ts`）由进程级测试启动，只是没算进来；worker 线程文件（`session-persistence-jsonl` 的 `query-reader-worker.ts`）是 0%，没有核对是没测还是没算。`desktop` 之外没测到的语句最多的是 `connections`、`stats-read-model`、`site`。 | 先看 `connections` 的数字低是真的没测，还是靠别的包在测。要把跨包和进程级的也算进来，得让所有进程都写 V8 覆盖率（`NODE_V8_COVERAGE`），再按 source map 合回 `src`，没有试过。 |
| 2026-12-23 | 测试 / 进程级异常 | Runtime 的直接测试覆盖不到完整进程的异常退出和各平台的资源释放。 | 改到启动、退出、租约和后台进程时，在 `scripts/test/` 的进程级用例里补对应的异常退出；平台相关的登记到「没有实机验证记录的功能」。 |
| 2026-12-19 | CI / 合并闸门 | `main` 的 ruleset 只把 `仓库基础检查` 设成了必需检查，`CI 汇总`（lint、类型检查、全部测试、三端构建）没有设。Agent 的 PR 都是维护者绕过评审规则合并的，绕过时必需检查也不拦，红着合并过多次，`main` 红着的时候之后合并的 PR 看不出自己有没有问题（一次事后审查见 `docs/histories/2026-12/20261223-2045-post-merge-ci-aftermath.md`）。`CI 汇总` 还会因为 GitHub 没分到 macOS arm64 机器而红（`not acquired by Runner`，约 15 分钟后取消）。`ci-rerun.yml` 遇到这种会自动重跑，最多 3 次（`docs/CICD.md`「没分到 runner 时自动重跑」）；3 次都没分到的，设成必需检查后还要人点一次「Re-run failed jobs」。 | 都要维护者在仓库设置里做，Agent 改不了。先把 `CI 汇总` 加进必需检查（见 `docs/CICD.md`「哪些 check 可以设为必需」）。再让绿的 PR 不用绕过就能合并，绕过才成为例外：把必需的批准数改成 0，或者让 Agent 用独立账号提 PR、由维护者批准。 |
| 2026-12-19 | 守卫 / 放宽要同意 | PR 上的「守卫数据检查」（`guard-data.yml`）在守卫数据被放宽时失败，维护者加 `允许放宽守卫` 标签后通过。三处没有管住：它不是必需检查，失败了不挡合并；Agent 的 PR 用的是维护者自己的账号，GitHub 上分不出标签是谁加的，「Agent 不自己加标签」靠约定，代码所有者评审也因此用不上（见 `docs/CICD.md` 的「代码所有者」）；守卫测试里的断言被改松、检查脚本里名单之外的改动、工作流文件里拿掉一步、`typecheck` / `lint` / `test` 这几条脚本被改，它都看不出来，完整的列表在 `docs/CICD.md` 的「守卫数据检查」末尾。 | 维护者在 ruleset 里把「守卫数据检查」加为必需检查。要真正的强制，让 Agent 用独立的机器账号或 GitHub App 提 PR，再打开 Require review from Code Owners。工作流里被拿掉的步骤和其余入口脚本可以接着加进同一个检查，要先想好怎么不对发布工作流的日常改动误报。 |
| 2026-12-22 | 测试 / 截图比对与 axe 的范围 | `test:visual` 和 `test:a11y`（[前端验证约定](../FRONTEND_VERIFICATION.md)「截图比对与可访问性检查」）只开 7 个静止的场景：空态、长会话（宽、窄）、审批卡、轮尾交付、侧栏、设置 › 通用。没有覆盖的：设置的其余分区、使用统计和 Harness 统计、轨迹视图、右侧面板、Space、子 Agent 与后台任务、Deep Search 和文档工具行；所有要点开才有的状态（菜单、弹层、悬停、对话框）；聊天正文的全元素排版（`markdown` 场景默认打开的是流式回放，截到哪一帧不一定）。基线只能在 Linux x64 上出；`playwright-core` 一升级浏览器就换、基线要重出，所以 Dependabot 不自动升它；跨机器逐像素一致只在两种 runner CPU 上验过。 | 改到哪块界面、现有场景又守不住时再加场景，不一次铺开（每个场景两张图，公共外观一改全部要换）。要收 `markdown`，先给它加一个只显示历史那一条、不起流式回放的参数。要点开的状态按需在 `SCENES` 的 `ready` 里点开。CI 上出现「没改界面却只差一两级颜色」的失败时，先看日志第一行的 Chromium 版本和 CPU 型号，确认是环境造成的再考虑给 `visual-compare.mjs` 加容差，并写明放掉了什么。 |

## 代码库审查修复遗留

工具、Runtime 和 Host 实现上的已知问题：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 文件编辑 | `tool-fs-write` 的 `edit_file` 单次删除行尾会吞掉后续 LF。CRLF、批量和跨行整行删除可留下空行。已在临时文件上复现，见[换行边界样例](../learnings/2026-06/20260602-text-delete-and-diff-hunks.md)。 | 确认整行删除对批量及跨行匹配的约定，修复行尾拼接并覆盖 LF、CRLF、文件末尾和差异计数。 |
| 2026-11-10 | 图片生成 / 下载地址检查 | `packages/image/tool-image-generation/src/node-ports.ts` 的 `downloadImage` 自己有一份公网地址检查，是 `web_fetch` 修之前的写法：检查时解析一次域名、`fetch` 再解析一次；带方括号的 IPv6 主机名被当成域名；域名解析出 `::ffff:7f00:1` 这种写法的回环地址时判成公网。网址来自用户配置的图片服务商的响应，不是模型给的。 | 把 `packages/web/tool-web/src/public-request.ts` 的地址检查和固定地址的请求抽到两个包都能用的位置，`downloadImage` 改用它。 |
| 2026-11-10 | `web_fetch` / 环境代理 | 设置了 `NODE_USE_ENV_PROXY=1` 时 `web_fetch` 仍然走 `fetch`：连的是代理，目标域名由代理解析，固定不了地址，检查的地址和代理实际连的地址可以不同。 | 需要时改成自己向代理发 `CONNECT` 到检查过的地址；先确认有没有用户在这种配置下使用。 |
| 2026-11-10 | Agent Host / 产物错误 | `NodeArtifactStore` 在产物不存在、产物不属于这个会话时抛普通 `Error`，设备收到的是 -32603 `Host operation failed`，看不出是哪种情况（Host 日志里有）。 | 这两种情况改抛 `HostError`（`NOT_FOUND`、`FORBIDDEN`）。 |
| 2026-11-14 | 构建配置 / `baseUrl` | `tsconfig.base.json` 的 `"baseUrl": "."` 让声明文件里出现 `import("packages/…/dist/x.js")` 这种以仓库根目录为起点的路径（2026-11-14 时 634 个声明文件里 4 处）。apps 解析不到，那个类型悄悄变成 `any`，`skipLibCheck` 下不报错。审查修复计划里的 PR 9，没有做。 | 去掉 `baseUrl`，重新构建后在 `dist/**/*.d.ts` 里搜 `import("packages/` 确认为 0。 |
| 2026-11-09 | `@actspace/shared` / 入口与拆包 | 契约分层只做了第一步（按领域拆文件、加边界规则，#75）。没评估的两项：`apps/desktop` 要不要改成从 `@actspace/shared/ipc` 这类子入口引用；被后端包引用的部分（模型目录、上下文估算、Harness 统计）和只被客户端引用的部分（IPC、会话投影、设置快照）要不要拆成两个包。 | 子入口只影响可读性，没人提就不做。拆包要改 45 个左右的 `package.json`，挑没有大 PR 并行的时候单独立项。 |
| 2026-11-13 | LLM 重试 / `LlmRetryScope` | `agent-llm-core-pi.md` §13 设计的 `LlmRetryScope`（一个 lease 覆盖一个逻辑请求的全部尝试和退避等待）没有实现。现在每次尝试的 lease 在它的流结束时归还，重试时重新取一次；退避期间 registration 被完整注销的话，重试报 `LLM registration … is disposed.`，这一步失败。生产里走不到：路由随 Harness generation 一起注册和注销，进行中的 Run 持有那个 generation 的 lease。直接使用 `LlmService` 并自己注销路由的调用方没有这层保护。见[当前实现与目标](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md#13-重试-generation-所有权)。 | 出现不经 Harness 就使用带重试的 LLM 调用的地方，或者 Run 持有 generation lease 的做法要改时，在 `llm-service` 里实现 `LlmRetryScope`，并补 §13 的回归测试（退避期间旧 registration 被注销）。 |
| 2026-11-13 | Agent Loop / `llm/stream` 钩子 | `llm/stream` 钩子在派发之后抛错时，那条已经派发的流没有人读，也没有人中止：路由的 lease 会归还，但这次请求要等回合被中止或 Provider 那边结束才停。适配器拿到的是整个回合共用的 signal，没有只属于这一次请求的中止手段；生产适配器也都没有实现 `cancel`。目前没有生产插件注册 `llm/stream` 钩子。 | 有插件要注册 `llm/stream` 钩子之前，给每次请求派生自己的 `AbortSignal`（回合的 signal 触发时跟着触发），钩子在派发后抛错时中止这一次请求。 |
| 2026-11-14 | Agent Loop / `agent/pre-step`、`agent/turn-stopping` | 事件规范原来写 `agent/pre-step` 可以「接受、改写或跳过候选 step」，`agent/turn-stopping`「返回第一个继续/停止决策」。Loop 没有实现过这两种能力：`agent/pre-step` 的返回值只写进 `step/start` 的 `metadata`，`agent/turn-stopping` 的返回值没有人读。2026-11-14 给干预点加类型契约时，规范和契约都按代码写了。目前没有生产插件注册这两个干预点。 | 需要让插件跳过一步，或者在一轮结束前让它继续时，先在 `packages/core/agent-loop/src/hooks.ts` 的契约里定下返回值的形状，再让 Loop 读它，规范的表跟着改。 |
| 2026-11-14 | Harness 选择 / Host 契约摘要 | [Runtime](../../packages/core/runtime/src/harness/agent-runtime-plugin.ts)按本次安装准备共享模块和服务版本。[Harness 启动](../../packages/harness-evolution/harness-control/src/service.ts)重新绑定当前契约并校验候选。服务版本仍统一写 1，事件与编解码器产物列表为空，摘要不能证明所有接口变化都可被识别。旧的模块数和遇到摘要差异直接拒绝的描述已不适用。 | 定义共享服务何时提升版本，补接口变化与自定义选择跨版本恢复的验证。启动失败的跳过和回退见[装配规则](../design-docs/agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)。 |
| 2026-11-14 | LLM 兼容传输命名与测试 | [选择规则](../design-docs/agent-plugin-runtime/agent-llm-core-pi.md)第 7、14 节已同步。`LegacyProxyWireEngine` 的名称仍易让人以为配置代理就会进入兼容路径。桌面端 `custom-connection-protocol.test.ts` 和 `runtime-v2-thinking-options.test.ts` 模拟的包入口带有未导出的同名键。 | 核对引擎内部代理分支和单测是否保留，修正模拟导出。如改类名，同步 `scripts/check-transitional-names.mjs` 和代理隔离用例。 |
| 2026-11-21 | 任务队列 / 运行被阻塞时无提示 | Harness `acquire` 抛 `RECOVERY_BLOCKED` / `DURABILITY_BLOCKED` / `STORE_LOCKED` 时，`SessionRunManager` 暂停队列并调 `onFailure`，但 `ManagedRuns`（`packages/core/runtime/src/harness/managed-runs.ts`）没把 `onFailure` 传给 `AgentService`，原因不上界面：用户只看到「已暂停」，点「继续发送」立刻又被暂停，只能重启应用。2026-11-21 的「误触发送后发不出消息」就是这样（根因是选择存储租约被误判丢失，已修）。 | 把这类失败作为会话通知送到 renderer，在队列行上写明原因和「重启应用」的出路；可恢复的阻塞（如 `STORE_LOCKED`）继续自动重试。 |
| 2026-12-23 | 工具终态 / 取消 | [工具终态](../design-docs/agent-plugin-runtime/agent-spec-tool-runtime-abi.md)的安全要求是：只收到取消信号、无法确认外部结果时记 `outcome-unknown`。`packages/core/tool-runtime/src/prepared-execution.ts` 只在调用方显式标记时才记结果未知，其余取消一律归一化为 `aborted`。 | 定下哪些副作用类别的工具在取消时要记结果未知，再改归一化并补用例。 |
| 2026-12-23 | CLI / 强制退出 | 强制退出前应先输出没完成的 flush、lease 和 disposer 的诊断，两条退出路径都没有实现（`apps/cli/src/termination.ts`、`apps/cli/src/runtime-v2/host-command.ts`）。 | 强停超时前把还挂着的项写到 stderr 和诊断日志。 |
| 2026-12-23 | Runtime 投影 / 没接线的代码 | `packages/core/runtime/src/projection/` 的 `LiveProgressHub`（`live-progress.ts`）和 `RuntimeProjectionStream`（`cursor-stream.ts`）没有生产接线，只有测试在用。 | 确认没有计划中的用处后连同测试删掉。 |
| 2026-12-23 | Runtime 投影 / renderer hint | 工具结果里的 renderer hint 不在 allowlist 里或校验不过时被直接丢掉，不记诊断（`packages/core/runtime/src/projection/tool-dto.ts` 的 `projectRendererHint`）。插件作者看不出自己的 hint 为什么没生效。 | 丢弃时记一条诊断，带工具名和 hint id。 |
| 2026-12-23 | 临时会话 | 临时（ephemeral）会话没有在 Session Header 或诊断里留标记，只有 CLI 结果带 `persistent`（`packages/session/session-journal/src/header.ts`、`session-controller.ts` 的 `createEphemeral`）。 | 要不要补由用户定。 |
| 2026-12-23 | 设置 / 语音模型 | 设置服务只校验 `media.speech.model` 是字符串，不按 `SPEECH_MODELS` 白名单校验，任意值会发给 MiniMax（`packages/settings/settings/src/store.ts`）。 | 写入时按白名单校验，旧值不在名单里时回到默认。 |
| 2026-12-23 | 任务队列 / 步数打满 | 一轮步数打满（`step-limit`）后消息队列暂停（`packages/core/agent-service/src/task-projection.ts` 的 finish 分支），文档按这个现状写。 | 产品上该不该暂停由用户定；定成不暂停的话这是代码缺陷。 |
| 2026-12-23 | 文档工具 / 附件引用的写法 | `read_document` 的参数说明（`packages/document/tool-document/src/plugin.ts`）和桌面端重新编辑提问的解析（`apps/desktop/src/renderer/components/conversation/turn-prompt-draft.ts`）按 `Attached file: <名称> (<id>)` 文本行写，实际附件渲染成 artifact 引用行，见[深度搜索与文档解析](../design-docs/tool-system/agent-deep-search-and-document-parsing.md)。 | 参数说明和解析都改成认 artifact 引用行，重新编辑带附件的提问补一条用例。 |
| 2026-12-23 | 图片生成 / 超时可重试 | 生图请求阶段失败（含超时）标成可重试（`packages/image/tool-image-generation/src/node-ports.ts` 的 `imageStageFailure`），而超时时上游可能已经生成并计费。 | 请求阶段的超时不标可重试，或在失败说明里写明可能已经计费。 |
| 2026-12-23 | 搜索 / 大文件 | `packages/fs/tool-fs-search` 的 grep 对工作区内的路径带 `--max-filesize 1M`，跳过大文件时结果里不提示。 | 要不要提示由用户定。 |

## Web / PWA 客户端遗留

`apps/web` 和远程客户端的问题：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | Web 连接提示 | [Web](../design-docs/frontend/front-web-pwa客户端规范.md) 的连接页和设置页即使使用 TLS 仍提示未加密，失败时还可能提示改用 HTTP。 | 按实际目标协议区分提示，覆盖明文、TLS、直连码和来源被拒。 |
| 2026-10-17 | 发布 / Host | web 构建产物没有打进 agent-cli 包，`webRoot` 要手动指向 `apps/web/dist`，服务器部署得先在仓库里构建。 | 发布流程把 `dist` 带进 agent-cli 包，`webRoot` 缺省时默认托管内置页面；配置里显式写 `webRoot` 时仍以配置为准。 |
| 2026-10-17 | 前端 token | `apps/web/src/styles/tokens.css` 是 desktop `tokens.css` 的拷贝，两边靠人工同步。 | 出现第三个消费者（如官网要复用）时，抽成共享包，两端都从包里引入。 |
| 2026-10-17 | web 包体 | 业务代码是一个块（约 233 kB，gzip 73 kB），React / Markdown / 其他依赖已分块；没有按页面懒加载。 | 手机首屏变慢时，再把会话详情（Markdown、diff）按路由懒加载。 |
| 2026-10-17 | web 运行计时 | 状态行「运行中 · Ns」从页面第一次看到这个 Run 开始计时，打开页面时已在跑的 Run 会少算。 | Host 的 tasks 快照带上 Run 开始时间后改用它。 |
| 2026-10-18 | web 时间线规则 | 按轮拆分、Worked for 时长、本轮用量行顺序是桌面端 `turns.ts` / `turnUsageModel` 的重写（`apps/web/src/sessions/turn-model.ts`），两边靠测试和人工对齐。 | 把这几段纯函数抽到 `@actspace/client`，desktop 和 web 共用。 |
| 2026-10-17 | Host 列表通知 | Host 每次 projection 更新都发 `sessions-changed`，流式输出时每个片段一次；web 端已改成 300ms 窗口内只刷新一次，但事件本身仍很密。 | Host 侧合并：只在会话元数据（标题、updatedAt 分钟级、归档等）变化时发。 |
| 2026-11-05 | 远程底稿回放测试 | 桌面远程适配器（`remote-hosts/desktop-adapter.ts`）的底稿回放、web 的 `session-observer.ts` 没有自动化测试。 | 给两处各补一条「运行中切走再切回，未定稿文字补回、不重复」的测试。 |
| 2026-12-12 | Web / PWA 多连接 | `apps/web` 会同时连上保存的每个服务，把各处的审批合在一起。服务边界这一轮保留这个行为。 | 按[服务边界决定 28、46](../design-docs/架构优化/03-服务与客户端边界设计.md)改成只连选中的一个服务。经它看其他服务，核对审批的来源和去重。 |

## 子智能体与后台任务遗留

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
| 2026-12-23 | 子 Agent 列表 / 来信摘要 | 子 Agent 列表的「来信：…」摘要和蓝点只在 mock 里出现：桌面主进程拼列表时不带来信（`apps/desktop/src/main/remote-hosts/panels.ts`），本机和远端的真实会话都没有 `lastMessage`。 | 算不算缺陷由用户定。要补就让主进程从子 Agent 的读模型里带上最后一封来信。 |
| 2026-12-25 | 重命令排队 / 界面 | 在排队的 Bash 命令，界面上和正在跑的一样，只有工具结果里给模型看的一句 `Waited Ns before starting`。渲染端没有读 `tool-progress` 的地方。 | 需要时给运行中的工具行加「排队中」状态。 |
| 2026-12-25 | 重命令排队 / 范围 | 量到的用量只在内存里，本机服务重启后每类命令的第一次不受限。Windows 没有 `ps`，PowerShell 命令不排队。 | Windows 要做的话换一种量进程树的办法，并接进 `tool-pwsh`。 |
| 2026-12-23 | 实机验收 | 真实模型下 fork 的缓存命中、Electron 里的完整流程（含外部子智能体免审批读取、审批卡出现在主会话）没有实机验收。 | 用真实模型各跑一次普通委派、分叉委派和外部子智能体，核对缓存命中和审批卡的位置。 |

## 上下文引擎遗留

生产里建 Loop 时总是带 Context 来源（`packages/core/runtime/src/harness/agent-factory-plugin.ts` 两处 `new AgentLoop` 都传 `contextSources`），下面几样是来源接入之前的做法留下的：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 路径满额文案 | [面板](../design-docs/frontend/front-Context面板规范.md)提示新项会先睡眠，实际按[周期规则](../design-docs/上下文管理引擎设计/agent-progressive-disclosure.md)重新排序，新项可进入活跃。 | 确认满额提示文案，分别验证新项进入或未进入活跃的情况。 |
| 2026-11-14 | `prompt` / 旧请求组装 | 只有测试在用的旧组装件：`packages/context/prompt/src/` 的 `assembler.ts`（`RequestAssembler`）、`registry.ts`（`ContributorRegistry`）、`context-bridge.ts`（`contextFromCandidate`），`agent-factory-plugin.ts` 的 `createModeContributorActivation`，`ContributorKind` 的 `request-fact`；`packages/english-learning/english-learning/src/test/lifecycle.test.ts` 还在用 `RequestAssembler` 和 `contextFromCandidate`。 | `lifecycle.test.ts` 改用来源，然后删上面这几样和对应测试。`request-snapshot.ts` 里的 `LogicalRequestCandidate`、`PreparedRequestMetadata` Loop 还在用，留下。 |
| 2026-11-14 | `context-engine` / 旧组装器 | `packages/context/context-engine/src/assembly.ts` 的 `ContextAssembler`、`ContextAssemblerService` 只有 `src/test/assembly.test.ts` 在用，却从包入口导出，还用着服务名 `context.assembly`（生产里这个服务由 `@actspace/context-assembly` 提供）。 | 删文件、测试和导出。 |
| 2026-11-14 | `context-engine` / reducer | `ContextReducerRegistry`（`packages/context/context-engine/src/reducers.ts`）接在 `context.engine` 上，`reconcile` 对每条新事件都调用它，但没有任何插件注册 reducer，只有测试注册，等于空转。 | 披露和压缩确认不用之后，删注册表和 `reconcile` 里的调用；要用就先写进[上下文引擎规范](../design-docs/上下文管理引擎设计/agent-context-engine.md)。 |
| 2026-11-14 | `context-engine` / 包清单 | `packages/context/context-engine/src/modules.ts` 的 `CONTEXT_PLUGIN_PACKAGES`、`contextPluginPackage` 只有 `src/test/modules.test.ts` 在用；包表已经由 `packages/context/README.md` 和 `pnpm check:docs` 管。 | 删文件和测试。 |
| 2026-11-14 | 插件页说明 | `packages/context/context-disclosure/src/manifest.ts` 的 `display.description` 写「按需把工作区路径和文件摘要告诉 Agent」，显示在 扩展 › 插件 里；披露只列路径和工具给的简短说明，不生成文件摘要。同一句还在 `apps/desktop/src/renderer/mock/plugins-fixture.ts` 和 `docs/design-docs/架构优化/02-插件结构设计.md`。 | 三处一起改成「把读过和产生的文件路径列给 Agent」。 |

## 自写插件底座遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-11-29 | 工具权限 | tool-runtime 的登记表对没写权限的工具默认放行；只有经 `@actspace/plugin-sdk` 登记的工具会补一个每次询问的 `ask`。不经 SDK 直接登记、又没写权限的自写工具仍默认放行。 | 决定登记表对自写插件（`custom.` 前缀）的工具是否改成默认询问。 |
| 2026-11-29 | 插件页 / 回退提示 | 插件页按插件 id 把回退记录对应到失败的修改，因为 `harness_inspect` 的 edits 里没有"这次尝试的提交"。同一个插件有两个失败修改时，可能对应错。 | 在 `InspectEdit` 加 `attemptedCommit`，插件页改成按提交对应。 |
| 2026-11-29 | 命令行 Host | 命令行远程 Host（`apps/cli/src/runtime-v2/host.ts`）的启动回退没有进程级测试，只靠运行时 `launch.test.ts` 和桌面端测试覆盖回退循环。 | 加一条 `host serve` 的回退进程测试。 |
| 2026-12-01 | 插件页 / 状态刷新 | 设置页的插件修改状态只在进入页面和窗口回到前台时重新读；用户一直停在设置页时，「等待空闲」变成「已生效」或失败不会自己刷新。 | 让服务在修改状态、`runtime.pending` 变化时发事件，经主进程转给设置页，设置页订阅后刷新。 |
| 2026-12-20 | 插件制品 / 语法错误不报位置 | 有语法错误的模块发布时报 `Syntax error in <文件>`，没有行号和列号。`.ts` 的语法错误在构建时已经由 TypeScript 报出位置；走到这里的是插件包里手写的 `.js` / `.mjs`，以及 Node 能执行、TypeScript 读不了的那几种写法（列在 `packages/composition/cordis-adapter/README.md`），后一种作者看不出错在哪。 | 导入表记下出错的位置，报错写成 `文件:行:列`。 |
| 2026-12-20 | 插件制品 / 导入核对靠 TypeScript 的读法 | 核对导入的前提是 TypeScript 对合法 JavaScript 的读法和 V8 一致。这一点只做过一次性的对照（history `20261220-2025-import-check-node-reading.md`），脚本没有进仓库，TypeScript 升级之后不会重跑。仓库里的用例只固定了三种绕过的写法和实现依赖的两处 TypeScript 细节（`parseDiagnostics` 字段、函数体里的 `import` / `export` 不报语法错误）。 | 把生成器和「在 V8 里真的执行一遍，看它去加载了什么」的对照收进仓库，升级 TypeScript 的 PR 上跑。不要直接换成 acorn，原因见[性能待办](perf-backlog.md)「启动」S6。 |

## 目录布局遗留

[目录布局设计](../design-docs/core-directory-layout.md)之后没处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-01 | 规则文件 | 规则链超过 64 KB 时，后面的文件被跳过，提示放在 `RuntimePromptSource.notices`，界面没有展示位置，用户看不到。放进 `warnings` 会让整轮失败，所以没放。 | 给 `notices` 找一个展示位置（上下文面板的规则分类或输入框提示），再把设计文档第 5 节「给出一条警告」写成实际行为。 |
| 2026-12-01 | 旧附件路径 | 旧记录可能仍引用原桌面临时目录下的 `tmp/composer-attachments/`。当前粘贴图片在[桌面端目录](../design-docs/core-directory-layout.md)的 `artifacts/composer-attachments/` 中，已发送的会话制品另存。 | 清理旧目录前核对草稿、排队任务和历史引用，分别验证发送、回读和备份，不能假定已有迁移。 |
| 2026-12-23 | 开发版主目录的初始化标记 | `scripts/dev-home.mjs` 用 `<主目录>/settings.json` 当「已初始化」的标记，但服务只写 `service-settings.json`，没有代码写主目录的 `settings.json`（`packages/util/shared/src/home-layout.ts` 里的 `settings: "settings.json"` 也没有写入者）。正式主目录没有这份文件时，标记永远不出现，每次 `pnpm dev` 都可能用正式版的 `workspaces.json` 覆盖开发版的。按代码推断，没有运行验证。 | 改成只在开发版没有 `workspaces.json` 时复制，或换一个真实存在的标记；改完实际启动两次核对。 |

## 种子 Agent 与「手」遗留

种子 Agent 与「手」V1（[设计规范](../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)）验收后没处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-02 | 真实环境 | 没验的是 root 在真实服务器上安装、arm64 真机、npm 真正发布（Docker arm64 容器、一台 x64 云服务器的普通用户安装、公网 IP 直连都验过）。 | 发布时用户给组织名并 `npm login`，步骤见 `docs/todo.md`「种子 Agent 与「手」」。 |
| 2026-12-02 | 桌面端 / 撤销后的表单 | 设备被撤销后，服务器条目显示红点「设备授权已撤销」，但「添加服务器」表单里还留着上一次成功连接的绿色「已连接」横幅。 | 条目状态变化时清掉表单的上次结果。 |
| 2026-12-02 | 桌面端 / 移除服务器 | 设置里「移除」没有确认框，也不会在服务器上撤销这台设备，服务器侧 token 仍有效。 | 移除时先调用撤销本设备（在线时），再删本地记录；加确认框。 |
| 2026-12-02 | 桌面端 / 完全权限文案 | 「完全权限」确认框说 Bash 命令不在沙箱中运行，但远端调用的权限会被压到「默认」，仍进沙箱、仍要审批。 | 有远端服务器连接时，在确认框里补一句远端仍按默认处理。 |
| 2026-12-02 | 配对 / 提示 | 配对码输错 5 次作废后，再输正确码的提示仍是「配对码无效或已过期」。 | 是否单独提示「已作废，请重新生成」需要权衡（区分提示会透露码曾经有效）。 |
| 2026-12-02 | 远端面板 | 远端会话的上下文面板缺少轮次、步数、压缩统计（显示「—」）；停止、后台输出全文、子 Agent 实时动态没有接，按钮已隐藏，因为 Host 没有对应入口。 | Host 补 `sessions.panel` 的统计字段和这几个操作入口后再接。 |
| 2026-12-02 | 安装脚本 | `upgrade` 版本没变也重新下载并校验 Node；`uninstall` 删掉命令链接后，再 `--purge` 只能用完整路径执行。 | Node 版本已是最新 v22 时跳过下载；`uninstall` 输出里提示 `--purge` 的完整命令，或文档写明直接用 `uninstall --purge`。 |
| 2026-12-09 | 桌面端 / 添加服务器 | 添加服务器步骤 ① 现在是开发阶段的本机命令（`pnpm deploy:dev:agent <别名>`）。 | 安装包发布到 npm 后换成在服务器上运行的一行安装命令，标题改成「在服务器上运行」。 |
| 2026-12-09 | 桌面端 / 添加服务器 | `wss://` 域名的服务器没有添加入口（连接码只覆盖直连和走 SSH）。 | 有域名部署需求时，设计连接码里带 `wss://` 地址的路径。 |
| 2026-12-09 | 桌面端 / 文案 | 添加服务器等待超过 8 秒的提示里还写着「通过 SSH 隧道连接时……」，没有统一成「走 SSH」（`apps/desktop/src/renderer/components/settings/hosts/HostPairingProgress.tsx`）。 | 把该提示改成「走 SSH」。 |
| 2026-12-23 | 命令行 / 配对提示 | `actspace-agent pair` 的输出仍提示「也可以手填地址和配对码」，桌面端没有手填表单（`apps/cli/src/runtime-v2/seed-command.ts`）。 | 删掉这一句，只留连接码的用法。 |

## Harness 自进化遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 自进化筛选 | 若名册含 `agt_main`，`EvolutionAgentFilter.tsx` 可按这个 ID 选中默认 Agent，`host-methods.ts` 经 `sessionAgentOwner` 把筛选归一为空。[自进化协议](../design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md)用 `main` 指底座。 | 用底座和两个 Agent 各有修改的名册，核对全部、底座、默认 Agent、普通 Agent 的待审数和历史，确认默认 Agent 的产品口径。 |
| 2026-12-02 | 改进历史 / 来源 | `harness-repo/src/evolution-history.ts` 写来源时只记 `{kind:"user", sessionId}`，没有会话标题。页面用会话列表反查标题，会话被删后只能显示编号。 | 写历史时一并记下会话标题，页面优先用记下的标题。 |
| 2026-12-02 | Harness 仓库 / AGENTS.md | 已有的 Harness 仓库里的 AGENTS.md 不会更新到新的写法（`reason`/`evidence` 必填、被动修改状态），模板只在新建仓库时写入。 | 由用户决定要不要在启动时给老仓库补写，或在 `harness_inspect` 里提示。 |
| 2026-12-02 | 评估 / 旧结果 | 修复 HV2-03 之前产生的「未评估」记录，`report.json` 里的原因仍是原始 JSON。 | 在页面上重新评估即可；不做迁移。 |
| 2026-12-02 | Harness 工程师 / 提示词 | 第一条任务文案、会话标题格式，以及「连续两次安静才算结束」的判断是实现时自己定的。 | 真实用几轮后按工程师会话的轨迹再调。 |
| 2026-12-16 | 评估 / 页面 | 评估运行中，自进化页的「处理中」和后台任务里都没有取消入口（`EvolutionProcessing.tsx` 评估中没有按钮）。验收时只能中断对应的 Harbor 进程来停。 | 给评估中的修改加取消入口，取消时停掉对应的 Harbor 进程和容器。 |
| 2026-12-20 | 评估 / 复制出来的评估插件 | 评估插件从自己的文件位置一层层往上找应用里放 Linux 命令行包的目录（`harness-evaluation/src/resources.ts` 的 `evaluationResources`）。把评估插件复制出来改（[V1-02](../design-docs/自进化的方案设计/V1-02-自写插件底座-仓库与插件包.md) 6.3）之后，产物放在主目录的 `harness/artifacts/` 下，往上找不到应用目录，调用 `evaluationResources()` 报「找不到 Linux 命令行包」。Host 的往返测试只验证复制之后能挂载、能跑一轮对话，不跑评估，所以没有拦住。V1-02 6.4 的规则是不用 `import.meta.url` 找应用的安装位置。 | 放命令行包的目录改由 Host 交给插件（和内置 Harness、插件源码的位置一样放在 `RuntimeInstallation` 里）；适配器仍用插件自己文件夹里的那一份。 |

## 手机端 V2 遗留

手机端 V2（[设计规范](../design-docs/frontend/front-web-pwa客户端规范.md)）没处理的项：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-03 | 新建会话 | 列表底部新建是「先建会话再发消息」两步，第二步失败时空会话留在列表里；Host 协议没有删除会话的方法。 | Host 加 `sessions.delete`（或建会话时带首条消息的原子入口）后，发送失败时删掉空会话。 |
| 2026-12-03 | 点击区 | 时间线工具行没有补到 44×44（行密集、整行可点，故意不加）。 | iPhone 上真用觉得难点再看。 |
| 2026-12-03 | Deep Search | 手机上只显示一行「深度搜索 <问题>」，没有专门的展开视图。 | 有需要时按桌面端的 Deep Search 视图做精简版。 |

## Space V1 遗留

[Space 第一版](../design-docs/多智能体协作/agent-space-V1-01-总览.md)的未决事项。实机验收的缺口见「没有实机验证记录的功能」。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2027-01-02 | 服务器成员的输入可用性 | `SpaceDock` 对服务器成员沿用主栏运行目标的就绪状态。主栏目标不接收任务时，另一个已在线成员的发送和选区引用也会受限。 | 以成员实际绑定和投递能力判断。用两台不同服务器验证主栏不可用、成员在线及反向场景。 |
| 2026-12-05 | Host 一侧条目的自进化 | Agent 的修改碰到 Host 一侧条目时一律 `check-failed`，写明「整个应用只有一份」。和「所有插件都能改」冲突。 | 等用户定：引擎类和外壳是否永远不让 Agent 改；资源类哪些先搬进 harness；定了再改 `plugin-manager/src/edits.ts` 和进程级用例。 |
| 2026-12-05 | 两边都装的插件 | `llm-service`、`context-texts` 的 bundle 补丁只改 harness 那份，Host 自己那份没有替换路径。 | 加「显式指定 Host 一侧、重启生效」的补丁。 |
| 2026-12-05 | 会话投影 | 投影封存后能追加新 id；但一个 Agent 改已有投影的逻辑（形状不变）时沿用先装上的实现，修改不生效。 | 投影注册表按 harness 分，读模型按会话归属取。 |
| 2026-12-22 | 会话归属 / 子会话的子会话 | 挂在别的会话下面的会话（侧聊、子 Agent）归属跟父会话走，两处往上看的层数不一样。会话列表（`globalSessionSummaries`）用的是父会话解析之后的归属；按单个会话查（`inspect`、`summaryOf`，`acquireSession` 用它选 Harness）只看直接父会话自己记的归属，父会话自己没记就算底座 Agent。所以归某个 Agent 的会话，它的侧聊里派出去的子 Agent 在列表里归这个 Agent，单查时归底座 Agent。`packages/core/runtime/src/session/session-summaries.test.ts` 里 `nested` 那一项钉的是单查的现状。 | 先确认这种会话有没有因此用错 Harness；再定一条规则（一直往上找到记了归属的那一级，还是只看一级），两处用同一个实现。 |
| 2026-12-05 | 订阅 | 一次性 CLI、无头运行下的订阅能力没有核对（独立 Host 已接设置插件的订阅密钥端口和订阅方法）。 | 核对这两种运行方式下订阅能不能用，不能用时给出提示。 |
| 2026-12-05 | 删除 Space | [删除操作](../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md)会归档而非抹掉本机相关会话。Space 目录内的收件副本随目录删除，[确认框](../design-docs/多智能体协作/front-space-库.md)尚未提醒用户另存。 | 先补收件副本提示与验证，再随通用会话删除能力明确会话文件的处理方式。 |
| 2026-12-23 | Space 工作树 | [本地 Worker](../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md) 创建工作树依赖 `WORKTREE_HOST_PORT_ID`。已有工厂和测试注入，未查到生产注册，后续成员可能共用原目录。 | 核实各 Host 的端口接入和目录提示，覆盖非 Git、创建失败与多个本地成员。 |
| 2026-12-23 | [外部回复重试](../design-docs/多智能体协作/front-space-消息流收敛.md) | `reply-failed` 可能没有含正文的 `reply` 记录，`ReplyRow` 先显示「还没回复」，失败和重试入口可能不可见。 | 从首次发送失败复现，验证回复文本、错误和重试，核对重复发送。 |
| 2026-12-23 | [审批托盘](../design-docs/多智能体协作/front-space-成员权限与审批托盘.md) | 「以后不再问」忽略敏感操作的例外。最后一条本机审批已移出、切权失败时托盘可能已卸载。 | 核对文案、失败后实际权限和用户可见反馈，分别覆盖空队列和仍有审批两种情况。 |
| 2026-12-23 | [名册详情](../design-docs/多智能体协作/front-space-V1-界面规范.md) | `AgentDetailView` 打开 Space 记录按当前成员定位，`SpaceWorkbench` 会关闭已移出的标签。详情还可能给内置 `agt_main` 显示删除入口，名册服务拒绝删除内置记录。 | 核对移出后和再加入时进入的会话，验证只读记录入口及默认身份可用操作。 |
| 2026-12-23 | [成员模型](../design-docs/多智能体协作/front-space-V1-界面规范.md) | 修改名册成功提示覆盖所有地方，`managed-runs.ts` 中已保存的会话模型优先于 Agent 默认值。 | 用已有会话、新会话和当前正在运行的成员分别核对提示和实际请求模型。 |
| 2026-12-04 | 审批数量 | 审批数量变化没有专门事件，托盘在状态变化时重读。 | 后端补事件后托盘改成订阅。 |
| 2026-12-04 | 「你停下了这一轮」 | 没有数据来源，界面没做。 | 后端给出「用户停止」的记录后补。 |
| 2026-12-04 | 信的正文 | Agent 之间消息正文在界面只有 80 字预览。 | 需要看全文时加按需读取正文的接口。 |
| 2026-12-04 | 跨包集成测试 | 订阅服务和 im-webhook 之间没有跨包集成测试。 | 补一条从 webhook 请求到订阅投递的测试。 |

## 没有实机验证记录的功能

这些功能只有自动化测试和浏览器 mock，没有在真实环境里验过的记录（日常使用可能已经覆盖了一部分）。验过一项就删掉一行，发现问题另行登记。

| 功能 | 没验的内容 |
|---|---|
| 后台命令很重时界面保持流畅（2026-12-25） | Linux 4 核和 Mac（M5，macOS 26.3）上都在真实的 Electron 窗口里验过，Mac 的记录见 `docs/histories/2026-12/20261226-0255-space-perf-mac-verification.md`。还没验的：一、Space 标签里用**物理触控板**往上滚时，惯性滚动会不会被打断、顶部回弹时接上的内容位置对不对（两边都只发过滚轮事件）。二、`bd86b4c4f` 之后的三处改动没在 Mac 上看过：回复很长时打开标签少挂几轮、往前补一页不重建已经挂着的回复、不满一屏的标签打开时自己往前补（`20261226-0245-space-earlier-no-jank.md`）。三、从看板定位到一块没挂载的内容，在真实窗口里没点过（从动态定位验过）。四、生产构建下的耗时没量。 |
| 统一验收没覆盖的边界 | 真实触发步数上限和三小时审批超时；外部改文档后靠窗口聚焦触发「重新加载」；运行中、带用量的失败请求的未知费用口径；统计图表的悬停；英语学习的朗读（没有语音凭据）；从读文件工具行打开 HTML / TS。 |
| 上下文面板「Bash 命令」卡片 | 老会话第一次打开时补齐、调用次数和轨迹一致；新调用几秒内计入（含失败数、子命令展开）。 |
| 编辑重发与回退 | 编辑态外观、变淡淡出、提问条点击、空闲发送不闪托盘、回退后重载、`recovery/` 里的归档。 |
| 回复批注 | 中文候选态 Enter 只确认候选、鼠标按住时隐藏、视口底部翻转；定位失败的几种降级（未加载、不匹配、唯一回退、歧义）；提交前失败时正文、评论、引用原样恢复且不串会话；评论框滚出再回屏、跟随系统主题翻转。逐项记录：`git show d7be2aaf:docs/exec-runs/20260928-composer-mentions-annotations/pa2-computer-use/acceptance.md`。 |
| 统计页 | 使用统计、Harness 统计两页在真实数据下的走查。 |
| 内置服务商（pi-ai） | DeepSeek、Kimi、Anthropic、OpenAI、OpenRouter、自定义中转各发一条带工具调用的消息（开、关思考各一次）；代理可用和代理地址写错两种情况。 |
| 模型目录价格锁定 | 启动后设置页的价格、回复尾部的花费显示正常。 |
| 内置工具插件拆分 | Chat / Plan / Agent 三种模式各自的工具集合；自进化工具只在 Agent 模式可见；旧数据目录升级后自动换到新内置产物；子智能体的上下文里没有后台任务清单；压缩后披露状态恢复；`--mock` 下文件与 Bash 工具报不可用。 |
| 脚本执行 | default 模式下内联 `python3 -c` 出单次审批卡、`echo $(id)` 被拒绝且文案给出改法；批准 `python3 scripts/a.py` 并勾选会话复用后 `scripts/b.py` 不再问、`python3 ../outside.py` 仍然问；打包版里对一份 PDF 说「把第 3 页的表格导出成 xlsx」：用 `actspace-python` 完成、不弹 `pip install`，临时脚本在会话临时目录、关闭应用后消失，设置 › 扩展 › 插件 › 命令行 里有「脚本运行时」面板；「下载数据扩展」前后的 `import pandas`；Bash 卡片的脚本形态（超过 12 行折叠、`# script:` 后的文件名打开右侧面板、审批卡标题），浅色深色各一遍。 |
| 简化思考过程 | 真实模型下思考行保持一行、点标题看全文、多段思考、回复完成后收进 Worked、关闭开关后回到原样。 |
| 三层字号 | 浅色、深色下的历史会话；用户消息、正文、输入框字号一致；展开 `Worked for`；界面字号调到 12 和 18。 |
| 子智能体 | 同步子智能体、后台子智能体与通知、面板停止与 `task_stop`、结束后 `send_message`、改动前的老会话；Codex 子智能体的成功链路。 |
| 自写插件底座 | 原生窗口和菜单层面；真实模型下 Agent 照 `actspace-docs` 写插件的成功率；`构建并更新` 后打包版的启动器、重建、回退，以及「立即重启」能不能自己重开窗口（开发模式下不会）。 |
| Harness 自进化 | 失败原因显示、候选评估启动和页面细节的修复（HV2-01、HV2-02、HV2-04/05/06）只过了单测和浏览器截图，没有在 Electron 里复验。Daytona 云端评估、带 Linux 命令行包的正式安装包、真实 Bearer 服务凭据都没有实跑。 |
| 手机端 V2 | iPhone Safari 真机的配对、流式回复、两种审批、添加到主屏幕后重开、横竖屏和软键盘，步骤见 `docs/todo.md`「手机端 V2 的真机验收」。 |
| Space | 真实飞书、邮件（具体邮箱的登录和真实投递）、GitHub 来源各用测试账号实跑一次；自进化非空数据；Webhook 实际投递；Space 标签下右栏的 Review、子 Agent、文件等面板（只验了「上下文」）；多套 Harness 同时加载的启动耗时和内存占用、各运行环境的空闲卸载时序。 |
| 服务边界 V1–V3 | 真实验收只用了 DeepSeek 和 ad-hoc 签名的包。没验：`actspace space present`（只有外部引擎成员有命令交付入口）；Developer ID 加固包的签名、公证和恢复；完整应用的服务启动耗时；本机回环 WebSocket 的耗时；Linux、Windows 上取进程启动时间；审批预览的截断（真实运行没触发）；加密直连（公网直连用的是明文 `ws`）；网页端「结果未知」的真实样本；出借端独立策略直接拒绝；多设备同时答复；真实断电；跨机时钟偏差和 6 小时保留期。 |
| Desktop 安全收口 | 打包版与 dev 下打开 DevTools 看 CSP 有没有违规（mermaid、代码高亮、KaTeX、图片附件预览、文档面板编辑、统计页、mermaid 下载 PNG）；Agent bash 里 `env` 看不到搜索 Key；远程主机凭据重启后还在。升级 Electron 时把 CSP 走查并进去一起做。 |
| Electron 45 | 只在 Linux 的 `xvfb` 下用 CDP 验过启动和 preload 桥。没验：macOS 真实桌面上的窗口、审批弹层、保存再读回 API key、图片和文件的三种复制粘贴。 |
| 深色主题启动不闪、原生控件跟随深色、渲染出错的兜底 | 只在 Linux 的 Xvfb 下用 Electron 验过，系统深色是用 `--force-dark-mode` 模拟的。没验：macOS、Windows 上深色主题的启动；系统真的切成深色、应用选「跟随系统」时的启动；macOS 上「界面出错了」那一页顶部能不能拖动窗口。已知：Linux 下窗口刚出现时还有 2–4 帧纯色浅灰，不是页面画的；等页面画好再显示窗口（`show: false` 加 `ready-to-show`）试过，没有采用。 |
| 会话每一轮、主栏、侧栏、Web 端的渲染出错兜底 | 每一轮的提问和回复那两层只在 Chrome 加 mock 数据下验过。Web 端的整页兜底没在手机浏览器和装成 PWA 之后验。macOS、Windows 都没验。 |

## 外部引擎 Agent 遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-07 | engine-runner / 免审批读 | 允许读引擎记录文件的精确路径登记在内存里，应用重启后清空；旧会话要再跑一轮才重新登记，在那之前读这些路径会弹审批。 | 有用户反馈再改成从会话日志 `request/header` 的 `engine.recordPath` 启动时重建。 |
| 2026-12-12 | 服务 / 对外连接 | 服务器上的服务默认监听所有网卡，不加密也能连，配对令牌明文传输。服务与客户端边界设计的决定 22 定了这一轮不改。 | 做对外加密时一起改：默认只听本机，对外要 `wss://` 或走 SSH。 |

## 服务边界 V1–V3 遗留

服务边界（#153）真实验收时记下的非必改问题。改到对应区域时先确认还在不在。各包复验时的未验范围在 `docs/histories/2026-12/` 的 `20261212-1750-service-boundary-v1.md`、`20261212-2333-service-boundary-v2.md`、`20261213-0026-service-boundary-v3.md`。

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-13 | 服务器 / 入口 | 远程服务器没有新建实例的界面或命令行入口；服务器 CLI 不能列出实例和会话，也没有删除模型连接的命令；本机 `apps/cli` 不能连接远程服务；手机网页端没有实例名册。 | 按使用反馈排。 |
| 2026-12-13 | 模型连接 | 「更换模型」或移除后再添加会留下重复连接；桌面下发的连接把 `providerId` 写成 `openrouter`，实际地址是 DeepSeek；没有模型的实例只显示「默认模型」。 | 改服务器模型配置时一起修。 |
| 2026-12-13 | 审批与权限的文案 | 离线改权限时报英文 `Peer disconnected`；展开拒绝结果后仍显示 `Denied`；「替我审批」受权限上限约束变成「自动」时没有提示；两台设备给出相反答复时，没生效的一方没有提示；托盘不显示请求在沙箱外执行的理由；借手 `glob`、`grep` 的审批卡不显示匹配模式。 | 改审批卡或托盘时一起修。 |
| 2026-12-13 | 会话显示 | 中断后续跑达到上限时只显示 `Worked for 34s`；设备被撤销后会话页停在「已断开 / 加载中」；命令运行中切走再回来，工具行丢失命令预览；同名默认成员在托盘和库里难以区分；成员改名或移出后，库里的来源名称不自动刷新。 | 有用户反馈再排。 |
| 2026-12-13 | 手机网页端显示 | 第一条命令待批时，把排队的第二条标成「执行了 1 个命令」；约 25 秒的一轮显示成「工作了 1 秒」；已中止的读取、搜索块仍写「读取了 / 搜索了」。 | 改 `apps/web` 时间线时一起修。 |
| 2026-12-13 | 状态和记录 | 刷新后有时打开另一条普通会话；快照到达前快速发送，可能把默认值写进会话；Agent 查询失败的结果会被缓存，窗口内不重试；旧审批清理可能中止完全同号的新执行；断线时没送达的取消会占用待提交判断的名额。 | 有复现再修。 |
| 2026-12-13 | 交付文件 | 最终文件落地和交付收据之间没有跨文件的原子事务：整份意图或收据被手工删掉可能重复放置，中止可能留下空暂存文件或临时记录。只在本机 APFS 上用 SIGKILL 验过，没验跨文件系统和断电。 | 有重复交付的反馈再做。 |
| 2026-12-13 | 测试 | 全量测试在负载下偶发超时，涉及 `packages/external-engine/engine-driver/src/test/driver.test.ts`、`packages/harness-evolution/harness-repo/src/test/evolution-history.test.ts`、`packages/harness-evolution/plugin-manager/src/test/refresh.test.ts`，单个 worker 复跑都通过，没查到具体原因。Windows CI 上 `packages/space/space/src/test/member-calls.test.ts` 的「rejects old presets and tightens every unsent letter…」超过 25 秒时限一次，同一文件里其他用例也普遍要好几秒。 | 再次偶发时查原因。 |
| 2026-12-19 | 服务器设置 / 界面残留 | 配对凭据写在本机服务的 `secrets.json` 里，不用系统钥匙串，但配对进度的第三步还叫「保存到本机钥匙串」，等待和超时提示还在说钥匙串和密钥环（`apps/desktop/src/renderer/components/settings/hosts/HostPairingProgress.tsx`、同目录 `host-copy.ts`、`packages/connections/connections/src/pairing.ts`）。服务器换模型不重启，`modelConnections.applyRemote` 只有 `write` 一步、只会报 `rejected` 和 `error`，但界面还留着「重启服务」「重新连接」两步和「重启中」状态（同目录 `HostModelSteps.tsx`、`use-host-model-change.ts`，类型 `HostModelStage`）。 | 文案改成「保存本机凭据」一类的说法；换模型的进度收成一步，删掉用不到的阶段和失败码；[设置页规范](../design-docs/frontend/front-设置页规范.md) §9 和[部署后直接可连](../design-docs/agent-plugin-runtime/agent-seed-deploy-and-remote-model.md)第 6 节跟着改。 |
| 2026-12-23 | 远程实例单聊 | 静态核对发现，[名册](../../apps/desktop/src/renderer/components/space/use-space-shell.tsx)只给 [App](../../apps/desktop/src/renderer/App.tsx) 传 `agentId`，缺少匹配的 `hostId` 时[参数校验](../../apps/desktop/src/main/ipc/guards.ts)拒绝。选择器会选 Host，但[首次发送](../../apps/desktop/src/renderer/session/session-gateway.ts)走远端分支时未传 `agentId`，[创建处理器](../../apps/desktop/src/main/remote-hosts/sessions.ts)会回退到默认实例 | 分别从名册详情、选择器选非默认实例，核对首次发送的地址、会话实际归属和历史。实机交互待验 |
| 2026-12-23 | 远程成员加入前提示 | 反向调用可用时，用户仍可能无法查看过程或答复审批。服务内部检查未在加入前向用户解释这一限制，见[成员协议](../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) | 核定加入前的提示要求，并用只允许反向调用的双机环境验证 |
| 2026-12-23 | 桌面端退出 | 服务进程收尾完、已经放掉写锁却不退出时，桌面端不会结束它。`DesktopService.stop()`（`apps/desktop/src/main/service.ts`）等 15 秒后只在它还持有写锁时才 SIGKILL，之后一直等它退出；`quitDesktop` 的 35 秒兜底让主进程以退出码 1 退出，服务进程留在后台。另一个调试器连着服务进程的调试端口不断开时量到过（`host-launcher/.writer-lock` 留下，这期间再启动 app 正常）。服务进程靠事件循环排空退出，收尾后还留着没关的定时器或 socket 时按代码也会这样，没有复现过。 | 要用户定：子进程对象还没报告退出时，它的 pid 不会被别的进程占用，可以不看写锁直接结束它；或者保持现状，只在有反馈时处理。 |

## 文档遗留

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
| 2026-12-23 | 官网 / 交付范围 | [路线图](../roadmap.md)将 Computer Use 列为待办，macOS 15.2 及以上已有单窗口操控。一行安装标为完成，[官网](../../apps/site/src/content/docs/servers-and-hands.md)说明从源码部署，[本地打包](../../scripts/release-agent-cli.mjs)不执行发布。 | 与官网首页和发布渠道一起核对。区分已交付平台、后续目标、安装脚本与公开包可用性。 |
| 2026-12-23 | 官网 / 借用工具 | [服务器说明](../../apps/site/src/content/docs/servers-and-hands.md)仍按带前缀的工具和离线 60 秒移除来写。当前[远端工具](../../packages/hand/tool-remote-hand/src/manifest.ts)入口是 `remote_hand`。 | 按[服务端能力](../design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)联动修订官网示例，核对工具选择、离线反馈和凭据保存位置。 |
| 2026-12-19 | 设计文档 / 进程归属 | 早期复查按进程名称搜索，可能漏掉只列文件名的归属说明。[服务边界文档](../design-docs/架构优化/README.md)已区分历史方案和当前路径。 | 迁移接口时，对照[桌面路由](../../packages/util/shared/src/desktop-bridge/routes.ts)和对应服务的注册点复核调用两端。重启流程见[服务重启](../design-docs/架构优化/服务边界-V1-04-重启.md)。 |
| 2026-12-19 | 官网 / 手机端文档 | 官网没有手机网页端的使用文档。 | 写一篇手机网页端的使用文档（配对、看进展、审批），截图按 `apps/site/SCREENSHOTS.md` 里手机那张的办法拍。 |
| 2026-12-20 | 官网 / 首页的遗留 | ① 首页「要用的都有」里「用量」一张（[用量截图](../../apps/site/src/assets/screenshots/docs/usage.png)）是文档页现成的，不是示例数据拍的，界面比其他截图旧。② 1180px 以下首屏舞台改纵向，插件排在窗口下面，首屏里看不到插件。③ 博客草稿 `why-a-self-improving-harness.md`（`draft: true`）是 Agent 按首页的主张扩写的，封面借用了别的文章的图。④ 首屏舞台右下角的「内置插件还有 60 多个」是按插件目录的条数手写进 `PluginStage.astro` 的（`CATALOG_SIZE`），目录增减不会自动跟着变。⑤ 手机那张截图的拍图脚本（假模型服务、配对和发消息）没有进仓库，只在 `SCREENSHOTS.md` 里写了步骤。⑥ 「Harness 自进化的流程」的夜色变晨色用 `@property` 给颜色做过渡，Safari 16.4、Firefox 128 以前的版本会直接换色；没有脚本时它停在早上等批准的画面，前面五个阶段看不到。⑦ 首屏舞台里的窗口照桌面端界面的颜色画，最浅的一档灰字（`plugin-stage.css` 的 `--app-faint`，`#a3a19b`）对比度只有 2.6:1，和真实产品一致。⑧ 结尾那条「最新更新」的标题每次发版都变，长短不定；各节文字没有逐句润色过。 | ① 用桌面端浏览器演示模式重拍，参数记进 `apps/site/SCREENSHOTS.md`。② 看要不要把插件挪到窗口上面或收成一行。③ 作者读过、改成自己的话、配好封面后去掉 `draft`。④ 目录条数变化超过十个时改一下，或改成构建时读 `plugin-catalog.ts`。⑤ 下次要重拍时把脚本收进 `apps/site/scripts/`。⑥ 要处理就在 `noscript` 里把六张画面按时间顺序摊开。⑦ 跟桌面端的 `text-faint` 一起调，见「文字对比度：检查脚本看不到的三类」。⑧ 上线前各过一遍。 |
| 2026-12-21 | 官网 / 没在真实浏览器上看过的 | 首页、文档搜索、博客目录、更新日志折叠、长代码块折叠只在 Linux 的无头 Chrome 上验过，没在 Safari、Firefox、真实手机和读屏软件上试过；长代码块「页内查找时自动展开」没有按 Ctrl/⌘F 试过。首页的动效（「Harness 自进化的流程」自己循环播、页签切换、区块进场）没在慢机器上看过会不会掉帧；那一夜靠「鼠标在面板上动过才暂停」区分有意停留，触控板、触控笔和手指上的手感只能在真机上看；一圈约 24 秒、早上停 6 秒是估的。 | 上线前各过一遍，重点看那一夜的暂停和继续（iOS Safari、安卓 Chrome 各一台）和手机上的页签栏；节奏不对就改 `home-overnight.ts` 开头的几个常量。 |
| 2026-12-21 | 官网 / 内页的遗留 | 首页更新条的最新标题常有几个字不在标题字体子集里（走分片，显示正常，多几个请求）。 | 发布记录更新后跑 `pnpm --filter @actspace/site build && pnpm --filter @actspace/site fonts`。 |
| 2026-12-23 | 源码注释 / 规范章节号 | 渲染端源码注释里引用两份 Markdown 规范的章节号多数对不上：`markdown-editor/core/` 下的 `mermaid.ts`、`inline*.ts`、`keymap.ts`、`outline.ts`，`messages/markdown/` 下的 `smooth-text.ts`、`sanitize-schema`、`lazy-plugins`，`mock/docs-fixture.ts`。 | 改到这些文件时把注释改成按节名引用。 |
| 2026-12-23 | 设计文档 / 数据格式兼容口径 | [边界决策](../design-docs/架构优化/03-服务与客户端边界设计.md)第 2.3 节只写了事实：服务独立时没有迁移桌面端保存过的配对凭证和第 1 版密钥。「今后改数据格式要不要做兼容」没有成文的规则。 | 由用户定。定了以后写进边界决策和[存储设计](../design-docs/core-data-storage-design.md)。 |
| 2026-12-23 | 文档清理 / 没有逐行核对的范围 | 2026-12-23 的文档清理里，这张表各行「是否已解决」只抽查了约 40 处源码符号，没有逐行核对；`scripts/acceptance/desktop-layout.mjs` 的说明改成用 desktop 自带的 `playwright-core`（`NODE_PATH=apps/desktop/node_modules`），只验证了模块解析，脚本没有在带 Chrome 的机器上跑过。 | 处理到某一行时先对源码确认它还成立；布局脚本下次手动验收时跑一遍。 |

## 产品宣传片遗留

产品宣传片（`apps/promo-video`）的遗留：

| 日期 | 区域 | 债务描述 | 后续动作 |
|---|---|---|---|
|---|---|---|---|
| 2026-12-19 | 宣传片 / 常驻服务器 | `src/scenes/server.js` 演的部署命令是开发阶段的 `pnpm deploy:dev:agent <别名>`；正片和 32 秒短版（横屏、竖屏两个画幅）都用这一镜。 | 安装包发布到 npm 后换成一行安装命令，正片和短版的两个画幅都重新渲染，和「桌面端 / 添加服务器」步骤 ① 那一条一起改。 |
| 2026-12-19 | 宣传片 / 怎么用 | `src/scenes/howto.js` 写的是预发布版本「0.2.0 RC」。 | 正式版发布后改掉版本标注并重新渲染。 |
| 2026-12-19 | 宣传片 / 渲染 | 短版的竖屏画幅渲染两遍，视频流不一定逐字节相同（音轨相同）：Space 那一镜里成员「工作中」的呼吸圆点，边缘的几个像素偶尔在个别帧里差几个灰度级，画面上看不出来。横屏短版没有见到。按代码，两遍里动画停在同一个时刻，原因没有查清。给 Chrome 加 `--run-all-compositor-stages-before-draw` 试过，不同的帧更多，没有采用。 | 拿静帧或成片逐字节比对来确认「画面没变」时，竖屏的 Space 那一镜（10.7–18.7 秒）对不上先重抓一遍再下结论。要解决，从呼吸圆点的 `pulse` 动画（`apps/promo-video/src/styles/cards.css`）和 `apps/promo-video/scripts/lib/chrome.mjs` 的启动参数查起。 |
