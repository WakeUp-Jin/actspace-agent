# 上下文引擎规范

> 每次模型请求之前，上下文怎样由 Session、提示词来源和工具清单拼出来，怎样随 Step 更新，怎样变成发给模型的输入。路径的活跃与睡眠见[渐进式披露](agent-progressive-disclosure.md)，压缩见[上下文压缩](agent-context-compaction.md)，请求落盘与估算见[请求记录与上下文估算](../agent-plugin-runtime/agent-spec-request-record.md)，界面见 [front-Context面板规范](../frontend/front-Context面板规范.md)。
>
> 实现在 `packages/context/`，包表见 [`packages/context/README.md`](../../../packages/context/README.md)。类型只有一份，在 `packages/context/context-engine/src/types.ts`，本文不抄。

## 三个对象

| 对象 | 是什么 | 寿命 |
|---|---|---|
| Session | 事实：Journal 事件，以及由它派生的对话（Surface） | 落盘 |
| `Context` | 引擎为「某个 Session 里的某个 Agent」维护的当前上下文：内容加管理状态 | 只在内存，随时可由 Session 重建 |
| `LlmInput` | 某一次请求发给模型的不可变输入，由 `toLlmInput(context)` 转出 | 一次请求 |

`ContextProjection` 是 `Context` 给 Host 和界面的只读投影。

本文的 Context 专指模型请求的上下文。别和两样东西混起来：管插件生命周期的 Cordis Context（见[插件 Runtime ABI](../agent-plugin-runtime/agent-spec-plugin-runtime-abi.md)），管 Agent 身份、父子关系和注册可见性的 Agent Scope（见 [Agent Scope 模型](../agent-plugin-runtime/agent-spec-agent-scope-model.md)）。

Context 不是新的存储格式：对话直接用 Session 的 Surface 视图，消息、工具、图片的类型沿用 LLM 层。引擎往 Session 写的只有「事件与兼容」里的两种插件事件。

## 身份与寿命

- **身份 = Session + 逻辑 Agent 身份。** 主 Agent 是 `main:<sessionId>`，子智能体和 fork 是各自的 `agentId`。身份里没有 requestId、stepId、Run 或 scope id，所以同一个 Agent 跨 Step、跨 Turn、跨 Run 用同一个 Context。
- **每个 Harness 一个 `context.engine` 服务**，持有实例登记表和唯一的压缩协调器。Loop 每次请求用 `create(options)` 拿一个引擎门面，门面共用登记表。
- **提交是整份替换。** 同一身份的提交串行；内容摘要没变时 `contextRevision` 不加一；带着旧 Journal 水位迟到的结果不会盖掉新状态。`instanceGeneration` 在实例新建时生成，界面靠它知道「实例换过了」。
- **不落盘。** 进程重启或 Harness 重建后由 Session 重新组装。编辑重发时 Host 主动丢弃该会话主 Agent 的实例。

实例长期保留，是因为每个 Step 从零组装会重复加载规则与 Skill，界面也只能看到上一次请求。

## 内容和管理状态

- **内容**（`content`）是会进模型的四片：`system`（提示段与模型事实）、`conversation`、`supplements`、`tools`。
- **管理状态**（`status`）给引擎和插件自己用：Journal 水位、压缩周期、路径表、睡眠索引、Host 事实，以及各插件按自己 id 存的状态（`status.plugins`）。

状态不会自动进模型。要让模型看到，必须由某个来源把它写成内容，例如披露把活跃路径写成一条补充。

## 什么能进系统提示词和工具清单

供应商依次匹配工具清单、系统提示词、消息。系统提示词按段排序，末尾是 `<runtime_facts>` JSON。第一个不同的字节会让后续内容失去缓存命中。

**同一会话只有以下六种变化允许改写系统提示词或工具清单。** 其余请求的内容和顺序必须逐字节一致，包括工具说明、参数结构和模型事实。

