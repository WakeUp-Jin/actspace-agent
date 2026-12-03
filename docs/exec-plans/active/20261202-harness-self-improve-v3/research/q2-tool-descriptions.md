# Q2 工具说明从登记到发给模型的路径（只读调查）

结论先行：`definitionDigest` 在整个仓库里只被"携带和记录"，没有任何地方拿它和 description 比对；
引擎只改发给模型的 description / inputSchema 里的 description，不会触发校验错误。请求记录存的是最终发出的清单。
唯一要认真对待的是：工具覆盖的位置会影响 prompt cache（见第 5 节）和远程「手」的说明来源（见 2.2）。

## 1. 登记与进入请求的路径

**1.1 登记是全局的（每个 Harness 一份注册表），不是每会话。**
- 工具插件在自己的 `apply` 里调 `runtime.register(...)`，例如 `packages/fs/tool-fs-read/src/plugin.ts:26,41`；自写插件走 `registerTool`，`packages/harness-evolution/plugin-sdk/src/tool.ts:104-132`。
- 注册表是 `ToolRegistry`，`ToolRuntime` 里 `new ToolRegistry()`（`packages/core/tool-runtime/src/runtime.ts:18`），由 `tools.runtime` 服务提供（`plugin.ts:9-12`）。
- 登记时 `normalizeToolDefinition` 把整份定义冻结并算摘要：`definition.ts:57` `sha256(canonicalJson(normalized))`，`58` 返回带 `definitionDigest` 的冻结对象。`ToolRegistry.register` 在 `registry.ts:57` 调它。`canonicalJson` 在 `definition.ts:61-66`（键排序）。
- manifest 里 `display.scope: "session"` 只是"会话级工具"的界面标签（例 `fs/tool-fs-read/src/manifest.ts:7`、`browser/tool-browser/src/manifest.ts:4`），注册仍发生在 Harness 加载插件时，不是会话创建时。
- 会话只做"作用域绑定"：主 Agent `bindAgentScope`（`core/runtime/src/harness/agent-factory-plugin.ts:242-245`）和子智能体（同文件 211）按名字白名单过滤，不登记也不拷贝定义。

**1.2 工具清单怎么进 agent-loop**
- 每个 Step 开头 `step.tools = this.toolDefinitions(mode)`（`core/agent-loop/src/loop.ts:175`，预算总结步为 `[]`）。
- `toolDefinitions`（`loop.ts:379-389`）：`registry.listDefinitions()`（`registry.ts:92-96`，按名字排序、受 `visible()` 过滤）→ 子智能体取全部，其余按 `allowedAgentModeTools(mode, …)`（`core/agent/src/agent-mode-policy.ts:17-26`，按 `definition.modes` 过滤，Chat/Plan/Agent 三种；`custom.*` 工具只在 agent 模式）→ 作用域令牌、`allowedToolNames` 再过滤 → 映射成 `LlmToolDefinition`（`{name, definitionVersion, definitionDigest, description, inputSchema}`，类型 `llm/llm-service/src/message.ts:25-31`）。**这里就是"定义 → 发给模型形态"的唯一转换点**，description 与 digest 都原样取自登记时的冻结定义。
- `step.tools` 作为 `candidate.tools`（`loop.ts:310`）→ `contextInput` 的 `resolve` 里放进 `content.tools`（`loop.ts:364`）。

**1.3 引擎怎么把 tools 传到请求**
- `ContextEngine.#assemble`（`context/context-engine/src/engine.ts:55-72`）：`resolve` 得到 base → `sources.apply`（`registry.ts:30-79`，按 order 逐源 `get`）→ `freezeContextView`。
- `context-tools` 源（`context/context-tools/src/source.ts:5`，order 50，`fields:["tools"]`）只是 `write({tools: context.content.tools})`，原样回写；它的 `cacheKey` 是 `JSON.stringify(context.content.tools)`（装配缓存，不是模型缓存）。
- `toLlmInput`（`engine.ts:121-150`）：`tools: contextValue(context.content.tools)`（148）。没有任何地方改 tools 内容。
- 回到 loop：`llmInput.tools` 交给 `agent/request` 钩子，钩子可整体换 `tools`（`loop.ts:316-317`，类型 `agent-loop/src/hooks.ts:30-45`）→ `const tools = budgetSummary ? [] : plan.tools ?? llmInput.tools`（`loop.ts:327`）→ `llm.prepareAsync({... tools ...})`（`loop.ts:330`）→ `llm-service/src/service.ts:41,71` 的 `cloneTools` 只复制 inputSchema（`135-137`）→ 各适配器把 `description` / `inputSchema` 转成线上格式（`llm-pi-ai/src/pi-ai-stream.ts:180`，`legacy-proxy-wire-engine.ts:257-259`）。

