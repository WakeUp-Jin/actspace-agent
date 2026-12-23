# Agent 形态与三种工作模式

> 代码已接入。实机验证过三种模式的切换、Chat 的搜索与生图、Plan 的只读探索与 Todo、重启与 fork 后模式保留；没有实机验证的有：无工作区会话切到 Plan / Agent 时选目录、子任务运行期间切换模式、深色窄窗口与忙碌禁用状态、已有授权在切换前后的对照。

## 1. 已确认的产品方向

1. 不同插件组合形成不同的 Agent 形态；插件决定工具、上下文、行为与生命周期，形态不能仅实现成工具名单或提示词标签。
2. 当前只定义一种形态，其他形态没有产品需求，不设计、不提供选择入口。
3. 当前形态支持 `chat`、`plan`、`agent` 三种模式。
4. 默认完整装配下，Chat 提供 `web` 与 `generate_image` 两个模型工具；DeepSeek 深度搜索开关开启时多一个 `deep_search`（见[深度搜索与文档解析](../tool-system/agent-deep-search-and-document-parsing.md)）。`web` 保留现有 `search/open` 操作，不额外暴露 `web_search`、`web_fetch`。
5. 设计与计划经用户审核后已授权实施。

本文取代早期讨论稿中 Chat / Workspace / Minimal 多形态的建议。本文是当前规范。

## 2. 形态与模式的取舍

| 编号 | 约束 | 理由 |
|---|---|---|
| D1 | 唯一内建形态沿用 `actspace.main`，新建会话默认 `agent` | 避免引入没有用户需求的新名称；保留默认开发工作流 |
| D2 | Plan 采用第 5 节的显式白名单，允许文件探索、Web、图片分析、受限的子智能体、Space 协作和 Todo；不允许 Shell、写文件、生图和 Browser | 形成硬边界，同时保留规划需要的探索与会话进度能力 |
| D3 | 仅在会话静止时切换模式；运行中需先停止并等待任务收束 | 不让 UI 标签与正在执行的能力不一致 |
| D4 | Chat 沿用当前上下文、附件及压缩策略；切换不删除既有历史 | 保持已有 Chat 行为，但明确它不是历史信息隔离机制 |
| D5 | 旧 preset 通过兼容读取映射到唯一形态与初始模式，不重写历史 Header/Journal | 保留 provenance，降低迁移风险 |

## 3. 四个独立维度

| 概念 | 职责 | 生命周期 |
|---|---|---|
| Host Profile / Bundle | 启动共享服务、准入插件代码与 Host 能力 | `actspace.headless` 供单次运行，`actspace.host` 供桌面及其他客户端使用的独立服务 |
| Agent 形态 | 定义插件组合、配置、依赖、支持模式与默认模式 | Session 保存形态身份；每个 Run 独立持有一个 Harness 代次的租约，后续 Step 可见原地更新 |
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

[main-agent-form.ts](../../../packages/core/runtime/src/main-agent-form.ts)通过清单的 `isHarnessToolPlugin` 推导形态成员。条目须由 Harness 加载，并声明静态工具或 `dynamicTools: true`（如 `space-remote`）。Host 按禁用列表调整成员，通过 `actspace.host.agent.agentForm` 交给 `agent-factory`。`defineMainAgentForm` 校验成员 ID 唯一、版本至少为 1、静态工具归属不冲突等条件，允许声明动态工具的成员没有静态工具。Loop、Inbox 与 Session 复用领域服务。

工具名称来自已选插件的贡献，再由模式门禁收紧。未选插件不得给当前 Agent 注册 prompt、监听器或工具贡献。新增插件只要 manifest 声明了 `contributions.tools` 就进入形态；新增工具默认不进入任何模式——`ToolDefinition.modes` 是必填字段，工具只对它声明的模式可见，`core/agent` 不再维护任何工具名清单。

### 4.2 生命周期约束

- 激活前检查 required 成员、依赖和 Host 能力；缺失必需成员则失败，可选成员缺失记录在 composition snapshot 中。
- 按依赖顺序激活，成功后才发布可运行 Agent。半途失败逆序清理已成功成员。
- 释放前停止 Loop，处理关联后台执行、审批与子 Agent，然后清理订阅和插件状态；一个 Agent 的释放不能卸载其他 Agent 使用的共享服务。
- 恢复时从 Session 解析形态与模式，重建实例，不恢复过期的内存状态。
- 模式切换更新插件消费的策略快照，不改变插件成员，不重启整个 Runtime。
- Session provenance 保存创建时形态及 Host 装载证据；Run 记录启动时的 Harness 身份、revision 和产物摘要。下一 Run 可以使用新启用组合，不要求恢复 Session 创建时的整棵插件树。未知形态/模式、缺失 required codec 或 Harness 恢复失败仍阻断执行。

