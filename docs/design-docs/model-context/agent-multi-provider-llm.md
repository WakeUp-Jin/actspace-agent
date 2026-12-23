# 多供应商 LLM、模型管理与任务模型设计

本文规定模型配置归属、连接隔离、用途和选模。添加、编辑、撤销等操作看[设置页](../frontend/front-设置页规范.md)第 5 节，输入框和会话选择看[Composer 与模型事实](agent-context-model-facts-and-composer.md)。目录字段和计价看[模型目录与费用](agent-model-catalog-and-usage-cost.md)，请求准备、派发、重试和协议差异看[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)。

## 连接、模型和身份

[模板清单](../../../packages/util/shared/src/provider-templates.ts)提供官方服务、聚合服务和一个「自定义中转」入口。聚合服务包括 OpenRouter、OpenCode Go。中转支持 OpenAI Chat Completions、Responses 和 Anthropic Messages。旧的三个按协议拆分的入口已隐藏，只用于解释旧连接。早期只支持 DeepSeek、Kimi 和 OpenRouter 的限制已经结束。

| 对象 | 用途 | 容易混淆的地方 |
|---|---|---|
| 模板 | 给出默认协议、地址、图标、目录来源等 | 同一模板可以有多条连接。官方模板创建的模型也可能是 `source: "custom"` |
| 连接 | 用 `connectionId` 隔离端点、凭据、代理、协议和倍率 | 新连接 ID 是模板加随机后缀。显示名可改，`providerId` 可因兼容而取 `openrouter`，两者都不能作为实际服务身份 |
| 安装 | 在指定连接中按 `apiModel` 查找或生成模型安装键 | 同一 API 名称可装在多个连接上。优先保存安装键，跨连接传裸模型名可能命中另一条连接 |
| 生效定义 | 通过 `effectiveModelDefinitions` 合并定义、服务商事实、目录和用户修改 | 目录里有条目、已安装、已启用、在当前用途可选、Host 能解析是不同条件 |
| 请求 | 在准备阶段解析实际连接并保留 `modelIdentity`、实际模型、能力和计价依据 | 读取历史以当次记录为准，不能用现在的默认项、模型展示名或当前价目替换 |

## Settings 与持久化

[设置插件](../../../packages/settings/settings/src/store.ts)持有 `<主目录>/service-settings.json`。文件外层带修订号和凭据引用，`settings.version` 为 4，模型配置在 `settings.models` 中，初始化 `layersVersion` 为 3。字段所有者见[设置协议](../../../packages/util/shared/src/host-protocol/settings.ts)。

- `connections` 存连接配置，`definitions` 存模型定义，`installed` 关联连接、启用状态和添加时间，`overrides` 按安装键存用户修改，`taskBindings` 存用途和思考设置。
- 桌面使用 `modelConnectionsApi` 调[模型连接服务](../../../packages/llm/llm-service/src/model-connections.ts)。写入走带修订号的服务提交。客户端保存的统计偏好 `activity.usage` 与服务模型配置分开。
- 改动通过服务准备新的选路表，发布后用于后续准备。已经准备的调用保留原连接。真实凭据单独管理，见下文「安全约束」。

## 探测、安装和删除

1. 新建页面先探测草稿，失败留在原页。成功后创建连接，传空模型列表，再到详情选模型。服务的 `create` 接口本身允许带模型。草稿探测不写设置，已有连接的探测可按发起时的修订号更新状态。
2. [探测](../../../packages/llm/llm-service/src/provider-network.ts)只用 GET 获取列表。OpenAI 系列在 API base 后接 `/models`，Anthropic 使用服务根地址下的 `/v1/models`，最多五页。404、405、501 只能证明地址可达，不写 `resolvedAuth`。能读列表也不保证能生成文本、调用工具或命中缓存。
3. 对设置了 `catalogProvider` 的非中转模板，服务商有列表时优先保留能与目录精确匹配的条目，交集为空则保留返回的全部条目。缺列表时有目录来源的模板可退回该来源的目录，否则需手动添加。检查 `listSource` 区分来源。
4. 同一连接重复添加同一模型可以刷新非内置定义的服务商事实，保留用户覆盖。新条目默认启用。后台同步目录不会自动安装。
5. 移除模型会删去安装、覆盖以及非 `builtin` / `curated` 定义，清空所有指向它的用途绑定。该补丁不会同时删除 `taskBindings.thinking`。移除连接还会移除其连接记录和名下各安装，撤去调用 Key 及管理 Key 的引用。保留既有会话与费用事实。
6. [设置合并](../../../packages/llm/llm-service/src/model-settings.ts)对包含 `installed` 的补丁还有一步处理。若合并后 `defaultChat` 为空，会按定义顺序把第一个已启用的安装写回默认项，找不到时为 `null`。它可跨连接，未核实 Key、地址、连接启用状态和用途能力。**待确认**移除默认模型后是否应自动改选，目前撤销条提示用户重新选择。见[技术债](../../exec-plans/tech-debt-tracker.md)。

