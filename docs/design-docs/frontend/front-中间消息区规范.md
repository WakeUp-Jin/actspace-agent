# 中间消息区规范

只管消息流与工具流：消息语法、排版与间距、各类消息块、运行中态、工具审批和插件修改审批卡、读屏结构。轮尾（操作、用量、改动卡、交付卡）、轮次导航、压缩分隔线、步数上限见 [front-轮尾与导航规范.md](front-轮尾与导航规范.md)；输入区与消息队列见 [front-聊天输入框规范.md](front-聊天输入框规范.md)；Space 里每个 Agent 的对话也用这里的消息组件（`TurnView`），Space 自己的块（信、结果通知、外部事件、留下卡等）和成员头部见[多智能体协作界面规范第 7、8 节](../多智能体协作/front-space-V1-界面规范.md#7-协调-agent-的对话)；Markdown 正文见 [front-聊天区Markdown渲染规范.md](front-聊天区Markdown渲染规范.md)；子 Agent 卡与右侧面板见 [front-子Agent与后台任务规范.md](front-子Agent与后台任务规范.md)。

工具流的数据契约遵循 [工具预览设计规范](../tool-system/agent-tool-preview-design-guidelines.md)：组件消费 `ToolUiPreview` 派生出的 `MessageBlock` 字段，不直接展示工具原始参数。颜色、字号阶梯等全局规则见 [front-视觉token规范.md](front-视觉token规范.md)，文案与状态表达见 [front-文案与状态表达规范.md](front-文案与状态表达规范.md)。

## 消息语法

- 严格按模型执行顺序展示；一条消息可含多轮思考、工具调用、编辑和最终回复，不得打乱顺序。
- Thinking、工具行、编辑记录和普通回复共用同一左边缘（`--conversation-text-inset`），没有头像占位缩进；助手回复前不重复展示头像、产品名或模型名。
- 运行时平铺全部过程；最终回复完全输出后，整个过程统一收进一个 `Worked for Xs`（`ToolActivityGroup`），最终回复留在组外。没有 `Explored` 之类的子分组。
- 重新展开 Worked 后，Thinking 和每个工具详情都从收起开始（包括失败的 Bash），用户可逐项展开，普通重渲染不覆盖手动选择。
- 工具行和 Thinking 保持文本流感：纯文本行、不用图标（Web Search 也没有）、不用边框卡片，靠排版和留白分层，像执行日志而不是功能卡片。

## 排版与间距

默认字体大小下的基线（用户字号设置仍有效）：

| 对象 | 字号 / 行高 | 字重与颜色 |
| --- | --- | --- |
| 工具行、Thinking 标题、`Worked for` | 13px / 20px | 400；动作 muted，目标与元数据 faint；Thinking 标题 faint |
| 助手回复正文 | 15px / 1.7（`--text-act-base`） | 主文字色，语义强调保留 |
| 用户消息 | 15px / 1.625 | 400，主文字色；与助手正文同字号 |
| 展开的思考内容 | 13px / 1.625 | UI 字体，muted，保留原始换行与空行 |
| Bash 输出、工具结果详情 | mono 字号设置，默认 13px / 1.6 | muted；保留语法与 diff 的专用样式 |

- 同一种工具不得因「有无 resultPreview」「是否可点击文件」而改变字号、字重或行高。
- 外部间距只由消息流（`.message-flow` 的相邻关系，`styles/tool-result.css` 里的 `--flow-*` 变量）决定，单个组件不决定自己与上一条的距离，外部 margin 归零，不用负 margin 抵消父级 gap；组件只拥有标题与展开详情之间的内部间距。

| 相邻内容 | 距离 |
| --- | --- |
| 两条折叠过程行（含 Thinking ↔ Bash / Read / Edit / Write） | 5px（`--flow-process-gap`） |
| 过程行 ↔ 正文段 | 14px（`--flow-prose-gap`） |
| 两个独立正文块 | 23px（`--flow-paragraph-gap`），同块内部段落按 Markdown 规则 |
| 过程结束 → 最终回复 | 18px（`--flow-final-gap`），位于 Worked 之外时只应用一次 |
| 标题 → 展开详情 | 7px；Thinking 内容不包边框卡片 |
| 展开的 Thinking → 下一过程行 | 5px |
| 其他展开详情 → 下一过程行 | 13px（详情尾部 8px + 5px，统一由布局表达） |

- 空白 assistant 文本不生成正文容器，避免只含思考与工具调用的消息额外叠加正文间距（原始消息与 usage 仍保留）。
- 审批卡、媒体、Todo、系统通知、压缩分隔线不套过程行规则，由关系计算（`messageFlowKind`）显式回退为 `other`。
- 消息区滚动条常驻但很淡（`--act-scrollbar-thumb-quiet`），鼠标在消息区里时加深到 `--act-scrollbar-thumb-near`；只用 `scrollbar-color` 调色（Chromium 设了它就忽略 `::-webkit-scrollbar-*`），样式在 `base.css`。

## 用户消息

- 用户消息用卡片显示；超长内容两态折叠：默认只露约 88px（`overflow-hidden`、无滚动条，底部随主题翻转的渐隐遮罩暗示还有内容）；点击展开到 `min(240px, 32vh)` 并内部滚动；**收起只通过点击卡片以外的任意位置**，再点卡片不收起；存在文本选区（拖选复制）时不触发展开。未超过折叠高度的短消息无手型光标、无遮罩、无点击交互。
- 是否超过折叠高度，由所有用户消息共用的一个 `ResizeObserver` 在浏览器排完版之后量（`UserMessage.tsx` 的 `observeContentOverflow`），挂载时不读布局，原因见 [性能约定](../../coding-standards/perf-memory-conventions.md) 第 7 条。量到之前按折叠高度排版、无遮罩、不可点，所以遮罩和手型光标比首帧晚一帧出现；视口外的轮等滚到附近才量；内容或卡片宽度变化后重新量。
- 提问卡片不吸顶，跟着内容滚走；滚出视野后的一行提问条见轮次导航规范。

## 编辑提问重发

只读会话中的提问不可编辑重发，回复不可添加批注。切换到只读状态时关闭已有的提问编辑器。工程师轨迹里的回复保留复制和用量入口，不能从该轮分叉。

点提问卡片原地编辑后重新发送：从这一轮重来，这一轮和之后的内容消失，上下文只留之前的轮次；工作区文件不回滚。后端语义见 [编辑提问重发](../agent-runtime/agent-edit-resend-rewind.md)。实现：`conversation/TurnPromptEditor.tsx`、`use-turn-editing.ts`、`turn-prompt-draft.ts`、`turn-edit-context.ts`。

- 可编辑：会话空闲（没有运行中的回合、队列为空且没暂停）、提问已落盘（有 `runId` 和 `sourceSeq`，乐观显示的不行）、不是从父会话继承的轮次、由 `ConversationView` 提供了 `TurnEditContext`（侧边对话不提供）。可编辑卡片 `cursor-text`，hover 边框变 `line-strong`，`title` 为「点击编辑并重新发送」。拖选文字、点卡片里的按钮或链接不进入编辑。
- 编辑器取代卡片，外观同 Composer 聚焦态（`rounded-act-xl border-composer-focus shadow-act-composer-focus`）：正文自动长高到 240px 后内部滚动；文件引用和回复批注可移除；附件可删可加（`+`），原有图片按 artifactId 读预览，不依赖原来的本机路径；模型选择与下方 Composer 共用；底栏右侧 `取消` 和圆形发送（`发送修改后的提问`）。不加任何说明文字。
- 编辑时这一轮的回复和之后所有轮次变淡（`opacity-30` + 降饱和，不可点击）；更早的轮次不变。
- Enter 发送（输入法组合中不算）；Esc、`取消`、点编辑器外面（编辑器自己打开的菜单、Tooltip 除外）取消。会话变忙、换会话、这一轮不见了时自动取消。
- 开始编辑时记录消息快照的历史代次和日志位置。发送时先淡出 240ms，期间重复按 Enter 只发送一次。App 用原位置提交 `rewind`，原轮及后续内容暂时隐藏。失败后恢复对话，若原轮仍可编辑，保留输入及打开时的位置。看到冲突提示后先保留修改，退出编辑并查看最新对话。
- 编辑器初始内容优先取任务快照里这一轮的任务（原始输入、文件引用、批注、附件），找不到时退回 durable 用户块。
- 用户消息里的图片缩略图是可点击、可键盘聚焦的入口，激活后在右侧打开 Image Tab，与 Composer 发送前预览一致；没有预览数据时按钮禁用，renderer 不直接读本地路径。
- 图片预览恢复只对缺少预览的图片调用会话产物 IPC；无待加载图片时不更新预览状态，相同结果保持原状态引用，避免纯文本消息触发 effect 反馈循环。上下文压缩不撤销历史消息的图片访问：main 在投影缺少引用时查该 Session 已验证 Journal 的 append surface，仍校验会话所有权、媒体类型和字节完整性，不接受文本中的 ID、其他 Session 或 renderer 本地路径；回滚暂存附件须保护已持久化的历史引用。

## 助手回复与 Markdown

- 助手回复用正常文本块；Markdown 排版、行内代码、代码块、路径、提示框、公式、图片、Mermaid 与流式效果以 Markdown 渲染规范为准。
- 链接按目的地处理：HTTPS 等外链系统外开；工作区文件走既有文件入口（可带行号，只对 Markdown 生效）；远程图片不加载；`#fragment` 只在当前回复内查找目标、滚动并转移焦点，不改 Electron 顶层 URL、不建窗口。脚注引用、定义、回链及其无障碍描述用每条回复稳定的命名空间，避免多回复同名脚注串跳，流式追加不改变已有目标身份。不得放宽导航安全策略来补偿链接分类错误。

## Thinking

- 一行标题（思考时长或状态）+ 展开后的完整内容；不用左侧竖线或卡片边框。
- 只在思考正文含非空白文字时展示：空 delta、纯空白、只有签名 / 用量的响应不生成可见行；未收到有效正文时保留等待模型提示。签名与 reasoning tokens 是后台记录，隐藏空 Thinking 不删除它们。
- 运行时按消息默认状态展示，手动选择保留到整个回复结束；回复完成后随 Worked 收起。折叠向右箭头、展开向下箭头。

### 简化思考过程

设置「通用 › 对话显示 › 简化思考过程」（`general.simplifyThinking`，缺省开启）控制思考行在运行时的样子。关闭时就是上面三条的行为，一个字都不变。开启时：

| 状态 | 标题 | 正文 |
|---|---|---|
| 运行中，还没有开头一句 | `Thinking 3s`，带扫光 | 收起 |
| 运行中，已有开头一句 | `Thinking 6s · 用户希望思考过程不要打扰阅读`，整行带扫光 | 收起 |
| 本轮内已结束，知道用时 | `Thought for 9s` | 收起 |
| 已结束，不知道用时（历史回读、重新展开 Worked） | `Thinking` | 收起 |

- **高度固定一行。** 运行中不自动展开正文，不论消息的 `collapsedByDefault` 是什么。点标题仍可展开全文，展开后正文照常流式追加；手动选择保留到整个回复结束，回复完成后随 Worked 收起。
- **用时。** 从这段思考收到第一个字开始算，每秒更新一次；不满一分钟写 `6s`，超过写 `1m 5s`。结束时的用时是第一个字到最后一个字的间隔，最少记 1 秒。恢复中途的会话时，从恢复那一刻开始算。
- **开头一句。** 取这段思考的第一个分句：从第一个非空白字符开始，到第一个 `，。：；！？`、换行，或后面跟空白 / 收尾 Markdown 标记（`*`、`` ` ``、`_`）的 `, . : ; ! ?` 为止，不含这个标点（`file.ts` 里的点不算）；去掉首尾的 Markdown 标记（`#`、`*`、`-`、`>`、`` ` ``、`_`）。显示宽度最多 36（中日韩字符算 2，其余算 1），超出截断并加 `…`。
- **开头一句出现后不再变。** 分句的结束标点到达（或已超过宽度上限）时整句一次出现，不逐字打出；之后直到这段思考结束都不变。一轮里隔着工具调用的每段思考是各自的一行，各取各的开头一句。
- **用时只在本轮内显示。** 用时只存在当前流式状态里，不写入会话：同一 run 网络重连时，已完成思考保留本机测得的用时；未定稿思考仍从恢复底稿开始计时。回复完成后重新展开 Worked、重启应用、历史回读，标题都是 `Thinking`，不从消息完成时间补算用时。
- **箭头。** 收起时箭头占位但隐藏，hover / 聚焦 / 展开时可见，避免标题每秒变化时箭头跟着跳。
- **减少动态效果。** 取消扫光，用时照常更新。
- **范围。** 桌面端所有用到 `ThinkingBlock` 的地方（主对话、子 Agent 面板、侧边对话）。Web / 手机端不受这个开关影响。开关切换即时生效：回复还没结束、也没被手动点过的思考行跟着切到对应的默认展开状态，手动点过的保持用户的选择。
- 工具行、助手回复、等待模型提示都不受这个开关影响。

## 工具行（Read / Grep / Glob / Web Search / 目录 / 图片）

主行信息结构「动作 · 目标 · 必要状态 / 统计 · 原地展开入口」，各段独立渲染，不把整句日志塞进一个不可区分的字符串。

| 类型 | 主行示例 | 展开 / 其他入口 |
| --- | --- | --- |
| Read | `Read Demos/README.md 1–8` | 文件文字打开右侧文件；结果 disclosure 独立 |
| Read（文档） | `Read 季度报告.pdf 2 pages` / `Read 产品手册.pdf pages 31-45` | `read_document` 的行：文件名**不是链接**；展开是正文开头几行，有识别不完整的页时第一项是警示色（`--color-warning`、可换行）的「第 13 页识别不完整，内容已截断。」；失败展开是中文原因 |
| Listed | `Listed Demos/ 25 entries` | 目录结果 |
| Edit / Write | `Edit Demos/README.md +1 −1` | 真实 diff 与变动统计 |
| Bash | `Ran ls -lt Demos/` / `Denied …` / `Failed …` | 见 Bash |
| Deep Search | `Deep Search 2026 年电动车销量 6 searches · 11 sources` | 原地展开搜索词、编号来源（标题链接 + 站点名）、未能打开的网页；运行中接 ` · searching 3 queries` 这类进度 |

- 动作与必要状态不参与目标的截断；目标 `min-width: 0` 视觉省略，完整路径 / 命令可键盘访问和展开。展示层截断不得改变实际打开文件的路径。溢出的工具行 hover / 聚焦时用 Tooltip 显示全文，最多 6 行、400 字，超出截断。
- Space 工具（`message_agents`、`assign_task`、`board_read`、`board_update`、`add_member`、`suggest_keep`、`reply_external`、`propose_subscription`、`send_file`、`session_history`）一行只写动词和关键对象，如「派活 T1 给 Codex：标题」「发消息给 前端、测试」「更新任务 T1 → 做完」「读看板」；参数里的详情、模型读的结果 JSON 不进这一行，失败时才在展开项里给原因。摘要在 `packages/client/client/src/sessions/space-tool-title.ts`。
- 失败时仍保留动作与目标并显示失败终态，诊断放进可展开详情（danger token、长文本换行）；失败 Read 不打开文件，不展示旧成功预览；空目录明确显示 0 项，未获知结果时不伪造计数。
- 结果通过有界 `resultPreview` 进入通用 `tool-result-*` disclosure；Read 仅对当前 workspace 可确认的相对路径提供打开动作。
- 点击提示：打开右侧文件或 SubAgent 视图的入口，文字 hover / 聚焦时提高对比度，不加箭头或 Open file 按钮；原地展开的箭头默认占位但隐藏（避免 hover 位移），hover / 聚焦 / 展开时可见；编辑记录和 Thinking 展开态保留箭头。
- 生成图片（`Generate image`）与 Read 同一单行语法：行内依次是尺寸、数量、prompt 摘要、模型名，超宽单行省略；成功后不在过程区放图片，最终回复完成后由轮尾图片列表展示（见轮尾规范）。

### 操控电脑工具行

- 展开 Worked 后，`computer_use` 每个动作占一行。按动作显示「观察窗口」「点击」「输入文字」「回看截图」等。未投递且因目标应用正在使用、无法隔离、失焦、遮挡或窗口变化而暂停时，标「已暂停」并说明恢复方法。历史记录不推断当前模式。输入已发出但后续截图失败时写「已发送，未能确认结果」。投递结果未知时提示用户先核对窗口，避免误重试。
- 实时结果和重开会话都经过 `ToolUiPreview` 的 `generic.computerUse` 到工具块 `computerUse`。只采纳经校验的 `actspace.computer-use/frame` 版本 1 元数据。首屏延后工具详情时从快照取元数据。拒绝且无预览时仍用安全的工具名和结果状态，不回显输入、模型原文、诊断或原始参数。
- 成功行用 `PlainButton` 显示「查看截图 · 22:02:46 #59a1c6」，用采集时间和编号末六位区分同秒截图，回看时补「（历史）」。短编号直接显示「截图 F1」或「历史截图 F1」。点击或 Enter 打开 `Dialog`，以所在会话 ID 和截图制品 ID 按需读取。预览附采集时间和像素尺寸，长编号可在「截图编号」中展开复制。
- 缺图、损坏或读取失败写「截图已清理或无法读取。」Esc 只关预览并归还焦点。不预取图片，不加入轮尾通用图片，不启动新截图或续期授权。详见[操控电脑约定](../tool-system/agent-computer-use.md)。

## Bash

- 展示动作从结构化状态生成，目标优先 `commandPreview`，其次完整 command 的视觉截断，最后回退工具名；不能把原始 summary 加前缀当标题。`intent` 是补充，不替代实际命令。
- 正常执行态与 Read 同级的轻量行：`Ran ...` / `Running ...` / `Denied ...` / `Failed ...`，行尾展开箭头；展开后只有一个浅色单层容器，直接展示 `$ command`、cwd、exit code、stdout / stderr，不再嵌套边框；长输出容器内滚动。
- 被拒绝显示完整原因，未知原因不假定为审批超时；失败显示真实 stderr 与退出码，不得显示为成功。
- `sandboxed: false`（真实环境）、`notExecuted`（未执行）、后台运行状态在主行可见；`sandboxed: true` 的普通沙盒信息进执行详情。缺失 sandboxed 表示未知，不展示「沙盒」；缺失 exitCode / durationMs 不补 0；未执行不显示伪造输出或成功退出码。完整 summary / 错误在详情保留，不用正则猜退出码、环境或审批状态。
- 状态：`pending` / `running` / `success` / `failed` / `denied` / `expired` / `cancelled`。审批通过后同一条工具调用转为 running / success / failed，不生成割裂的新块。
- 实时与历史回读经共享 preview builder（`packages/client/client/src/sessions/tool-card.ts`）生成一致摘要；详情按需加载，不把大输出塞回列表快照。结构化事实不足以生成短原因时只显示状态与命令，不为凑文案扩大 Runtime 协议。
- 脚本命令（`python -c '…'`、`python - <<'PY'` heredoc、`node -e`、`python x.py` / `node x.mjs`）由 `@actspace/shared/runtime-v2` 的 `detectScriptCommand` 识别，前端和 tool-shell 共用同一检测器，不自己写正则。内联正文时主行目标写 `Python 脚本（N 行）`（完整命令留在 `title`），详情里 `$` 行用 `elideScriptSource` 只留 `python3 -c '…'` 或 heredoc 首行，正文用 `ScriptSourceBlock` 按语言高亮成代码块（头部语言 + 行数，超过 12 行默认露出 8 行并给「展开全部 N 行」），代码块夹在命令头和 stdout 之间，同一段代码不重复出现两次。脚本文件形式命令照常显示，详情多一行 `# script:`：工作区相对路径链到右侧文件面板，`$ACTSPACE_SCRATCH` 与绝对路径只显示文件名。

## Edit / Write File

- 后端工具名 `edit_file` / `write_file`，前端类型 `edit_diff` / `write_diff`，共用 `FileDiffBlock`；与其他工具行同一左边缘、字号和行视觉重量，仅在用户展开时出现 diff 容器（最低层级浅色单层，红绿区分增删）。
- 单行折叠日志 `Edit index.ts +3 -1 ›` / `Write config.ts +15 ›`：不用图标，只显示文件名，箭头紧贴行尾文本；`+N` 绿、`-N` 红，删除数为 0 不显示 `-0`。
- 进行中无 chevron：dispatched 显示 `Write file… · 正在生成` + shimmer；参数生成中每秒至多更新一次已生成字符量（≥10 字符才显示 `已生成 N`，由 `showFileChangeStats` 控制）；prepared 后补齐路径并显示「准备保存」；进入执行体后显示「正在保存」；完成后才显示真实 diff 增删。`edit_file` 进行中不展示 content / diff（局部 old / new_string 无法生成有定位的 diff）。

## 子 Agent 与其他消息块

- `agent` 块是主消息流里可点击的单行入口（高 34px：头像、任务名、类型、「后台」、状态；2026-11-08 起不再有模型和最新活动），点击在右侧「子 Agent」面板打开详情，不在主流内展开 transcript；规则见子 Agent 规范。组件只消费 `MessageBlock.kind === "agent"` 字段，不解析 raw args 或磁盘路径。
- 子智能体来信是来信卡片（`SubagentMessageCard`），头部同 `agent` 单行卡片，正文直接显示；本轮结束后不收进「Worked for」，排在过程组后、最终回复前。
- Todo、后台任务通知分隔行（`BackgroundNoticeRow`，只剩 Bash 通知；子智能体完成通知不显示）、来信卡片、压缩分隔线、错误块都是独立 timeline item，不贴到上一条回复里。

## 运行中态

所有工具行（含 Read、Grep、Glob、Web Search、目录、Bash、Edit / Write、图片分析与生成）running 时用统一的 text shimmer，不加额外图标或动效层。流式 Thinking 标题和等待模型的文案复用同一视觉，避免链路在工具之外静默。

- 视觉：底层 `--act-color-text-faint`，扫光中心 `--act-color-text`（中性，不用 operational 绿；绿色只用于运行圆点等离散信号）。实现为 `.tool-log-text-running` 文字 span 里放一个 `ToolLogShimmer`（`.tool-log-shimmer`）：它是带两端透明 mask 的窗口，`::after` 用 `content: attr(data-shimmer-text)` 画同一段高亮文字，窗口和文字用方向相反的 `transform` 位移，扫光只在合成层移动，不每帧重绘渐变；扫光限制在文字盒内，不占满整行，也不进无障碍树。颜色走主题 token，不写 `#hex`。完成态直接回到 muted，无切换动画。
- 时序：一轮约 1.1s 自然循环；不为显示 shimmer 人为延长 running，收到 `tool_finished` 立即切完成态；流式 Thinking 仅在它是当前最后一个 segment 时 running，历史回读的 Thinking 默认 completed、不回放动画；`prefers-reduced-motion` 取消扫光，保留 faint 底字。
- 文案：running 只显示工具名 + 主参数（`Read package.json`、`Grep ToolUiPreview in src`、`Write 秋日随笔.md`），不展示数值统计和折叠箭头；完成后才追加统计、条目数、chevron。
- 工具生命周期四阶段：
  1. `dispatched`：收到首个 `tool_call_delta`，emit `tool_call_streaming { isInitial: true }`，preview 字段可为空，用 `Write file…` 等 fallback + shimmer。**只有首帧才在 `state.segments` 追加工具 segment**，后续帧和 `tool_started` 只覆盖 preview，使工具位置严格反映模型首次开始生成它的时机。
  2. `argsProgress`：Write / Edit 在 Main 增量统计字符量（每秒至多一次 `generationProgress`，不发送正文、不自动展开）；其他工具保持稳定占位。
  3. `executing`：prepared 后一次补齐路径；通过校验与审批、进入执行体后 emit `tool_started`。
  4. `finished`：emit `tool_finished`，清除临时进度，用真实结果与 diff 增删，切换为折叠摘要。
- 事件契约：`tool_started.preview` 只含当前能确定的最小字段（filePath / command / query），不传未生成的数值；完成态字段在 `tool_finished` / 持久化事件补齐；`tool_call_streaming`、`tool_started`、审批、`tool_finished` 必须 upsert 同一条目，终态先到也创建条目；终态之后迟到的参数、progress、approval-resolved 不得降级。进度 / 子 Agent 事件不得把终态改回 running。

## 远端工具的服务器标签

「手」或完整 Agent 服务器上执行的工具，在行尾带一个服务器名小标签（`components/messages/ServerTag.tsx`，浅蓝底、服务器图标加名字）。只有远端调用才有，本机工具行不变。

- **执行中**：标签显示。**完成后**：标签淡出（宽度、透明度、内边距一起过渡，`--motion-slow`），整行 `title` 写「在 ubuntu-dev 上执行」，鼠标停在这一行上能看到。**失败**（失败、结果未知）：标签保留。**拒绝、中止**：不带标签。
- **重新打开历史会话**：成功的行没有标签，只有 `title`；失败的行带标签。判断依据是这一行是不是「看着它从执行中变成完成」，所以包装组件用同一个 key 包住工具行，块种类在执行中到完成之间变化（通用行变成 Bash 行）时淡出状态不丢。
- **审批卡**：等待审批时服务器名作为同款标签放在标题行右端，来自 `approvals.listPending` 的 `origin`；批准或拒绝后审批卡收成工具行，标签规则回到上面。
- **名字来源**：持久化的 `tool_result` 带 `origin {serverId, serverName, tool}`，按 toolCallId 挂到块上（`session/tool-origin.ts`）；当前借用工具走 `remote_hand`，审批与结果按来源显示服务器和实际工具。旧代理工具名 `<前缀>__<原名>` 只作兼容，前缀能在服务器列表里匹配时才加标签。

## 工具审批

共享部件在 `components/messages/ApprovalParts.tsx` 的 `ApprovalCard` / `ApprovalActions`。

- 所有审批共用一张卡片（`bg-surface` + `border-line` + `shadow-act-xs` 圆角）。卡片上下不加文字行，「等待确认」只写在容器 `aria-label`，卡片出现时给读屏软件念一句（见「读屏结构」）。头行「可选图标 · 动词（muted）· 目标（faint）」，按钮在行尾。Bash、操控电脑的按钮放在内容下方底栏。不用彩色边框、彩色托盘或 `Reason:` 行，危险程度只由主按钮颜色表达。需要补充说明时才在卡外垫 `bg-surface-subtle` 托盘（目前只有浏览器操作）。

| 工具 | 动词 | 目标 | 主按钮 |
| --- | --- | --- | --- |
| read | 读取 | 路径 | 允许 |
| grep / glob | 搜索 / 匹配 | `pattern 于 scope` | 允许 |
| edit_diff | 编辑 | 路径 + `+N -M` | 应用 |
| write_diff | 写入 | 路径 + `+N` | 写入 |
| delete | 删除 | 路径 | 删除（danger-solid） |
| bash | intent（缺省「Bash 命令」） | 命令名摘要（如 `git, tail`） | 运行 |
| computer_use | 操控电脑 | 后台操控 | 始终允许 / 继续 |
| browser | 确认浏览器操作 | 本次工具标题 | 允许这次 |

- 路径：目录淡色、过长时中段折叠为 `…`，文件名优先保留，`title` 为完整路径。编辑 / 写入默认不展示 diff；`+N -M` 后跟淡色箭头，整组是一个按钮，点开在卡内展开 diff（`aria-expanded`）。
- Bash 审批：头行终端图标 + intent + 命令名摘要，下一条分割线；主体是带简单着色的 `$ command`（`shell-highlight.ts`，取 `.act-code-hl` 主题变量），过长在卡内滚动；脚本命令的摘要改写为「运行 Python 脚本（N 行）」/「运行 JavaScript 脚本 pack.mjs」，内联正文在 `$` 行下方用 `ScriptSourceBlock` 代码块展示（折叠规则同执行详情），脚本文件形式多一行 `# script: 文件名`；底部左侧显示执行环境（沙盒 / 真实环境），cwd 只在不是工作区根目录时跟在后面，右侧「拒绝」「运行」。
- 操控电脑审批沿用 Bash 卡片，显示应用名、目的和截图去向。「始终允许」须说明授权可跨本机会话和工作区复用。多个候选窗口时「目标窗口」默认空，用户选好后才能提交，始终可拒绝。已有权限时只问选哪个窗口，主按钮为「继续」。不展示会话授权。
- 仅在发起请求的本机桌面按会话与请求编号读取详情并提交决定。候选标题只在当前选择器里展示，提交时只带下标。切换请求时清除旧选择，读取或提交失败后重试先重新读取，失效请求、远端和成员托盘均不提供通用审批按钮。
- 按钮全是 xs 胶囊，固定三层：拒绝（ghost）→ 本会话允许（tonal，仅在有授权建议时出现，`title` 为建议说明）→ 主按钮（`accent` 跟随强调色，删除用 `danger-solid`）。提交中被点按钮前出现旋转图标、所有按钮禁用，Bridge 返回 `ok: false` 时恢复。
- Bash 的「本会话允许 pnpm」只在后端返回正式 `process.execute` / `command_prefix` 建议时显示，前端不得从命令文本推导授权；建议与 requestId 绑定，切换审批或读取失败时不沿用旧建议；授权包含项目脚本、执行环境沿用现有设置，复杂语法与显式 no_sandbox 仍走单次审批。后端规则见 `packages/shell/tool-shell/README.md`「Bash 会话前缀授权」。
- 「工作区外」「敏感文件」和通用审批提示不展示；过滤统一复用 `getApprovalReasonNotes`（`@actspace/shared`，`ApprovalParts` 转出），Bash 审批卡命令下方的说明（`justification`，借手的 Bash 来自服务端给的原因）、成员审批托盘、Bash 结果展开区和插件审批缺少 review 时的目的回退都应用该规则（有具体目的时只显示目的）；未知原因保留（审批卡收进 Info 图标 tooltip），不丢信息。不做键盘快捷键（Enter 与 Composer 发送冲突）；授权后工具行不再追加「本会话已授权」。

## 插件修改审批卡

`plugin_edit_submit` 的审批用专用卡（`components/messages/PluginEditApproval.tsx`，由 `ToolLogLine` 分发），其它工具的审批不变。审批只有一种：一次修改批一次，不按改动内容分级、不贴"影响大小"之类的标签。Agent 在 worktree 里写代码不审批，只有提交（要生效）时审批。

卡片平时只有一行，改动细节收在「查看改动」里。

- **这一行**：插件图标、动词「修改插件」、修改名（`review.edit`，加粗）、`·`、做什么、`·`、总的 `+N -M`；行尾可选一段 warning 色的关键事实；最右是三个 xs 胶囊按钮：「查看改动」（ghost）、拒绝（ghost）、批准（`accent`）。没有"本会话允许"。
- **做什么**取自 `review.changes.tools`：有新增、修改、去掉的工具时依次写「新增工具 a、b」「修改工具 c」「去掉工具 d」，多类用"，"连接；有文本条目改动（`review.changes.context`）时接在工具后面、同样用"，"连接：只有一个条目写「追加文本 tool/read_file/description」（动词加条目 id），多个写「追加文本 tool/read_file/description 等 3 个」；动词按种类取「追加文本」「覆盖文本」「去掉文本」「新增 Skill」「覆盖 Skill」，种类不一样时动词统一写「修改文本」，id 和「等 N 个」的写法不变。没有工具和文本条目变化（或旧数据没有 `changes`）时取 `summary` 第一行冒号前的部分；都没有时写"插件修改"。
- **关键事实**（`text-on-warning`）最多一条，按顺序取第一个命中的：
  1. 有 Host 插件：「Host 插件 名字」（多个写「Host 插件 N 个」）；
  2. 有 Host 能力：「要用 Host 能力 名字」（多个写「要用 Host 能力 N 项」）；
  3. 改到内核插件：「改内核插件 名字」（多个写「改内核插件 N 个」）；只带上下文文件的纯文本包不算：启用它只是给内核插件 `context-files` 的配置加一项包名，没有内核代码变化，后端的 `review.kernelPlugins` 不列它（生效时机照旧算空闲后）；
  4. 替换内置插件：「替换内置 名字」（多个写「替换内置插件 N 个」）；停用内置插件同理写「停用内置 名字」。
  命中的事实后面接「 · 生效时机」，生效时机是"下一步生效"时不接；一条都没命中时，生效时机不是"下一步生效"才单独写生效时机；是"下一步生效"就整段不显示。名字和完整清单在展开区。
- **窄屏**：「做什么」先截断（`title` 是完整文字，最窄留 3rem，不会只剩两个 `·`），修改名（`whitespace-nowrap`，名字里的 `-` 不能当断行点，否则 `w-min` 会算小）、行数、关键事实和按钮不截断；还放不下时先把按钮换到下一行（靠右），再放不下时关键事实也换到下一行；关键事实独占一行仍放不下（极窄）时才截断，`title` 是完整文字。换行处会留一个 `·`，接受。实现是 `ApprovalCard` 的 `inline` 模式：头行 `flex-wrap`，target 的基础宽度取它最窄时的宽度（`w-min`），关键事实是 target 后面单独的一项（`meta`）。
- **查看改动**（`aria-expanded`，展开后按钮文字变「收起」）：卡内分割线下依次是
  1. 目的（Agent 开始修改时填的，muted 正文，不截断）；
  2. 一组 56px 标签列的事实行：生效（不是下一步生效时用 warning 色）、内核插件、Host 插件、Host 能力（这三项 mono，有才显示，不写"无"）、常驻（有文本条目改动才显示，写所有条目常驻长度变化的合计，`+120 字符` / `−80 字符`，合计为 0 写「不变」）、改动（`summary` 一行一件事）；
  3. 文本条目组（有文本条目改动才显示，`ContextChangeEntries`，自进化页「改了什么」共用）：标题「N 个文本条目」，下面每个条目一行：展开箭头、条目 id（可截断，`title` 是完整 id）、种类小胶囊（追加 / 新增用灰底，覆盖用 `bg-info-soft text-on-info`，移除用灰底）、这个条目的常驻长度变化（带符号，负数用减号 `−`，后面小字「字符」）。点开是按行文本对比（`UnifiedDiffLines`，最高 360px 内滚动）：用条目的默认文本和最终文本重算，不用后端给的整段替换 diff（追加一句话也会显示成整段重写）；改动前后各留两行，其余不变的行折成一行「@@ 略去 N 行 @@」；文本太长（行数乘积超过 25 万）时退回后端给的 diff；没有内容写「没有可显示的内容」；被截断的再写「改动太长，只显示了前面一部分。」；
  4. 文件清单：标题行「N 个文件」加总的 `+N -M`，下面每个文件一行；有文本条目改动时，包里的上下文文件（`bundles/<包>/context/` 下，Skill 目录里 `SKILL.md` 以外的附件除外）已经在条目行里，文件清单里不再重复；没有剩余文件时这一块整个不显示；`bundles/` 下的文件都属于同一个插件包时，标题行先写 `bundles/<包>/`，这些文件行去掉这个前缀，顶层文件（`harness.yml`）照常写全路径；
  5. 末行淡色小字带 warning 三角图标：「这些代码会在应用进程里运行，没有隔离。」只在展开区出现，不常驻；只在这次修改里有插件代码文件时才有（`hasPluginCode`：根 `harness.yml`、`agents/<id>/harness.yml`、`agents/<id>/context/**`、`bundles/<包>/context/**`、包的 `package.json` 和 `patch.yml` 不算代码），纯文本包没有这一行。
- **文件行**点开看 diff（`aria-expanded`）：行内依次是展开箭头、状态（新增 / 修改 / 删除）、路径（目录淡色可截断，文件名优先保留，`title` 是完整路径）、可选胶囊、`+N -M`。基准是内置源码的文件加胶囊"和内置的比较"；内容被截断的加 warning 胶囊"内容过长，已截断"。展开后先一行基准说明（"基准：已批准的提交"，或"基准：复制来源的内置插件，只显示 Agent 改动的地方"），再是统一 diff（`UnifiedDiffLines`）；没有内容写"没有可显示的内容"；被截断的再写"内容过长，已截断，只显示前 N 行。"。
- **拒绝**：点"拒绝"后按钮换成"取消"和"拒绝修改"（`danger-solid`），这一行下面展开一个单行输入框，占位"拒绝理由（选填，会告诉 Agent）"，自动聚焦。理由原样交给 Agent；不填也能拒绝。
- **审阅内容**从待审批请求读。读到之前，或这个 Host 没带时，这一行写「修改插件 目的」加拒绝、批准，没有「查看改动」，审批不会被卡住。
- **审批结束后收成一行**（工具行样式）：「修改插件 目的 · 结果 · 生效时机」。批准后先只显示"已批准"（构建和加载还可能失败）；工具结果到了再按 `application` 换成：
  - `applied`：「已生效」（`text-success`）。生效时机是下一步时接「下一步生效」；空闲时提交、当场换好的（`effective` 是 `idle`）不接生效时机。
  - `pending-idle`：「已批准 · 空闲后生效」（时机段 warning），带「立即重启」。
  - `restart-required`：「等待重启 · 重启后生效」（warning），带「立即重启」。
  - `load-failed`：「未生效 · 加载失败」（danger，用错误行样式，行尾「展开看错误」展开错误原文）。检查失败、构建失败、冲突等其它失败只写「未生效」，原因在结果文本里。
  - `rejected`：「已拒绝」（淡色，动词变成"拒绝修改插件"）。
  目的取自结果文本里的「目的：」那一行，重启后历史会话也能显示。识别结果块不依赖 `toolName` 字段：历史会话里它是通用工具块（标题是工具名 `plugin_edit_submit`，内容第一行是「提交结果：…」），流式时带 `toolName`，`parsePluginEditResult` 两种都认。
- **最终状态**：`pending-idle` 和 `restart-required` 的卡片之后还会有结果。来源是插件修改的结果通知（收件箱 `kind: "plugin-edit"`，`taskId` 是修改名，状态是 `applied | apply-failed | restart-failed | merge-failed`）。`pluginEditOutcomes` 按提交结果文本第一行「修改名：」把通知对到卡片；同名多次提交时，对到通知之前最近一张还没有结果的卡。对上之后这一行改成：
  - `applied`：「已生效」，不再接生效时机，也没有「立即重启」；
  - `merge-failed`：「未生效 · 合并失败」；
  - `apply-failed`、`restart-failed`：「未生效 · 加载失败」。
  未生效的行可以展开看错误原文（通知内容），颜色和 `load-failed` 一样。
- **通知分隔行**：结果通知本身在消息流里是一条分隔行（`BackgroundNoticeRow`，`taskKind` 是 `plugin-edit`），文字是「插件修改 X 已生效」或「插件修改 X 未生效 · 加载失败」（合并失败写「未生效 · 合并失败」），点开看通知原文。
- **旧记录**：旧会话记录里的 `next-message` 按 `idle`（空闲后）显示；旧会话的结果文本没有「修改名：」一行，对不上通知，卡片停在批准后的那一行，旧会话里没有 `apply-failed`，只有 `restart-failed` 和 `merge-failed`。
- **设置页的插件包分组**（`PluginBundlesGroup`）：有修改在等空闲时，顶部先显示一条 warning 横幅「有 1 项修改在等待空闲」，下一行写「<修改名> 等进行中的对话都结束后生效，现在还有 N 个在运行」（读不到数量时省略后半句），右侧是「立即重启」（复用重启生效的按钮 `RestartAppButton`）；有修改在等重启时，同位置是「有 1 项修改在等待重启」和同一个按钮。
- 颜色只用 token：关键事实、状态文字、diff 增删（`diff-additions` / `diff-deletions`）都不写死色值。`apps/web` 没有这张卡，移动端按通用审批显示。

## 颜色职责

- 普通回复、Thinking、工具行、completed 工具默认黑灰文本，完成后回到 muted，不逐条变绿。
- running 的圆点 / 细环可用少量 operational；approval 用 warning，failed / error 用 danger；`+N` / `-N` 与 diff 行用低饱和 addition / removal token，不复用开关或危险按钮底色。
- 工具流以文本流为主，不引入彩色 timeline pill 或卡片墙。

## 入场动画

- 消息行（`.message-row`）的根元素带入场动画（`rise-in` 或 `fade-in`，220–260ms），只在这一行刚挂载时播：打开会话时看得见的那几轮、新发的消息、新来的回复、展开的过程。
- 每一轮是 `content-visibility: auto`，视口外的轮被跳过渲染，里面各行的动画要等这一轮第一次被渲染出来才会开始。所以一轮挂载约 300ms 后，当时已有、还没开始播的行会被关掉 `animation`（`conversation/entry-animation.ts`）：往上翻历史、点轮次导航跳过去时，旧消息直接显示，不再淡入一遍。
- `.message-row` 根元素上的 `animation` 只用来做入场。别的动画（转圈、扫光）放在里面的元素上，否则也会被关掉。
- 挂回来的历史轮（往上翻、点轮次导航、定位批注时才挂载的轮，以及切换会话后空闲时补上的轮，见 [front-轮尾与导航规范.md](front-轮尾与导航规范.md)「只挂载末尾一段」）挂载时直接关掉 `animation`，不等那 300ms：它们早就在会话里，而且多半马上滚进视野。
- 入场动画播完就不再作用在元素上：fill mode 写 `backwards`（开始前保持第一帧），不写 `both` / `forwards`。消息行、吸顶提问条、原地编辑器的 `rise-in` / `fade-in`，流式回复里新块的淡入（`styles/markdown.css` 的 `md-enter-fade`）都这样写。留在元素上有两个后果：
  - 这个元素一直单独占一个合成层，层里的文字是灰度抗锯齿，和会话里别的文字（在做次像素抗锯齿的平台上）不一样。流式的回复尤其明显：每个块各占一层，流式结束、`data-streaming` 拿掉的那一下，整条回复的字一起换一种抗锯齿方式。
  - `rise-in` 带位移，留下最后一帧的 `transform`。视口上沿切过这样一行、行里又有可滚动区域（提问卡片的正文）时，Chrome 没法拿它里面的内容当滚动锚点：上面的轮从占位高度修正成真实高度时，正在看的内容会被推走。
- 上一条由两处守着。`pnpm check:frontend-tokens` 有三条规则：`animate-[rise-in_…]`、`animate-[fade-in_…]` 不许带 `both` / `forwards`；消息行上别的名字的 `animate-[…]` 也不许；`styles/markdown.css` 里流式块的那条规则不许。`test:conversation-scroll` 有两步：会话区和吸顶提问条上没有播完还在生效的动画；视口上沿切过提问卡片时上面的轮变高，卡片不动。
- 这样写的代价：在做次像素抗锯齿的平台上，淡入期间这一块的字是灰度的，播完的那一下换成次像素，字会变锐一点（消息行约 0.26 秒后，流式的每个块出现约 0.42 秒后，提问条和原地编辑器约 0.14 秒后）。像素是在 Linux 的 Chrome 157 上量的，Windows、macOS 真机上没看过。

## 渲染出错

- 每一轮的提问和回复各包一层 `ErrorBoundary`（[组件规范](front-组件与交互模式规范.md) §1）。提问渲染时抛错，原位显示「这条消息显示出错了」、「重试」和收起的「详情」；回复部分（过程、最终回复、轮尾、回复操作）抛错，显示「这一轮的回复显示出错了」。另一部分、其他轮次、轮次导航和输入框照常可用。
- 这一轮的消息变了就重新渲染。还在流式输出的一轮不逐帧重试（每来一段都要把整轮重新渲染一遍），结束时重试一次。
- 单条回复的 Markdown 在里面还有一层，出错时退回原文，见 [front-聊天区Markdown渲染规范.md](front-聊天区Markdown渲染规范.md)。
- Space 标签、侧边对话、子 Agent 面板里的对话用的是同一个 `TurnView`，同样生效。
- 轮次以外的部分（分轮、横幅、轮次导航、吸顶提问、轨迹视图）抛错，由主栏那一层接住，整个主栏换成「这一页出错了」，输入框也不在了；见 [front-工作台布局与面板交互规范.md](front-工作台布局与面板交互规范.md)「中间主工作区」。

## 读屏结构

给用读屏软件的人两样东西：按标题键能在轮次之间跳；一轮跑完、Agent 停下来等答复时能听到一句。画面上没有变化。

- **标题层级**：会话标题是一级标题（`WindowChromeBar` 里包着标题按钮的 `h1`，名字只有标题本身）；每轮的提问是二级，回复是三级（`TurnView` 里 `sr-only` 的 `h2` / `h3`）。
- **标题文字**：历史从头加载全了，写「第 N 轮的提问」「第 N 轮的回复」，编号和轮次导航一致；更早的历史还没加载、侧边对话、Space 里的对话没有可靠编号，写「提问」「回复」。后台任务通知唤醒的一轮写「通知」，子智能体来信唤醒的写「来信」。还没有回复内容时没有回复标题；压缩分隔线、工作树准备没有标题。
- **标题的位置**：放在提问卡片和 `.message-flow` 外面。`.message-flow` 按相邻关系加间距，多一个子元素就多一段间距；回复批注按回复根元素里的文字算偏移，标题进去了偏移就错。标题带 `select-none`，跨轮拖选复制时不进剪贴板。
- **正文里的标题往下排**：回复里 Markdown 的 `#`、`##`、`###` 报给读屏软件的级别是四、五、六级，再深的并到六级（`aria-level`，`messages/markdown/components-map.tsx`；往下排几级由 `TurnView` 通过 `HeadingOffsetContext` 给）。这样按二级标题跳只停在各轮的提问上，按三级只停在回复上。标签不变，`markdown.css` 按标签给的样式不受影响；不在轮次里的 Markdown（子 Agent 面板的结论）级别照原样。
- **视口外的轮**：每一轮是 `content-visibility: auto`，还没渲染过的轮，Chrome 不把里面的东西放进可访问性树，标题和正文都一样。在 Chrome 157 里量的：40 轮的会话打开时，树里只有最后 6 轮；把最靠上的标题滚进视口，前面再多出 5 轮左右；渲染过的轮之后一直在树里。更早的轮可能还没挂载（主会话区只挂载末尾一段，往上翻才挂回），这些轮的标题不在页面里。要直接去更早的某一轮，用轮次导航的按钮（每轮一个，不管挂载了没有；名字带提问的开头，见 [front-轮尾与导航规范.md](front-轮尾与导航规范.md)），点了之后那一轮附近的标题就有了。轮次导航在消息区窄于 640px、不到 3 轮时不显示。
- **播报区**：全应用共用一块（`components/ui/LiveAnnouncer.tsx`，`role="status"`、`aria-live="polite"`，挂在 `main.tsx`），要念一句时调 `useAnnounce()`。只留最新的一句，7 秒后清掉：它排在页面最后，留着的话读屏软件读到页面末尾会把上一句再念一遍。模态弹层打开时别的内容会被设成 `aria-hidden`，播报区不在其中，照常能念。消息列表和流式中的回复自己不加 `role="log"`、`aria-live`：加了之后流式时每一批文字、每一条工具行都会被排队念出来。
- **一轮结束时念一句**（`conversation/use-turn-announcement.ts`、`turn-announcement.ts`）：同一个会话从运行转到空闲的那一刻念一次；刚打开页面、切换会话、打开已经结束的会话不念。念什么看这一轮最后是什么：

  | 这一轮最后是 | 念 |
  | --- | --- |
  | 最终回复 | 「回复完成：」加回复的文字 |
  | 运行失败的错误行 | 「运行失败：」加错误行上的文字 |
  | 「已停止」 | 「已停止」 |
  | 其他收尾的提示行（如达到步数上限） | 提示行原文 |
  | 压缩完成 | 「上下文已压缩」。压缩失败由压缩那一行自己的 `role="alert"` 念，这里不重复 |
  | 工具行等，没有最终回复 | 「运行结束」 |

- **回复的文字**：去掉 Markdown 标记；链接念文字不念地址，图片念说明（没有说明念「图片」），代码块只念「代码块」，表格一行一句，原始 HTML 和脚注不念；每一块末尾没有标点时补一个句号，读屏软件在块之间才停顿。最多取回复源码的前 2000 个字符，超出时开头改成「回复完成，内容较长，只念开头：」，其余按标题跳到回复里读。
- **审批卡出现时念一句**（`ApprovalCard`）：「等待确认：」加标题行上的动词和目标，如「等待确认：删除 src/old.ts」。念的是标题行上显示的文字，不另外拼一份，脱敏和截短都和看到的一致。所有审批卡（含插件修改审批卡）都经这里。切回一个有待审批的会话时卡片重新出现，会再念一次。
- **范围**：右侧面板的侧边对话、Space 里每个 Agent 的对话同样有标题和结束播报；子 Agent 面板是只读镜像，只有标题。`apps/web` 是另一套组件，没有这些，登记在 `docs/exec-plans/tech-debt-tracker.md`。

## 会话浏览加载

列表和长会话的按需读取、分页、加载 / 重试状态见 [agent-progressive-session-loading.md](../agent-runtime/agent-progressive-session-loading.md)。