**1.4 没有会话时能不能列全部工具**
- 能：`harness.tools.registry.listDefinitions()` 不依赖会话。已有先例：Hand 服务 `hand/hand-service/src/service.ts:267-275,328`（`#describe`/`#definition`/`#allowed`）直接读它；插件管理、`agent-form.ts:75`、`subagent/src/tools.ts:38` 也读。
- 但"列出"只包含**已加载**插件的工具：
  - 默认关闭的工具（浏览器、英语学习等，`defaultEnabled:false`，`core/runtime/src/plugin-catalog.ts:189-196`）没开启时插件不 `apply`，注册表里没有它们，tool-runtime 的自动登记碰不到。开启并重启后才有。
  - 子智能体用的工具、Chat 模式的工具都在同一张注册表里，只是按 `modes`/白名单在 `loop.ts:382-386` 过滤，所以"全部"能列到。例外：`visible()` 返回 false 的自写工具不在 `listDefinitions()` 里（`registry.ts:13,92-95`；只有 plugin-sdk 传 `visible`，`tool.ts:128`），`capture()` 仍能取到。
  - 每个工具插件的服务对象带 `definitions: TOOL_DEFINITIONS`（如 `tool-fs-read/src/plugin.ts:28`），但只在插件加载后存在。清单里默认关闭插件的静态工具名只有 `manifest.contributions.tools`（名字，没有说明文字）。
- 远程「手」代理工具是动态登记/注销的（`hand/tool-remote-hand/src/sync.ts:95-125`，名字带服务器前缀），服务器掉线条目会消失。

## 2. definitionDigest 使用方（逐个）

grep 范围：`packages`、`apps` 下非测试、非 dist 的 `.ts/.tsx`。**没有任何一处 `===` 比较 `definitionDigest` 与定义内容。**

| 位置 | 它拿 digest 做什么 |
|---|---|
| `tool-runtime/src/definition.ts:33,57-58` | 算：整份定义（含 description、inputSchema）的 sha256。 |
| `agent-loop/src/loop.ts:388` | 原样塞进发给 llm 的 `LlmToolDefinition`；`llm-service/src/message.ts:28` 只是类型。 |
| `tool-runtime/src/prepared-execution.ts:161` | 构造时从 `registration.definition` 取，存成员。 |
| 同 `:187-191` | 作为 `tools/pre-execute` 钩子载荷字段（`hooks.ts:10`）。只传给钩子，没人比对。 |
| 同 `:249` | 写 `tool-workflow/run-start` 事实（`shared/src/runtime-v2/core-events.ts:56`），用于记录"这次调用用的是哪一份注册"。 |
| 同 `:420,635,658` + `tool-runtime/src/result.ts:15` | 写进 `ToolExecutionResult`（记录用）。 |
| 同 `:497,530` + `permission/types.ts:105` | 填进 `OnceApproval`；校验只看 `consumedAt` 和 `expiresAt`（`prepared-execution.ts:553-555`），不看 digest。 |
| 同 `:420` + `shared/src/runtime-v2/permission.ts:100` | 填进 `ApprovalRequest`（审批卡数据）。 |
| `session-journal/src/core-codecs.ts:263` | `permission/asked` 事件编解码：只检查字段是非空 id 字符串，不比对。 |
| `agent-loop/src/loop.ts:537` | 范围被拒绝时的占位结果 `"scope-rejected"`。 |
| `core/runtime/src/harness/evolution-approval.ts:28` | 插件修改审批卡用常量 `"plugin-edit-v1"`，跟登记无关。 |
| `core/runtime/src/projection/durable-session.ts:112` | 从日志重建结果时写占位 `"journal"`。 |
| `hand/hand-service/src/service.ts:257,387` | 失败结果占位 `"hand"`。 |
| `hand/tool-remote-hand/src/execute.ts:67` | **自己算的另一个 digest**：`sha256(canonical(tool))`，`tool` 是服务器给的 `HandToolDescriptor`，填进远程调用的审批卡；与本机 `definitionDigest` 无关。 |

