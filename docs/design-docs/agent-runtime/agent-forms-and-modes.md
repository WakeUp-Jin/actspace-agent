# Agent 形态与三种工作模式

> 代码已接入。实机验证过三种模式的切换、Chat 的搜索与生图、Plan 的只读探索与 Todo、重启与 fork 后模式保留；没有实机验证的有：无工作区会话切到 Plan / Agent 时选目录、子任务运行期间切换模式、深色窄窗口与忙碌禁用状态、已有授权在切换前后的对照。

## 1. 已确认的产品方向

1. 不同插件组合形成不同的 Agent 形态；插件决定工具、上下文、行为与生命周期，形态不能仅实现成工具名单或提示词标签。
2. 当前只定义一种形态，其他形态没有产品需求，不设计、不提供选择入口。
3. 当前形态支持 `chat`、`plan`、`agent` 三种模式。
4. Chat 固定提供 `web` 与 `generate_image` 两个模型工具；DeepSeek 深度搜索开关开启时多一个 `deep_search`（见[深度搜索与文档解析](../tool-system/agent-deep-search-and-document-parsing.md)）。`web` 保留现有 `search/open` 操作，不额外暴露 `web_search`、`web_fetch`。
5. 设计与计划经用户审核后已授权实施。

本文取代早期讨论稿中 Chat / Workspace / Minimal 多形态的建议。本文是当前规范。

## 2. 本稿建议审核的决定

以下 D1–D5 已随执行计划得到用户实施授权。

| 编号 | 建议 | 理由 |
|---|---|---|
| D1 | 唯一内建形态沿用 `actspace.main`，新建会话默认 `agent` | 避免引入没有用户需求的新名称；保留默认开发工作流 |
| D2 | Plan 采用第 5 节的显式白名单，允许文件探索、Web、图片分析、只读 Explore 和 Todo；不允许 Shell、写文件、生图和 Browser | 形成硬边界，同时保留规划需要的探索与会话进度能力 |
| D3 | 仅在会话静止时切换模式；运行中需先停止并等待任务收束 | 不让 UI 标签与正在执行的能力不一致 |
| D4 | Chat 沿用当前上下文、附件及压缩策略；切换不删除既有历史 | 保持已有 Chat 行为，但明确它不是历史信息隔离机制 |
| D5 | 旧 preset 通过兼容读取映射到唯一形态与初始模式，不重写历史 Header/Journal | 保留 provenance，降低迁移风险 |

## 3. 四个独立维度

| 概念 | 职责 | 生命周期 |
|---|---|---|
| Host Profile / Bundle | 启动共享服务、准入插件代码与 Host 能力 | Runtime 启停；当前有 headless、desktop、host 三种 Profile |
| Agent 形态 | 定义插件组合、配置、依赖、支持模式与默认模式 | Session 保存形态身份；每个 Run 固定自己的 Harness 组合 |
| Agent 模式 | 选择同一组合内的当前行为、上下文贡献及能力范围 | Session 内持久化，可在安全边界切换 |
| 权限策略 | 对具体调用的路径、资源、审批与沙箱做校验 | 沿用 `default/full-access` 和已有 Grant 生命周期 |

形态定义可被多个 Agent 实例复用；每个实例的插件状态、订阅与清理由自己的 AgentScope 持有。Session 保存恢复信息，不持久化内存插件实例。

`full-access` 不能扩大模式工具集合，已有 Session Grant 也不能使 Chat 调用文件工具。模式不替代权限系统。

## 4. 真正的插件组合与生命周期

```text
Host Profile / Bundle：共享 Journal、存储、调度、Host ports 和插件准入
    ↓
Harness：本次 Run 使用的 Loop、LLM、Tools、Prompt 与策略
    ↓
actspace.main 形态定义：版本、插件成员、依赖、配置、支持模式
    ↓
AgentScope：逐项激活成员的 Agent 行为并持有 disposer
    ↓
模式策略 → Prompt / Context 与模型工具定义
    ↓
Tool Runtime 门禁 → 权限 / 审批 / 沙箱 → 工具执行
    ↓
Journal → Projection → Desktop / Headless
```

### 4.1 共享服务与 Agent 行为

Session 与存储服务由 Host 持有；LLM、工具注册表、Prompt 与 Loop 随 Harness 独立装配。每次 Run 从所选 Harness 创建 AgentScope，绑定工具贡献、上下文与监听，结束后释放实例；同一 Session 不持有长寿命 Loop。