## 五类用途与实际选路

设置里的用途名和请求路由不一一对应。[Host](../../../packages/host/agent-host/src/node-ports/model-router.ts)只注册 `default`、`utility`、`auto-review` 三条模型路由。探索是子智能体的预设。

| 页面用途 | 服务字段 | 实际行为 |
|---|---|---|
| 会话默认 | `defaultChat` | 主请求可显式选模型。未指定或为 `default` 时用服务默认项。编辑默认 Agent 的模型也能修改此项和 `thinking.chat` |
| 轻量任务 | `utility` | 标题、默认压缩路由优先用此绑定。连接表无法解析时取服务默认项，可能不同于当前会话模型 |
| 自动审批 | `autoReview` | `auto-review` 路由使用专门绑定，解析不到时取服务默认项 |
| 子智能体 | `subagentDefaultModel` | Host 只返回仍在会话候选内的绑定。跟随、分叉和显式选模限制见[子智能体](../collaboration/agent-subagent-runtime.md) |
| 看图 | `vision` | 设置页筛选有图片输入能力的模型，内置 `inspect_image` 当前走默认路由，不能据此认定工具已消费该绑定。详见[图片分析](../tool-system/agent-image-inspection-tool.md) |

[连接表](../../../packages/host/agent-host/src/node-ports/model-connection.ts)只发布已启用、有关联连接、Key 和地址且连接也启用的模型。主路由先查键或连接限定名，传裸 API 名时可匹配默认项或首个同名项。专用路由在准备阶段解析不到绑定才使用服务默认项，实际调用失败不会据此再换一条连接重试。摘要失败保留原对话，见[上下文压缩](../上下文管理引擎设计/agent-context-compaction.md)。

下列检查分别发生在不同入口。

- 用途下拉框筛选已启用的连接，看图再查图片输入能力，不查 Key。`updatePurposes` 对非空安装键校验是否已安装，不能代替能力检查。子智能体不设用途思考档位。其余用途支持存档位，当前能确认会话默认读取 `thinking.chat`，保存其他档位不保证请求已经采用。
- 本机输入框通过 `models.listUsable` 读取会话候选。除发布条件，还要求文本输入和工具能力已声明或验证。`source: "custom"` 且可输入文本时允许工具能力为 `unknown`，不放宽显式不支持。上次探测结果不参与此过滤。手工添加的文本模型是否保留这个例外仍[待确认](../../todo.md)。
- 输入框显示、用途写入和请求解析分别验证。服务默认项无效时，不能把列表里有可选项当成请求已自动改选。

**待确认的轻量任务要求**　原设计限定只列可用模型，缺绑定时跟随当前主会话，避免隐式跨供应商。现在候选过滤较宽，回退的是服务默认项，可能跨连接或跨供应商。见[技术债](../../exec-plans/tech-debt-tracker.md)。

### 首条消息的会话标题

普通会话标题初始为 `null`。Runtime 的[自动命名](../../../packages/core/runtime/src/startup/session-title.ts)监听 `application/run-preparing`，每个会话只允许一个命名任务。Space、委派、侧边对话和 Harness 工程师会话跳过。已有标题（包括手动取名「新会话」）不改，打开历史和重建索引也不触发命名。

- 使用本次有效纯文本或 `composer-task.original.userInput`，去掉首尾空白后最多取 4,000 个字符。不读附件、引用、工具结果或完整历史。纯图片输入等到下次提交有效文本。
- 通过 `utility` 异步请求。结果去引号和多余空白后最多保留 160 个字符。失败、空结果或 30 秒超时时改用输入开头的首行或首句，含省略号最多 48 个字符。
- 写 `session/title-set` 前复查实时标题并刷盘。手动改名会取消后台任务，关闭服务时取消并等待回收。标题的请求与用量按会话记账。

## 服务地址、认证和代理