**2.2 若引擎只改发给模型的 description，哪里会出错？**
- 权限/执行校验：不会。执行用的是 `registry.capture(name)` 取到的登记定义（`registry.ts:80-86`；`prepared-execution.ts:184` 用 `registration.definition.inputSchema` 校验参数），与发给模型的文字无关。
- 审批卡 / OnceApproval / `permission/asked`：不会。digest 是登记时的值，原样记录，无比对。
- 请求记录：不会出错，但内容跟随最终文本（见第 4 节）。`request/tools` 的 digest 是 `JSON.stringify(input.tools)` 的 sha256（`context-engine/src/request-snapshot.ts:13,24`），描述一变这条记录会重写一次，这是期望行为。
- 远程「手」：不会因 digest 出错，但有两个语义点。①Hand 服务把服务器本机 `listDefinitions()` 的登记文本发给桌面端（`service.ts:328,361-365`），服务器上的覆盖**不会**传过去；②桌面端的代理工具说明是 `proxyDescription`（`tool-remote-hand/src/descriptor.ts:21-24`）拼出的"在哪运行 + 服务器文本"，由 tool-runtime 登记，会成为桌面端 `context.texts` 里的 `tool/<带前缀的名字>/description` 条目，随服务器上下线增删。
- `hand-service` 的 `#describe` digest（`service.ts:331`）是 descriptor 列表的 hash，用来通知桌面端"工具清单变了"；只要引擎不改登记定义，它不受影响。反过来：**如果有人在 tool-runtime 登记层改 description，这个 digest 会变，远程「手」会重新同步**（`tool-remote-hand/src/descriptor.ts:39-41` 的 `proxySignature` 同理）。所以改写不能放在登记层。
- 缓存键：不是 definitionDigest。见第 5 节。

## 3. 参数说明的位置与形态

- 参数说明就是 `inputSchema.properties.<名字>.description`。真实形态（`tool-fs-read/src/plugin.ts:75,81-82`）：
  - 简单参数：`{ type:"string", description, minLength }`。
  - 嵌套 object + 数组：`present` 的 `files` 是 `{ type:"array", description, minItems, maxItems, items: { type:"object", properties:{ path:{…description}, description:{…description} }, required } }`。所以点连接路径要覆盖 `properties` 与 `items` 两种下探（建议数组用 `files[].path` 或约定 `files.path`，这个约定要在设计里定）。
  - `subagent/src/tools.ts:30-37` 参数说明引用常量 `AGENT_PARAMETERS.*`。
  - 工具级 `description` 是 `ToolDefinition.description`（`definition.ts:25`），与 schema 分开。
- anyOf/oneOf：**仓库里没有任何工具 schema 用它**（grep `anyOf|oneOf` 只命中注释和无关代码；`tool-document/src/plugin.ts:58` 注释写明校验器没有 oneOf）。远程「手」代理和自写插件的 schema 是外来的，可能出现，遍历函数要对未识别的关键字保守处理（保留不动）。
- 现成遍历函数：**没有通用的"遍历 schema 收集/替换 description"函数。** 只有两处私有遍历（不导出）：`argument-validator.ts:34-46 applyDefaults`、`49-` `validateSchema`，下探规则是 `properties[key]`、`items`、`additionalProperties`（对象形态）。`index.ts:5` 虽然 `export *`，但这些是模块内函数。新写一个遍历要自己做，建议放 tool-runtime（登记时枚举）和一个纯函数"按 id→文本替换副本"（引擎用），两者共用同一套路径规则，并带一个往返测试。
- 替换必须返回新对象：登记定义被 `deepFreeze`（`definition.ts:68-74`），`cloneTools` 也冻结（`service.ts:135-137`）。

## 4. 请求记录存哪一份

- 存**最终发出的**。`requestRecords(converted.context, { ...prepared.request, sessionId }, …)`（`loop.ts:339`）；`input.tools` 取自 `prepared.request.tools`（即经 `agent/request` 钩子和 `prepareAsync` 之后的最终清单），写成 `request/tools`（`request-snapshot.ts:24,13`；写事件在 `loop.ts:395`，仅当 digest 与日志最近一条不同）。
- 里面的 `description` 是发出的文本，同时带着未变的 `definitionDigest`（登记摘要）；所以记录里同一个 `definitionDigest` 可对应不同 `description`——需要在记录读取方（`shared/src/request-record.ts`、`context-estimate.ts:110-114 describeRequestTools` 只用 name/pluginId，`stats-read-model/src/context-history-projection.ts:171-172` 数"工具清单变化"次数）确认没人假设二者一一对应；grep 未发现这种假设。
- 上下文面板的估算：静态条目走 `describeContextContent`（`content-manifest.ts:11`，读 `context.content.tools`）。所以若改写发生在引擎的 `toLlmInput` 里而不是 `context.content.tools`，面板的 token 估算会比实际发出的少/多一点；改在 `#assemble` 末尾则面板、投影（`projection.ts:29`）、请求都一致。

## 5. prompt cache