形态成员不再手写：`@actspace/agent` 的 `defineMainAgentForm(members)` 只负责校验（成员 id 唯一、版本 ≥ 1、每个成员至少一个工具、同一工具不能被两个成员认领），`@actspace/runtime` 的 `main-agent-form.ts` 从插件目录（`PLUGIN_CATALOG`）里 `loaders` 含 `harness` 且 manifest `contributions.tools` 非空的条目推导成员（id = `pluginId`，version = 主版本号且至少为 1，required 取自 manifest 的 `required`）。Prompt、Compaction 等不贡献工具的插件不再是成员；Browser、外部 Subagent 后端等 `required: false` 的条目缺席时跳过而不报错。Host 把算好的形态通过 `actspace.host.agent.agentForm` 交给 Harness 内的 `agent-factory`，Harness bundle 本身不 import 插件目录。基础 Loop、Inbox、Session 仍复用现有领域服务。形态清单引用已有插件/entry 身份，不把字符串标签冒充独立插件。

工具名称来自已选插件的贡献，再由模式门禁收紧。未选插件不得给当前 Agent 注册 prompt、监听器或工具贡献。新增插件只要 manifest 声明了 `contributions.tools` 就进入形态；新增工具默认不进入任何模式——`ToolDefinition.modes` 是必填字段，工具只对它声明的模式可见，`core/agent` 不再维护任何工具名清单。

### 4.2 生命周期约束

- 激活前检查 required 成员、依赖和 Host 能力；缺失必需成员则失败，可选成员缺失记录在 composition snapshot 中。
- 按依赖顺序激活，成功后才发布可运行 Agent。半途失败逆序清理已成功成员。
- 释放前停止 Loop，处理关联后台执行、审批与子 Agent，然后清理订阅和插件状态；一个 Agent 的释放不能卸载其他 Agent 使用的共享服务。
- 恢复时从 Session 解析形态与模式，重建实例，不恢复过期的内存状态。
- 模式切换更新插件消费的策略快照，不改变插件成员，不重启整个 Runtime。
- Session provenance 保存创建时形态及 Host 装载证据；Run 记录本次 Harness 的身份、revision 和固定产物摘要。下一 Run 可以使用新启用组合，不要求恢复 Session 创建时的整棵插件树。未知形态/模式、缺失 required codec 或 Harness 恢复失败仍阻断执行。

第一版只实现这一个静态内建组合与其 Agent 激活契约，不做第三方形态市场、动态安装、热重载或整套工具包物理拆分。

## 5. 模式能力规范

| 模式 | 目标 | 允许的工具贡献 |
|---|---|---|
| Chat | 对话、网络查询与生图 | 固定 `web`、`generate_image`；深度搜索开关开启时多一个 `deep_search` |
| Plan（建议） | 探索、分析并产出可执行计划 | `read_file`、`list_directory`、`grep`、`glob`、`web_search`、`web_fetch`、`inspect_image`、`agent`、`agent_fork`、`send_message`、`list_subagent_models`、`todo_read`、`todo_write`、`task_list`、`task_output`、`task_stop`，另按各自开关提供 `deep_search`、`read_document` |
| Agent（建议） | 在权限允许范围内执行任务 | 当前 Core Tools 除 `web` 的工具；现有 Todo、后台任务工具、子智能体工具与已装载 Browser 工具 |

上表是当前各工具插件在自己的 `ToolDefinition.modes` 里声明的结果，不是 `core/agent` 里的常量：`web` 声明 `["chat"]`、`generate_image` 声明 `["chat", "agent"]`、`deep_search` 声明 `["chat", "plan", "agent"]`、`read_document` 声明 `["plan", "agent"]`（二者只按设置开关和模式列出，调用时检查 DeepSeek 连接）、文件探索/Web 查询/图片分析/Todo/后台任务/内部 Subagent 工具声明 `["plan", "agent"]`、文件修改/`bash`/`present`/Browser/外部 Subagent 后端/`harness_inspect`/`plugin_edit_start`/`plugin_edit_submit`/`plugin_edit_discard` 声明 `["agent"]`。自写插件（pluginId 以 `custom.` 开头）的工具只在 Agent 模式可见：SDK 的 `defineTool` 默认 `modes` 是 `["agent"]`，`allowedAgentModeTools` 再按 `custom.` 前缀兜底一次，其它模式里不管它自己声明什么都不可见。实际可见集合仍与 Profile 已注册集合取交集。新增工具必须声明 `modes`（`normalizeToolDefinition` 拒绝缺失或未知值），`packages/core/runtime/src/harness/default-harness.test.ts` 对三种模式的实际集合做快照断言，改动 modes 要同步改那里。

Plan 的限制不依赖 `read-only` 标记推断：禁用 Shell 工具 `bash`；禁用文件修改、Browser 和生图。允许 Todo 是有意允许写入会话规划状态，不表示允许修改工作区；允许后台任务工具是为了管理后台子智能体，Plan 下没有后台 Bash 来源。计划正文作为回复持久化；本版不增加计划文件写入例外。