- 服务接受 HTTPS 和本机回环 HTTP（`localhost`、`127.0.0.1`、`[::1]`）。端点不能带 URL 凭据、查询或片段。按协议提供 API base，不能给所有中转统一拼接 `/v1`。
- Anthropic 支持 `x-api-key`、Bearer 和自动探测。新建连接用 `auto`。尚未确定认证方式时先试 `x-api-key`，只在认证失败（401/403）时再试 Bearer。请求阶段使用已解析的认证方式。连接显式配置的提示缓存优先，未设时的模式规则见[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)第 16 节。是否命中以返回用量为准。
- 代理按连接启用。列表探测、该连接的余额查询和模型请求使用各自的请求级网络配置，不改进程、Electron、浏览器、搜索和应用更新的全局代理。公共目录同步与连接探测分开。
- [代理池](../../../packages/llm/llm-service/src/provider-proxy.ts)接受 HTTP 或 HTTPS 代理，拒绝 URL 用户名和密码。规范化时去掉路径、查询和片段，按规范化地址复用 `undici.ProxyAgent`，释放时关闭。已启用的代理地址在设置页可见，不能当作密钥字段。
- `@actspace/llm-service` 直接依赖 `undici`。Desktop 和 CLI 打包在生产部署后执行 `node scripts/check-provider-proxy-package.mjs <deploy-root>`，沿产物的 Runtime 依赖解析服务并初始化代理池，不发送网络请求。失败阻断打包，真实代理连通性另验。

## 选项与请求

[模型目录与费用](agent-model-catalog-and-usage-cost.md)维护有效能力、`thinking.levels` / `thinking.default`、Fast、价格快照和倍率。页面选择受模型能力限制，服务输入校验和协议实际接受范围需要分开验证。旧 `reasoningConfig` 及「参考已知模型」不再是设置页配置入口。

请求链路统一见[LLM Core Pi](../agent-plugin-runtime/agent-llm-core-pi.md)第 12 至 17 节。自定义 Anthropic Messages 是否改写思考档位，要核对模型是否已知以及传输时的服务商 ID，具体条件见第 17.4 节。具体模型能否使用须另验，协议参考 [Anthropic Effort](https://platform.claude.com/docs/en/build-with-claude/effort)。不要从模型名猜测支持程度，也不能把上下文容量当作单次输出预算。

## 安全约束

- `secrets.json` v2 由服务里的设置插件读写。文件以明文保存，Unix 要求权限 `0600` 且属于当前用户，Windows 不执行这项 Unix 权限检查。客户端可以录入新值，只能回读已配置状态。
- OpenRouter 模型调用 Key 与 Management Key 分字段存储：前者用于模型、目录和连接测试，后者只用于需要 Management Key 的 `/credits` 账户余额请求。
- 加载时检查文件类型、硬链接数、适用的属主与权限，并解析第 2 版结构。检查或解析失败会中止加载。保存前重新检查文件元数据，随后原子替换，不会再次解析磁盘上的旧内容。见[凭据读写](../../../packages/settings/settings/src/secrets.ts)。
- 连接移除先提交新配置与引用，再尽力清理废弃的密钥值。两次文件写入不具备跨文件原子性。清理失败时应检查残留，不能承诺删除动作完成后磁盘已无旧值。
- 探测不发送工作区、会话或工具内容。服务商返回的名称和 ID 只作文本。日志只保留必要的模型、连接标识、脱敏端点、耗时、状态、错误分类和重试信息。禁止记录 Key、认证头、未裁剪的提示词、工具输出和远程响应。

## 旧配置处理

当前服务只接受带用途前缀的 v2 凭据文件。旧桌面密钥、v1 密文和旧配对凭证不会自动导入。升级后需要重新录入密钥、重新配对。遇到格式或权限错误先保留原件并排查原因，不能将读取失败当成空配置写回。详见[安全约束](../../SECURITY.md)和[设置插件](../../../packages/settings/settings/src/secrets.ts)。

## 验证要求

1. 用两条同名模型连接核对改名、同名安装、重启、用途切换和进行中的请求。逐项对照请求实际端点、协议、代理、价格与连接身份，检查没有从默认项混入字段。
2. 分开验证草稿失败、列表缺失、目录回退、手动添加、空连接、重复添加、移除与撤销。覆盖缺 Key、停用连接、未声明和显式不支持工具、过期修订冲突。检查五类绑定、思考设置和历史记录。
3. 验证标题超时、纯图片、手动改名竞争，压缩失败、重试和取消。检查辅助请求的用量与费用，确认后台请求不多计 Run。对应口径见[用量规范](agent-token-usage-and-context-state.md)。
4. 核对 Unix 文件权限、旧密钥拒读、删除后的引用和清理失败。用注入的网络实现验证认证、代理池、超时、余额与错误脱敏，再检查生产产物。真实供应商和代理只用无隐私测试内容另验，分别保留直连、代理、取消和失败证据。
5. 设置页的键盘、焦点、主题、可访问性和候选刷新按[设置页规范](../frontend/front-设置页规范.md)与[前端验收](../../FRONTEND_VERIFICATION.md)执行。静态检查无法证明连通、扣款或界面交互。