- Anthropic 通道：`applyAnthropicPromptCache`（`llm-pi-ai/src/anthropic-cache.ts:10-55`）在 system 末块（`18-21`）、**最后一个工具**（`24-29`）、最后一条 user 消息（`31-53`）上放 `cache_control`；是否启用由 `cacheRetention` 决定（`anthropic-cache.ts:6`；loop 设置在 `loop.ts:312`：Chat `"long"`，其余 `"short"`）。
- 线上顺序是 tools → system → messages，所以**任一工具的任一字符变化都会让 tools 断点、system 断点、消息断点全部失效一次**。pi-ai 路径把 `sessionId` 和 `cacheRetention` 交给 pi-ai（`pi-ai-stream.ts:102`），具体怎么用 sessionId 作缓存键在第三方库内，未读。
- 工具顺序稳定（`registry.ts:95` 按名字排序），所以只要最终文本不随请求变化，缓存就稳定。**要求：应用后的文本必须是"只在上下文文件变化时才变"的纯函数，不能带每请求变化的内容（时间、计数）。**
- `context-tools` 源的 `cacheKey`（`source.ts:5`）是装配缓存（`registry.ts:47-61`），不是模型缓存。若把改写放进这个源的 `get`，它的 key 只看登记文本，覆盖变化时会命中旧缓存而不更新——**不要放在 `context-tools` 源里，除非把文本版本号加进 cacheKey**。
- 变化时机：设计要求上下文文件"空闲后重新加载"（V3-02 第 8.3 节），所以通常只在会话空闲时发生一次缓存失效；不会在一个 Turn 中途变。

## 6. 建议的改写位置和理由

**位置：`ContextEngine.#assemble` 末尾（`engine.ts:55-72`，`sources.apply` 之后、`freezeContextView` 之前），对 `context.content.tools` 和 `system.sections` 统一做一次"按 id 取最终文本并换上"的步骤。** 实现为引擎选项里一个注入的函数（例如 `ContextEngineOptions.applyTexts?`，由 agent-factory 用 `context.texts` 服务填，创建点 `agent-factory-plugin.ts:213,250` 的 `createContextEngine`），context-engine 不直接依赖 tool-runtime/context-texts（`context-engine` 当前只依赖 llm-service、shared 等，`package.json`）。

理由：
1. 工具定义和 `definitionDigest` 不动，执行、审批、记录、「手」同步全部不受影响（第 2 节：没有比对点）。
2. 改在 `context.content.tools` 上，`describeContextContent`、`projection`、`toLlmInput` 看到同一份，面板估算与请求一致；`requestRecords` 取的是最终发出的，天然满足"记录里存最终文本"。
3. 不进 `context-tools` 源，避开它的 `cacheKey` 陈旧问题（第 5 节）；也不放 `loop.ts:toolDefinitions`（那里没有引擎的"来源只能追加"约束，且每个 Step 都要重算，和系统提示段分两处实现）。
4. `agent/request` 钩子在它之后（`loop.ts:316`），钩子还能再改，记录仍是最终的。
5. 子智能体、侧边对话、Chat 模式、Harness 工程师会话都走同一个 `ContextEngine`（子智能体走 `agent-factory-plugin.ts:213`），一处覆盖所有会话，符合设计"应用在全局生效"。
6. 遍历写成纯函数：输入登记的 `{description, inputSchema}` 和 id→文本映射，返回新对象（深拷贝，不改冻结的登记对象）；登记侧（tool-runtime）用同一函数里的"枚举路径"部分，保证 id 规则一致。

## 7. 没查清的

- tool-runtime 是 Harness 级服务；`context.texts` 被设计成"全局插件"。Harness 重载时 tool-runtime 重建、重新登记，`context.texts` 要能容忍同一 id 反复登记（同文本幂等、文本变了更新默认值）；两者生命周期怎么对齐、tool-runtime 能否 `injects` 一个全局服务，未读 composition 层确认。
- 默认关闭、未加载的插件：登记时机根本不发生，所以"包括默认关闭的工具"在 `harness_inspect` 里要么只列已加载的，要么需要别的静态来源（例如从各插件 `TOOL_DEFINITIONS` 导出）。设计要明确选哪个。
- 嵌套参数的 id 约定（数组 items 下探写 `files.path` 还是 `files[].path`，参数名本身含点怎么办）设计里只写了"点连接"。
- `anyOf`/`oneOf`/`$ref` 在远程「手」和自写插件 schema 里的出现情况没有数据，只确认内置工具不用。
- pi-ai 内部怎么用 `sessionId` 做缓存键（OpenAI 路径的 prompt_cache_key 等）在第三方库，没读。
- `agent/request` 钩子的现有使用方是否会基于旧 description 换 tools，没逐个查（`grep` 钩子注册方）。
- 根目录 AGENTS.md 要求的 `docs/REPO_COLLAB_GUIDE.md`、`docs/ARCHITECTURE.md` 未精读（本任务只读调查，只读了 AGENTS.md 和 V3-02 第 2、4、8 节）。