Plan 下创建的子智能体只拿到 Plan 允许的工具（`explore` 预设再收窄到四个只读工具），不能借委派扩权，见[子智能体运行规范](../collaboration/agent-subagent-runtime.md)「能力与权限」。Chat 不允许 Subagent、Skills、Todo、图片分析或任何文件工具。

Chat 生图可产生费用和 Session Artifact，因此不是“完全只读”。缺少搜索/图片服务配置时保留这两个 schema，返回现有明确配置错误，不回退到文件或 Shell 工具。Profile 缺少这两个必需注册本身则不能进入 Chat。

### 5.1 统一工具门禁

有效工具集合为：Host 已注册能力 ∩ 形态成员贡献 ∩ 工具自声明的模式 ∩ Agent scope/委派上限。

同一份不可变策略快照供 Request Assembly 与 Tool Runtime 使用，至少包含 Session/Agent 身份、形态版本、模式和策略修订号。Runtime 从可信 AgentScope 绑定取得策略，不能相信模型参数或 renderer 自报的 allowed tools。

现有 AgentLoop 在 `runTools` 中拒绝不可见调用，应保留。进一步在 Tool Runtime 的执行准入以及真正进入 body 前检查 scope 策略；直接调用 `executeBatch`、排队调用、审批恢复也不能绕过。缺失/未知策略、未知模式或未知组合 fail closed。权限审批仅在模式门禁通过后发生，模式拒绝不弹审批升级能力。

同进程插件代码仍属于可信代码；这些门禁不构成恶意插件的进程沙箱。

## 6. 模式状态与切换

建议增加独立 `agent/mode-set` Journal 事实，包含模式、修订号、来源与时间；不复用 `permission/mode-set`。Session snapshot、列表摘要与 checkpoint 都投影当前 `agentMode`。每轮的 `turn/start` 及 request 审计记录实际生效模式/修订号。

模式变更和新运行接纳在同一个 Session 串行边界内进行：

1. 检查不存在活动 Run、未决审批、未收束子 Agent、后台 Shell 或待处理 Inbox 工作。存在时返回 `SESSION_BUSY`，模式不变；用户先使用已有停止/任务清理入口。
2. 校验目标模式、组合与 Host 必需能力；预构建策略，不做工具执行。
3. 追加模式事件并等待 durability barrier；成功前不向 UI 宣告切换完成、不接纳新 Run。
4. 发布新策略/投影。失败则阻止继续运行，按已持久化 Journal 恢复；不能让内存和落盘状态各自继续。

切换相同模式幂等。带过期修订号的请求返回冲突并刷新状态，不覆盖其他窗口的新状态。新 Run 固定使用接纳时模式，后续步骤不得暗中恢复为 `agent`。原有逐轮 `mode` 参数作为兼容入口：仅在相同串行边界内转为模式变更后再接纳运行。

重启恢复最近有效模式；fork 使用 fork 截断位置的有效模式和形态，而非父会话最新 UI 值。切换模式保持 Session ID、消息、附件与形态身份，不创建/归档替代会话。

## 7. 上下文、附件与界面

Host 按提交时的模式校验结构化文件引用。Chat 拒绝新增工作区引用，Agent 和 Plan 按会话工作区验证每个文件。只有旧投影缺少 `agentMode` 时才回退到 `agentForm`。切换模式不重写历史消息中的引用。此处的引用与用户主动上传的附件分开处理。

Chat 复用当前 Chat prompt：不主动读取/注入工作区 AGENTS、cwd/Git、Skills catalog/正文；保留用户指令、用户附件和会话历史。模式过滤必须发生在工作区 source 读取之前，不能只过滤最后渲染的文本。

从 Agent/Plan 切到 Chat 后，先前工具结果、用户消息及摘要仍在会话历史中。因此“Chat 不新增工作区上下文”不等于“Chat 看不到历史项目内容”；需要独立对话时新建会话。此限制需在用户说明中明确，不静默清空或改写历史。

Plan/Agent 保持工作区上下文和现有 Skills 机制，但 Skill 文字不能扩大工具权限。Chat 下不消费 selected Skills；切换不删除草稿或附件，发送前按目标模式的既有附件规则校验，不支持的附件要求用户移除或换模式，不能静默丢弃。

以 Chat 模式提交时，Host 把用户主动附加的 TXT、Markdown、JSON 和 CSV 按 UTF-8 解码，正文随文件名和媒体类型进入消息，原文件仍可从会话读取。单个文本文件最多 1 MiB，去掉开头的 UTF-8 BOM 后保留换行，按 JavaScript 字符串长度计算，每条消息合计最多 256,000。PNG、JPEG、WebP 和 GIF 保留为图片引用。提交前若发现编码错误、二进制内容、格式不支持或超限，拒绝整条消息，桌面端保留草稿并在移除问题附件后重新判断提示。已经发送的消息不追溯改写。