1. `AGENTS.md` 或 `CLAUDE.md` 规则文件变化，包括会话所在 Space 的指令（`spaces/<spaceId>/AGENTS.md`）被用户改了。
2. Skill 目录或正文文件变化。仅改变本轮选择不算。
3. 切换模式。
4. 安装、启停插件或修改插件设置。插件变更生效后（含自写插件和原地启用工具），下一步就使用更新后的工具清单。`disabledTools`、搜索来源和[深度搜索与文档解析](../tool-system/agent-deep-search-and-document-parsing.md#5-对模型可见的机制)开关也在同一 Turn 的下一步生效。英语学习目标从下一个 Turn 生效。`web_search`、`generate_image`、`deep_search` 和 `read_document` 按开关、模式和作用域列出，调用时才检查当前凭据。
5. 激活上下文文件。
6. [普通会话长成 Agent](../多智能体协作/agent-space-V1-02-Agent与名册.md)。当前 Turn 保持原系统提示词和工具清单，从下一个 Turn 开始使用新配置。

Host 用 `PromptExtensionRegistry.registerMainSession` 按会话注册的扩展没有 `cacheKey`，每次请求都会执行，同样必须遵守这六条。会变的信息只追加到消息尾部，运行状态用 supplement，本轮输入跟随用户消息。只用于诊断的字段留在请求记录里。

| 来源 | 放在哪里 |
|---|---|
| Skill | `core/skills-catalog` 留在系统提示词。按用户消息序号追加一次选中的 `core/selected-skills` 正文。同批插入的消息各自保留选择，重试、重放和 fork 沿用已记录的正文。轮中压缩若覆盖了输入，本轮剩余请求在尾部重挂原输入和正文。没选时不输出任何内容，包括空数组 `[]` |
| Host | 系统提示词里没有 Host 能力和工作区事实这两段，也没有 `workspaceRef`、`hostKind`。`workspaceRoot` 和 `dataExtension.installed` 在 `runtime-state` 补充里，与模式、日期、时区一起更新 |
| 脚本 | `host/scripting-facts` 只保留跨重启不变的[会话目录](../tool-system/agent-script-execution.md)、随包 Python 版本和核心包。Windows 的 `pwsh` 工具和脚本提示不随解释器探测结果改变，缺失时在调用阶段说明。模型事实逐字段检查，不能凭类型认定稳定 |
| 历史与 Space | 名册 Agent 只收到固定的 `session_history` 用法说明。Space 工具按角色固定，执行时检查可用性。名册和服务器端的动态 Space 信息走补充。服务器成员省略调用上下文时仍保留 worker 和 server-member 规则 |

Agent Loop 在每个 Step 开始时根据当前注册、开关和作用域生成基础工具清单。每次尝试还会应用 `agent/request` 和可见性过滤。预算收尾仍保留工具定义，但通过 `tool_choice` 禁止调用，并要求直接总结。此时模型返回的调用只记拒绝结果，不执行。

主循环按模式选择 `cacheRetention`，连接显式设置优先，不写入提示前缀。具体映射见[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)第 16 节。

**判据。** `request/system-prompt` 和 `request/tools` 分别只在自身 digest 改变时写入。没有上述触发时，同一 Turn 内每种记录最多一条，沿用上轮内容时可以是零条。CI 用真实插件集合跑同一会话的同 Turn 多步和跨 Turn 请求，逐次比较出站前缀与两份生效的 digest。发生允许的变化时，只在变化生效的那一步更新对应记录，后续请求以此为基准。

`pnpm test:scripts` 自动运行[前缀进程测试](../../../scripts/test/host-prompt-cache-prefix-process.test.mjs)。它用桌面 Host 的默认插件集，分别跟踪普通会话、名册 Agent 和 Space 协调 Agent，重启后继续使用同一会话的基准。每次主请求都比较出站系统消息和有序工具定义，并按 `request/context` 的序号分别还原两份记录，与请求快照核对。

## 来源

内容由来源（`ContextSource`）贡献。每个 Agent scope 一张来源表，由 `context.assembly` 按 Agent 角色（`main` / `subagent` / `fork`）搭好。

| 种类 | 包 | 顺序 | 贡献 | 什么时候重算 |
|---|---|---|---|---|
| `system` | `context-system` | 0 | 基本系统提示段 | 见表下 |
| `runtime` | `context-runtime` | 10 | 模型事实与 `runtime-state` 尾部补充 | 见表下 |
| `background-tasks` | `context-background-tasks` | 15 | 一条后台任务清单补充；只给主 Agent | 每个 Turn 一次 |
| `rules` | `context-rules` | 20 | 用户规则、Space 指令、工作区规则 | 见表下 |
| `skills` | `context-skills` | 30 | 系统提示词里的目录、随用户消息追加的已选正文 | 见表下 |
| `conversation` | `context-conversation` | 40 | 对话 | 对话版本号变化 |
| `tools` | `context-tools` | 50 | 工具清单 | 工具定义变化 |
| `disclosure` | `context-disclosure` | 60 | 一条路径导航补充 | 周期、路径表或睡眠索引变化 |

`system`、`runtime`、`rules`、`skills` 的复用键包含 Turn、路由、模型、模式、选中的 Skill 和 Host 事实，不含 Step 和请求 id。来源重算时仍须遵守前缀规则。

规则：

- **只写自己声明的片，只署自己的名。** 来源声明能写哪几片，写别的片、冒用别人的 owner、结束后再写都会被拒绝。提示段、模型事实和补充只能追加，来源删不掉也改不了别的来源写的内容。这是对来源的规则；用户和 Harness 对文本的追加与覆盖不走来源，只发生在组装的最后一步，见「文本登记表和应用步骤」。
- **顺序确定。** 按顺序号再按 id 执行；id 重复直接报错。系统提示词里各段的先后由段自己的序号决定（层 × 1000 + 段内序号，层依次是 core、profile、host、agent、plugin），和来源顺序无关；模型事实合成一个 `<runtime_facts>` 块放在最后。
- **必需与可选。** 必需来源失败，这次请求失败；可选来源失败只记一条诊断，它已经写的部分全部丢弃。`system` 和 `conversation` 两个种类缺一不可（`context-assembly` manifest 的 `config.required`），缺了在建 Agent 时报错。上表里只有 `background-tasks` 是可选的；Host 按会话追加的来源也都是可选的。
- **声明了依赖才复用。** 来源给出 `cacheKey` 时，key 不变就复用上次的贡献；不给就每次重算。
- **来源只读 Context、只交回内容。** 不写 Session 事件，不在 `get` 里执行有副作用的工具，不交回函数或类实例，不带凭据。引擎对交回的内容做检查：只接受 JSON，键名是凭据的（`authorization`、`apiKey`、`secret`、`password`、`cookie`、`accessToken`、`refreshToken` 这几类）直接拒绝。
- **注册随插件生灭。** 插件停用后它的来源从下一次组装起消失；新注册也只影响下一次组装，不改正在进行的请求。
- **Host 可以按会话追加来源**（`PromptExtensionRegistry`）。按会话登记的来源只给主 Agent，fork 沿用父会话主 Agent 的那些；要给别的 Agent，登记时写明它的 scope。侧边对话、会话记录、英语学习用的是这条路。

规则与 Skill 的加载边界：

- Agent 和 Plan 模式读两条规则链，全局在前、项目在后：全局链是 `<主目录>/AGENTS.md` 和 `~/.agents/AGENTS.md`；项目链从工作区所在 git 根读到工作区目录，每层读 `AGENTS.md`、`CLAUDE.md`、`AGENTS.local.md`、`CLAUDE.local.md`，内容相同的只留一份，每条链合计最多 64 KB，超出后后面的文件不读；提示放在 `RuntimePromptSource.notices`，目前界面上没有展示位置，看不到。不读 `~/.claude/CLAUDE.md`。每个文件是一个独立的上下文来源。具体规则见[目录布局设计](../core-directory-layout.md)第 5 节。不在读文件或编辑文件之后再去发现更深层目录的规则，那属于[渐进式披露](agent-progressive-disclosure.md)。
- 会话属于某个 Space 时（本机的协调 Agent 和本机成员），全局链之后、项目链之前多一条规则 `host/space-instructions`：这个 Space 的指令，文件是 `<主目录>/spaces/<spaceId>/AGENTS.md`。它和别的规则文件是同一种上下文：同一个来源（`context-rules`）、同样的段结构和 `provenance.path`，所以轨迹和上下文面板不用为它另做展示。Host 的 prompt port 收到会话 id，先让 Space 服务重读这个文件（有界读取，读不出来时这一轮和别的规则文件读不出来一样报错），再取内容，用 `withSpaceInstructions` 插进规则列表；空内容或和别的规则重复时不加。服务器成员和外部引擎成员没有这条规则，它们的指令随 Space 信息发过去，见 [Space 与协调 Agent](../多智能体协作/agent-space-V1-03-Space与协调Agent.md) 第 2.1 节。
- Chat 模式只带全局链和 Space 指令，不带项目规则、Skill、工作区事实和脚本说明。
- 每个新 Turn 重新读一次，不监听文件。Turn 中途改了规则，下一个 Turn 生效。

## 补充与临时插槽

补充（supplement）是来源想让模型看到、又不属于对话的文字：路径导航、运行状态、后台任务清单。

- **不改对话。** 补充存成插件事件 `plugin/actspace.context/supplement`，`surface` 固定为 `null`。
- **挂在写入时的对话末尾。** 事件记下当时最后一条对话的位置作为锚点；对话还是空的就挂在最前面。发给模型时渲染成一条 `user` 消息，外面包一层 `<runtime_context owner=… id=…>`，插在锚点之后；锚点后面紧跟工具结果时，挪到这批结果之后，不拆开工具调用和它的结果。
- **文字变了才写新事件。** 文字不变就不写。变了就在当前末尾追加新版本，旧版本留在原处，所以之前的请求前缀不变，provider 缓存还能命中。文字里要自己说明「后出现的为准」。
- **压缩之后重新挂。** 锚点被压缩掉的版本不再出现；每条补充只把最新一版重新挂到末尾。
- **交回空文字等于移除。**

临时插槽是有寿命的补充，由 `engine.insert(owner, id, text, lifetime, turnId)` 写入，owner 必须是已注册的来源：

- `turn`：留到这个 Turn 结束。
- `request`：只给一个 Step。请求 prepare 成功后才算用掉；同一个 Step 的重试仍然带着它，下一个 Step 不带；没发出去的请求不消耗它。步数用尽时的收尾提示用的是这一种。

## 文本登记表和应用步骤

可配置的默认文本按条目登记到 `context.texts`，上下文文件（插件包 `context/` 下的 Markdown）对条目追加或覆盖。条目 id 的分类和写法、文件格式、`base`、常驻上限见 [V3-02](../自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)，这里只写引擎怎么用它。

**谁登记什么。**

- 系统提示段：`prompt` 包的 contributor 交回内容时带上条目 id（`system/<段 id>`，例如 `system/core/identity`），变量一起带上，例如会话记录段的路径、脚本段的「有没有自带 Python」。全局规则文件（`system/host/user-instructions`、`system/host/shared-user-instructions`）由 `prompt` 包登记，默认文本是磁盘上文件当前的内容。
- 工具说明和参数说明：`tool-runtime` 在工具登记时自动登记 `tool/<工具名>/description` 和 `tool/<工具名>/params/<参数名>`，工具插件不用改。工具停用后条目随之撤销。
- 辅助提示词和写进对话的固定文本（`prompt/…`、`message/…`）：各自的包登记，并把原来写死的常量改成向登记表取。引擎自己的转换模板（`message/conversion/…`）也是这样，在 `toLlmInput` 转换时按 id 取。
- 「上下文文件」插件（`context-files`，Harness 里）把各个包的 `context/` 一次整批交给登记表（`registerBundles`），卸载时撤回。登记表按 `harness.yml` 里包的顺序合并：默认文本 → 一个覆盖 → 各包追加依次接在后面，每条之间空一行。

**应用步骤放在哪。** `ContextEngine` 组装的最后一步：所有来源和补充都更新完之后、内容冻结之前（`apply-texts.ts` 的 `applyContextTexts`）。不放进来源，因为来源的缓存存的是应用前的内容；也不放进 `toLlmInput`，因为 Context 面板、估算和请求记录读的是组装好的内容，要和实际发给模型的一致。

**这一步做的事。**

1. 每个系统提示段，有条目 id 的向登记表取最终文本，换掉正文。正文是对象且有 `content` 字段的只换 `content`；带 `<标签>…</标签>` 外壳的字符串只换标签里面的正文，标签本身由代码加，不变。换了文本的段，来源记录里多一项 `contextTexts: [{bundle, mode}]`，Context 面板靠它标出是哪个包改的。
2. 最终文本为空的系统提示段（覆盖成空）不发给模型，这一段直接去掉。
3. 没有条目 id 的段，例如自写插件自己写的段，原样放过。
4. 每个启用的包如果有自己的 `context/system.md`，作为独立的一段加在系统提示词最后，段 id 是 `system/bundle/<包名>`，owner 记 `actspace.context-system`，多个包按 `harness.yml` 的顺序排。
5. 每个工具：说明换成 `tool/<名>/description` 的最终文本，`inputSchema` 里每个带 `description` 的属性（嵌套的用点连接，数组元素沿用父路径）换成对应的 `params/…` 最终文本。工具的名字、参数结构和类型不动。登记表里没有这个工具的条目时（例如这一步已经冻结的定义对应的插件已经卸载），保留冻结时的原文。
6. Context 面板用来源记录标明修改来自哪个包。工具的说明和参数说明被改过时，工具定义上多一项 `provenance.contextTexts`（同一个包同一种改法只记一次），`toLlmInput` 发给模型前去掉，请求记录里的工具清单保留。Skill 目录被改过时，在目录来源上记 `contextTexts`（合计）和 `contextTextsBySkill[Skill id]`（每个 Skill 各自的），只认来源是 `package:<包名>` 的 Skill，随用户消息追加的 Skill 正文不动。

**不变的部分。**

- 工具登记时的定义和它的摘要（`definitionDigest`）不变，权限和执行校验仍用它；引擎只改发给模型的那一份说明文字。
- 登记表里没有的条目，`get` 报错而不是悄悄用默认值：生产环境里每段发给模型的文本都要登记，漏登记会在测试里抓出来。库函数没传登记表时（单元测试、离线工具）用自己的默认文本。引擎没有拿到登记表时，这一步整个跳过，请求逐字节不变。
- 没有上下文文件时，应用步骤得到的就是默认文本，发出的请求和没有这一步时逐字节相同。
- [请求记录](../agent-plugin-runtime/agent-spec-request-record.md)保留组装后的提示段、实际准备的工具和请求摘要元数据。记录不含完整出站消息，不能保证重放钩子或适配器改写后的每个字节。
- 每个 Step 都重新组装。登记表在内存里算好最终文本，`get` 是同步查表，工作量只和这一个条目的长度有关。一个 Turn 内使用同一份已激活的前缀，避免中途换版。
- [文本登记](../../../packages/context/context-texts/src/hub.ts)共用 Host 的 `ContextTextHub`，Host 和每个 Harness 各持独立句柄。Harness 只看到 Host 和自己的默认条目以及自己的最新文件批次。Host 句柄读主 Harness 视图。主会话、子智能体、侧边对话和工程师会话按各自归属取值。

## 从 Context 到 LlmInput

`toLlmInput` 只做转换：不写 Session，不调来源，不压缩，不把管理状态塞进消息。

- 系统提示词 = 各段按序号拼接 + 模型事实。
- 消息逐条转换，补充按锚点插入。保留角色和工具批次关系，文本产物转成[可读路径](../tool-system/agent-tool-output-references.md)。思考签名的可重放范围见[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)第 15 节。
- **用户图片**：Agent 模式在现有转换过程中按附件 ID 去重，最多为最近 10 张用户图片向 Host 查询本会话的原件。校验通过后，在图片前附一条供脚本读取的路径说明。查询失败或媒体类型不符时只给出不可用提示。未查询的图片和没有本地路径的有效图片仍按原方式发送。Chat、Plan 和工具图片不追加原件路径。
- **受管截图**：[工具图片筛选](../../../packages/context/context-engine/src/tool-images.ts)仅针对 `imageHistory`。每条可见工具流从同会话最近 12 条捕获候选与本 Step 的显式回看中，匹配当前有效对话里仍存在的记录。回看解析成功先占一个名额。再从新到旧扫描近期截图，重复帧只显示一次，但仍占近期名额，不再向前补足。读取失败的帧不占名额。`computer_use` 最多 3 张。解析失败给文字，未选中的截图略去。普通图片不套用这条上限。摘要请求另见[压缩输入](agent-context-compaction.md)。
- 工具 = `content.tools`（说明文字已经过文本应用步骤）。

**主循环派发前的硬容量检查**：每次准备后按实际消息、工具和选项重新计算。输入估算已达到窗口，或输入估算加请求明确预留的 `maxTokens` 后超过窗口，就释放未派发调用并尝试[一次超限压缩恢复](agent-context-compaction.md)。没有成功替换或重建后仍然超限时，报 `Context exceeds model capacity`。窗口无效或未知时跳过。这里的预留与 SDK 最终给出的默认输出预算分开。

**重试会重新组装。** 每次换新的 `requestId`，重新组装、转换并校验容量。钩子仍能改写消息和工具，路由与模型只接受首次选择。主循环沿用首次注册和已准备的适配器绑定，见[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)第 13 节。

## 每个 Step 的顺序

1. **取 Context。** 还没有实例就完整组装；已有实例就对齐（reconcile）到已落盘的 Journal 位置。两种都要先组装，文本应用是组装的最后一步。
2. **准备和派发**：每次运行 `agent/request`，首次改投才按新目标重新组装。准备调用、检查容量、记录模型与窗口、绑定请求插槽、写请求记录并做检查点，最后进入 `llm/stream`。
3. **收尾**：主回复和工具批次结束后写 `step/end`，做检查点并发布 `context-updated`。用当前引擎清单、实耗和本步工具结果判断自动压缩。压缩成功或期间 Journal 序号变化，都要再做检查点并发布。

两条约束：

- **先落盘，再前进。** Context 只前进到已经落盘的 Journal 位置，要求对齐到还没落盘的位置会报错。对齐过程中来源写了补充事件，也要先 checkpoint 再对外发布。不落盘的临时会话不受此限。
- **工具结果逐条观察。** 每条工具结果写进 Journal 后交给 `context.assembly` 上登记的观察者，披露靠它登记路径。

## 已信任的对话视图

对话会越来越长，所以引擎不在每次请求时复制或序列化整段对话。

- **只有日志交出的视图算已信任。** `SessionJournal.surface` 交出的视图在事件入日志时已校验并深度冻结，由日志包登记；登记函数不从包入口导出。`fromView` / `fromEvents` 用任意输入构造的视图不算。
- **同一份对话只有一个视图对象。** 对话没变，连续读到的是同一个对象。
- **已信任视图直接引用。** 引擎不复制、不重新检查它；只包了一层的对象（如来源交回的 `{ conversation: 视图 }`）保留里面的视图，其余部分照常检查、复制、冻结。来源交回的其他内容一律检查。
- **用版本号判断变没变。** 已信任视图的版本号是 `替换代数:条数:最后一条的最大事件序号`。对话只能经日志追加或替换，版本号相同内容就相同。对话来源的 `cacheKey` 和实例的内容摘要都用它。不是已信任视图时退回整份 JSON 比较。
- **不能原地修改。** 想换一份对话，只能交出日志的视图，或者交出一个新的普通对象（走检查路径）。
- **`toLlmInput` 浅冻结。** 对话已检查时，引擎只冻结自己新建的消息外壳，里面引用的是已冻结的节点；对话没经过检查时，整份消息照旧检查、复制、冻结。Provider adapter 只能读消息，不能改。
- 请求记录（系统提示词、工具和一份小快照）仍然整份检查并算摘要；它们不含对话。

不做：把类型全改成深度只读；增量组装或消息缓存。

## 给界面的投影

- 引擎的 `getProjection(sessionId, logicalAgentScopeId, basis)` 返回只读投影。无在线实例时仍可折叠已有日志，但依赖实例的预览和全文可能不可用。
- 读取不组装、不调来源、不写 Journal、不消耗插槽、不触发压缩，也不启动 Run。
- 按条读全文（`readEntry`）要带 `contextRevision` 和 `instanceGeneration`，对不上就报 `Context revision stale; reload the panel.`。
- 界面只展示主 Agent 的 Context。面板各块分别读哪个来源、分页与体积上限见 [front-Context面板规范](../frontend/front-Context面板规范.md) §6。

## 事件与兼容

- 引擎拥有两种插件事件：`plugin/actspace.context/supplement`（补充与插槽）和 `plugin/actspace.context/state`（披露状态）。两者的 Codec 都是 required，并且校验 `surface` 必须为 `null`。
- owner 固定是 `actspace.context`。来源、披露、压缩已经拆成各自的包，但事件仍由引擎包拥有，旧会话才能照常解码。新增的 Context 事件也放在 `plugin/<owner>/…` 下并注册 Codec。
- Codec 和行为分开加载：Host 在恢复 Session 之前加载 Codec，停用行为插件不影响读历史。required 事件缺 Codec 时的访问状态见 [Session 格式 v1](../agent-plugin-runtime/agent-spec-session-format-v1.md)。
- 没有这两种事件的旧会话按默认值处理：没有补充，周期为 0，路径表为空。