第一版只实现这一个静态内建组合与其 Agent 激活契约，不做第三方形态市场、动态安装、热重载或整套工具包物理拆分。

## 5. 模式能力规范

| 模式 | 目标 | 允许的工具贡献 |
|---|---|---|
| Chat | 对话、网络查询与生图 | 默认完整装配下有 `web`、`generate_image`；深度搜索开关开启时多一个 `deep_search` |
| Plan | 探索、分析并产出计划 | 文件探索、Web 查询、图片分析、Todo、任务管理与受限委派。按开关提供深度搜索、文档解析。Space 工具还受会话归属限制 |
| Agent | 在权限允许范围内执行任务 | 可含文件写入、Shell、交付、生图、浏览器和插件编辑（含 `plugin_edit_copy`），不含 Chat 专用 `web` |

能力取决于 `ToolDefinition.modes`、实际装载的工具、功能开关和当前会话。定义必须声明模式。自写工具即使声明其他模式，也只对 Agent 可见。默认装配的代表性断言和条件分支见[默认 Harness 测试](../../../packages/core/runtime/src/harness/default-harness.test.ts)。能看到工具不保证已配置调用所需的连接。

Plan 允许修改规划状态和管理任务，不能运行 Shell、修改工作区、调用浏览器或生图。计划正文随回复保存，不开放写计划文件的例外。

内置 `general` 受父模式与禁用清单约束。`explore` 除基础的四个读取工具外，还可使用父级可见、获准的运行时只读工具。两者都有联络工具，不能借委派扩权。见[子智能体能力与权限](../collaboration/agent-subagent-runtime.md)。Chat 不允许子智能体、Skill、Todo、图片分析或文件工具。

Chat 生图可能产生费用和会话附件。工具已注册但服务配置缺失时，调用可返回配置错误。若当前装配根本没有注册某工具（例如种子关闭生图），模式过滤不会补齐它。切入 Chat 不以这两个工具齐备为前提，也不能回退到文件或 Shell 工具。

### 5.1 统一工具门禁

有效工具集合为：Host 已注册能力 ∩ 形态成员贡献 ∩ 工具自声明的模式 ∩ Agent scope/委派上限。

同一份不可变策略快照供 Request Assembly 与 Tool Runtime 使用，至少包含 Session/Agent 身份、形态版本、模式和策略修订号。Runtime 从可信 AgentScope 绑定取得策略，不能相信模型参数或 renderer 自报的 allowed tools。

现有 AgentLoop 在 `runTools` 中拒绝不可见调用，应保留。进一步在 Tool Runtime 的执行准入以及真正进入 body 前检查 scope 策略；直接调用 `executeBatch`、排队调用、审批恢复也不能绕过。缺失/未知策略、未知模式或未知组合 fail closed。权限审批仅在模式门禁通过后发生，模式拒绝不弹审批升级能力。

同进程插件代码仍属于可信代码；这些门禁不构成恶意插件的进程沙箱。

## 6. 模式状态与切换

会话通过独立事件 `agent/mode-set` 保存 `mode`、`revision`、`changedAt` 与 `source`。工具审批模式另用 `permission/mode-set`。切换不会新建或归档会话。

[会话应用服务](../../../packages/core/agent-service/src/application.ts)在同一会话的调度槽内切换模式。

1. 后台任务、子智能体、活动 Turn 或未结束的委派会阻止切换，返回 `SESSION_BUSY`。传入的预期修订号过期时返回 `AGENT_MODE_CONFLICT`，客户端应刷新。
2. 合法目标为 `chat`、`plan`、`agent`。同模式返回原快照。切到非 Chat 模式需要工作目录，否则返回 `WORKSPACE_REQUIRED`。
3. [模式写入器](../../../packages/core/agent-service/src/session-commands.ts)追加事件并等待 `flush()`。写入或刷新失败会阻断该会话后续模式写入、`submitTask` 和 `rewindAndSubmit`，返回 `AGENT_MODE_RECOVERY_REQUIRED`，直到恢复。

新 Run 使用会话的有效模式。重启按日志恢复，fork 取截断位置的模式，不取父会话此刻的界面状态。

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
3. 默认完整装配下 Chat schema 包含 `web`、`generate_image`，深度搜索开关开启时多一个 `deep_search`；伪造写入、Shell 或委派调用被 Runtime 拒绝。
4. Plan 的允许列表逐项可调用；禁止项在 full-access/已有 Grant 下仍被拒绝。
5. 子 Agent 不能超出父策略；审批和排队不会穿透门禁。
6. 并发切换/发送、持久化失败、忙碌切换均不产生混合模式执行。
7. 重启、fork、旧 Chat/Plan 恢复和删除派生缓存后模式一致。
8. Chat 不新增工作区/Skills 上下文，保留历史的行为有明确说明。
9. 真实 Electron 交互、浅深主题、附件和真实 Provider 验证分别记录，源码/fixture 不替代实机通过。