Chat 继续消费已有 `chatCompactionTriggerRatio` 设置，按当前模式判断，不再按旧 preset 判断；模式切换不自动触发一次压缩。动态模式事实由 Context runtime 来源写成独立的 Context supplement，不进对话 Surface，也不改写 `user/message`；旧会话里用户消息末尾的 runtime-context 块照常读取，renderer/transcript 隐藏；同一模式稳定输入仍应保持 prompt 前缀稳定，跨模式切换不承诺相同前缀。

Desktop Composer 统一展示 Chat / Plan / Agent 模式菜单；删除形态切换导致新建并归档空会话的路径。活动会话禁用切换并提示先停止。新建入口可以预选模式，但最终创建同一形态；默认新建继续 Agent。

Chat 复用当前开发控件隐藏行为；Plan/Agent 显示工作区与权限控件。隐藏不修改权限值和 Grant。Chat→Plan/Agent 时，没有工作区则提示显式选择，不自动借用 Runtime 启动目录；选择完成后再切换。手动使用终端等 Host UI 不属于模型工具授权，不能把模式承诺描述成整台电脑只读。

## 8. 数据契约与兼容建议

- 新 Session 记录 `agentFormId=actspace.main`、形态版本/组合摘要和 `initialAgentMode`，保留现有 profile provenance。
- 新 API 明确区分 `agentFormId`、`agentMode`、`permissionMode`；旧 `agentForm=chat/agent` 仅作为兼容输入映射到初始模式，退出正式 UI 契约。
- 旧 `actspace.chat` 映射到唯一形态，默认 Chat；它过去 `turn/start.mode=agent` 是内部执行细节，不能用于把旧 Chat 恢复成 Agent。
- 旧 `actspace.main` 或无 preset：初始 Agent；若存在合法的历史 Plan/Agent turn，恢复最后有效模式。新模式事件出现后，以新事件及其后接纳的模式状态为准。
- 未知 preset/形态/版本/模式禁止运行，不回退到全工具。
- 旧 Header/Journal 原位保留。新 Session 的 Header 保存形态成员及摘要；旧会话通过原 preset 兼容映射，未回填或改写旧记录。
- fork 保留旧 provenance 作为来源，新 Session 使用规范字段与截断位置模式；不改变现有附件复制和路径重写契约。
- 增加 codec 和投影版本，清理/重建派生缓存不能丢失模式；禁止依赖 renderer 本地缓存恢复模式。

最脆弱的前提是所有 Agent 调用路径都能绑定可信作用域策略；若仍存在无作用域的生产调用入口，本方案不能声称模式是硬限制，必须在上线前收口。

## 9. 范围、风险和回退

不新增形态选择 UI、配置页、依赖、供应商、进程或数据库；不开展独立的工具包拆分。新增持久状态仅用于组合身份/版本、模式事实及投影；新增 Host 操作仅用于切换模式，由现有 App Service/IPC 持有。维护成本是 codec、恢复、fork 和旧数据 fixture，不能通过第二份配置文件保存模式规避。

不选择“只改 Composer 标签”的最小方案，因为它不能满足插件生命周期、旧 Chat 固定 preset 以及 Runtime 门禁要求。最小完整交付是一个内建组合、三种模式、一条状态链和双层调用校验。

此变更涉及多包和持久化，不能保证旧二进制读取新事件。执行前备份隔离验收数据；回退可撤回代码并恢复对应备份，新格式原数据另存保留。无备份时将受影响会话留在支持新 codec 的版本只读查看，禁止删事件、重写 Header 或强行降级执行。

## 10. 验收不变量

1. 一个内建形态拥有三个模式；模式切换不改 Session ID/组合成员。
2. 未选插件无 Agent 贡献；失败激活和实例释放无状态/订阅泄漏。
3. Chat schema 固定 `web`、`generate_image`，深度搜索开关开启时多一个 `deep_search`；伪造写入、Shell 或委派调用被 Runtime 拒绝。
4. Plan 的允许列表逐项可调用；禁止项在 full-access/已有 Grant 下仍被拒绝。
5. 子 Agent 不能超出父策略；审批和排队不会穿透门禁。
6. 并发切换/发送、持久化失败、忙碌切换均不产生混合模式执行。
7. 重启、fork、旧 Chat/Plan 恢复和删除派生缓存后模式一致。
8. Chat 不新增工作区/Skills 上下文，保留历史的行为有明确说明。
9. 真实 Electron 交互、浅深主题、附件和真实 Provider 验证分别记录，源码/fixture 不替代实机通过。
