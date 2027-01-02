# 本地模型目录与使用费用设计

## 目标

每次请求都要能解释费用来源。先看服务商报告的有效金额，再按当次价格和用量估算，证据不足时显示未知。基础目录随包交付，桌面本机 Host 在后台补充新条目，断网可用随包目录和上次成功的缓存。

- `pi-ai-stream.ts` 与 `legacy-proxy-wire-engine.ts` 共用[费用计算器](../../../packages/llm/llm-service/src/usage-cost.ts)。SDK 默认估算不能当作账单。
- 会话投影见 `packages/core/runtime/src/projection/durable-session.ts`。跨会话统计通过 `usage.getActivity` 读取[服务查询](../../../packages/stats/stats-read-model/src/usage-activity-query.ts)，详见[统计存储与查询](../core-data-storage-design.md)。活动行只计模型请求。
- 参考价只乘一次连接倍率。模型手填价直接用于估算。

## 桌面端自动同步

- 本机 Host 启动时读主目录的 `cache/model-catalog.json`。缺少缓存或距上次成功已满 24 小时的来源会在后台刷新，启动不等待网络。运行期间按来源计时，失败的来源 15 分钟后重试。停止 Host 时取消下载和计时器。模拟模式、独立服务器和一次性 CLI 不发起这项同步。
- 只向 models.dev 和 OpenRouter 的公共 HTTPS 地址发送无凭据的 GET，不上传设置、模型列表或 API Key。每个来源超时 30 秒，解压后上限 32 MiB。一个来源失败时仍采用另一个的有效结果。缓存损坏时回退到随包数据并重新拉取，写入失败时保留现有目录。
- 用生成脚本的归一化和合并规则，按来源、服务商、模型 ID 追加新条目。只缓存新增部分与检查时间。升级后随包数据优先，本机缓存和上游改价都不能替换已锁定条目。主目录里名为 `model-catalog/` 的全量缓存目录是历史版本留下的，不读取。
- 目录更新与设置写入串行发布，复用 models 变更通知，不修改设置版本。设置页、可用模型列表和后续请求共用新快照，已经准备的请求和重试继续使用原值。新模型不会自动安装或启用。连接的「获取可用模型」仍只做连接探测。

## 所有权

- `packages/util/shared`：JSON-safe 目录、价格和 IPC 契约，以及生成的静态模型数据；不放网络、文件系统或 Electron 代码。
- `packages/llm/llm-service`：规范化计费用量和纯费用计算；不读取用户目录，不负责刷新。
- 桌面和 CLI 使用的 Agent Host 按实际选中的连接和模型准备价格快照。连接重载后，新请求使用新配置，已准备的请求及其重试沿用原快照。
- 准备请求时独立记录 `modelIdentity`。包含提供商、连接编号和安装键。自定义中转以连接编号区分提供商，模型键的兼容前缀不能用来判断实际服务。未定价或中断的请求仍可按连接筛选。无配置价时，非默认倍率随身份保存到 `pricingMultiplier`，重试沿用原倍率。
- Journal：保存当次请求实际使用的价格依据；目录变化只能影响后续请求。
- Renderer：使用统计仅消费投影和请求价格快照，不加载价目目录；只格式化单价与金额，不重算历史总费用。

## 目录契约

契约在 `packages/util/shared/src/model-catalog.ts`，生成数据在 `packages/util/shared/src/generated/model-catalog.generated.ts`，只通过独立的 `@actspace/shared/model-catalog-data` 入口消费，避免 renderer 因导入 shared 根入口而打包整份目录。`packages/util/shared/src/test/model-catalog-entry-boundary.test.ts` 核对这一条：除 `./model-catalog-data` 外，`package.json` 里每个公开入口都不能加载生成的目录。

字段以契约文件为准，读代码不容易看出的几条：

- 未知的 `schemaVersion` 拒绝加载并回退。
- 保留原始来源和精确模型身份（`source`、`sourceProviderId`、`apiModel`），不能只按显示名称匹配。
- `generatedAt` 是最近一次内容有变化的生成时间，不是价格生效时间。
- 单价是每百万 token 的输入、输出、缓存读写价；缺失为 null，推理已包含于输出。
- 检测到阶梯或非 token 收费时把 `unsupportedBilling` 标为 true，不保存也不计算阶梯详情。
- 上下文、最大输出等能力数据不覆盖用户的模型配置。

来源归一化规则：

1. [models.dev API](https://models.dev/api.json) 的 token 价格单位为 USD/百万；[OpenRouter API](https://openrouter.ai/api/v1/models) 的 token 单价转换为 USD/百万。保留来源字段，验证有限非负数。
2. 缺失、负数、动态路由哨兵价格为 null；来源明确给出的零价格保留零，不能把 null 补成零。
3. 仅生成 ActSpace 支持的服务商及 OpenRouter 模型；外部目录出现新服务商不自动启用新适配器。过滤表覆盖连接预设支持的官方端点。
4. 目录按来源、服务商和 API 模型 ID 分条存价。运行时匹配的优先级见下一节，同名条目的隔离只在目录存储层成立。
5. 模型安装键、实际 API 模型和连接端点应分别核对。不能从兼容前缀推断 Kimi / Moonshot 区域或代理的实际结算价格。
6. 价格与能力的优先级见下一节「模型有效值」。源码中标注「示意」的内置价格不作为可靠依据。
7. 能力数据不覆盖用户修改和协议兼容选项；对话框的模型选择器不随本规则改动。

## 模型有效值

价格与能力统一按四层数据算，没有连接级的计费模式开关。页面见[设置页规范](../frontend/front-设置页规范.md)。

每个模型字段（显示名称、上下文、最大输出、输入类型、思考档位、价格）的有效值按下面的顺序取第一个有值的，并记录来源（`EffectiveModel.sources`）：

1. **用户修改**：`settings.models.overrides[modelKey]`，对所有模型都一样。「恢复目录值」就是删掉这一项。
2. **服务商数据**：连接 `/models` 返回的富字段，存在 `definitions[key].providerFacts`；内置模型的 `MODEL_REGISTRY` / `deepseek-model-facts` 也算这一层。中转站自带的字段优先于目录。
3. **模型目录**用 `overrides.canonical` 指定的可定位条目，未命中时按实际 API 模型匹配。下面说明哪些匹配会参与定价。
4. **未知**：上下文、价格为空，思考为 `null`（不发思考参数）。

[匹配器](../../../packages/util/shared/src/model-catalog-match.ts)先找原 ID，再尝试去掉路径前缀和 `:tag` 后缀、忽略大小写并统一点号和连字符。两种均算精确匹配。同一轮候选中优先选模板的 `catalogProvider`，其次是其他非 OpenRouter 来源，最后是 OpenRouter。跨商同名项因此可能进入价格快照。去掉日期、四位数字、`latest` 或 `preview` 后缀才匹配上的只是近似项，[解析器](../../../packages/util/shared/src/model-layers.ts)不会直接取它的值。手动添加面板会把近似项预填到 `canonical` 草稿，可取消，提交成功才保存。

**待确认的产品要求**：原先的要求是只用同一服务商和区域的价格，并由用户主动接受近似项。匹配和预填的实际范围更宽。排查估算差异时要核对实际连接、匹配来源、用户覆盖和请求快照，不能把同名模型的参考价当成该连接的账单。

- 设置页和 Host 都通过 `effectiveModelDefinitions` 调用 `resolveEffectiveModel`。Host 使用 `definition.effective.rates` 和来源生成价格快照，保留未知的缓存读写单价。`definition.pricing` 只用于兼容展示。
- 目录没有思考档位数据，思考档位由 `model-thinking-profiles.ts` 按模型 id 规则匹配；`thinkingToCapabilities` 把档位映射回 `ModelCapabilities`。
- 推理速度只适用于 OpenAI Chat Completions 和 Responses。按模型安装键取 `overrides.fast`、服务商 `supported_service_tiers` 里的 `priority` 或 `fast` 声明、已知 GPT 型号提示，来源记在 `effective.speed.source`。未知型号不推断，允许中转用户手动声明。只有支持 Fast 的模型才暴露 `capabilities.defaultSpeed`。只有用户设置 `overrides.defaultSpeed = "fast"` 才会把 Fast 设为模型默认值。
- 速度表示请求偏好。中转可能忽略参数或改变服务档位，费用估算沿用模型单价，不根据请求偏好推算附加费。
- **价格 = 参考价 × 连接倍率**。参考价是服务商数据或目录价；倍率只在这里乘一次（`ratesScaled: true`）。用户在模型上手填的价格（USD / 百万 token）就是最终价，不乘倍率。
- 价格为空时请求保留缺价原因。使用统计可依据下文规则补估。

## DeepSeek 固定高峰估算

按用户确认的产品策略，官方 `api.deepseek.com` 端点使用固定高峰 USD 估算，不按每日峰谷时段切换。官方模型档案集中在 `packages/util/shared/src/deepseek-model-facts.ts`，由设置页、模型定义与请求价格解析共同消费。

| 官方模型 / 请求时间（北京时间） | 输入未命中 | 输出 | 缓存读取（USD/百万 token） |
|---|---:|---:|---:|
| `deepseek-flash` 与 Flash 的两个别名 | 0.30 | 1.20 | 0.006 |
| 两个别名在 2026-09-10 12:00 之前发出的请求 | 0.44 | 1.32 | 0.014 |

依据 [DeepSeek 官方价格](https://api-docs.deepseek.com/quick_start/pricing/) 和 [V4.1 公告](https://api-docs.deepseek.com/zh-cn/news/news260910)，核验于 2026-09-10。缓存写入单价保持 null；图片按返回的输入 token 计价，不另收一次图片费用。官方实际空闲时段价格为高峰一半，估算不是实际账单。

`model-pricing.ts` 保存 source=deepseek-official、strategy=fixed-peak；连接倍率只应用一次。可选模型和目录里没有 Pro，配置里对它的引用归一到 Flash。只有 Flash 价目的生效时间影响费率，目录重新生成不会覆盖官方档案。只匹配明确官方端点；同名 OpenRouter 或自定义端点不套用直连价格。每次请求冻结价格快照，已保存的历史费用不重算。

## 费用与来源契约

`LlmUsage.source` 只表示 token 来源，费用来源写在可选的 `costProvenance` 里，两者不共用一个字段。没有 `costProvenance` 的 Journal 可继续读取。

`costProvenance` 包含 `basis`（provider-reported / estimated / unknown）、`reason` 和可空的 `pricingSnapshot`。快照只保存所用模型的身份、币种、归一化单价、倍率和来源，不保存整份目录、凭据或请求正文。

- 只有响应协议中可验证的实际费用字段才允许标记 provider-reported。官方 OpenRouter 端点的 Chat Completions / Responses 经公共 OpenAI SDK 读取原始 usage.cost，保留有限非负 USD 金额（包括 0），优先于估算。`PiAiAdapter` 在请求前选择对应 wire backend；官方 OpenRouter 请求在兼容 backend 读取实际费用，代理仍使用 request-scoped fetch。其他端点不能仅凭 providerId 或 SDK cost 冒充实际扣款。没有可验证实际金额时继续估算。
- 本地估算统一由纯计算器负责，不读取 SDK 默认零费用。SDK 如需数值型 cost 配置可保留兼容占位，但不能作为账单事实。
- 输入先统一为未缓存输入、缓存读取、缓存写入等互斥计费桶；不同协议的 input 是否包含 cache 必须在引擎映射层处理。缓存命中率分母使用总输入，不叠加已经包含的缓存。
- Anthropic 缓存写入分 5 分钟和 1 小时两档，单价分别为基础输入价的 1.25 倍和 2 倍。`LlmUsage.cacheWrite1hTokens`（可选，可空）记录 `cache_creation.ephemeral_1h_input_tokens`，是 `cacheWriteTokens` 的子集；计价时 `cacheWriteTokens - cacheWrite1hTokens` 用 `rates.cacheWrite`，1 小时部分用 `cacheWrite1hRate(rates)`（基础输入价 × 2，输入价缺失则未知）。没有该字段的记录全部按 5 分钟价计。
- 推理 token 若已包含于输出，不重复收费。只有协议明确提供独立计费桶及对应价格时才单独计算。
- 严格计价时，任意实际发生的计费桶缺少单价，或计费桶无法可靠拆分，整次估算为未知；零 token 的缺价桶不阻止其他桶计价。
- 缺 usage、取消或失败请求也保留记录；有可靠已消耗用量即可估算，没有则未知，不能根据请求失败推断费用为零。
- 显式免费与未知分开。自定义代理可能匹配到参考价，在没有有效实付金额、可用参考价或手填价时费用才保持未知。
- 清空手填单价后回到参考价与倍率规则。Host 将已合并的有效费率作为 `configured` 传入[价格解析](../../../packages/util/shared/src/model-pricing.ts)。除 DeepSeek 固定高峰等专门规则外，服务商数据和目录参考价也可能得到 `source: "configured"`。仅看这个标记不能断定用户手填过价格。需要另查当时的生效字段来源。
- 每个请求使用最终模型身份，覆盖按 reasoning effort 改写的模型、子 Agent、重试；请求开始后不受目录更新影响。

### 协议字段存在性与 SDK 适配

Token 的已知性按字段保存：没有 usage、空对象、缺失字段和无效的负数/非数值均为 `null`；供应商明确返回的有限非负数（包括 `0`）才是用量事实。部分响应只能推进已经报告的字段，后续部分帧不清空早先事实。成功、失败和取消使用同一规则，缺输入或输出时不生成整次费用估算。SDK 预填的零计数和零费用均不能充当响应事实。

固定依赖 `@earendil-works/pi-ai@1.5.0`，通过版本化 pnpm patch，在 Chat Completions、Responses 和 Anthropic 原始 usage 边界附带 `actspaceWireUsage.version = 1` 的字段存在性元数据；普通 SDK 消费者的数值契约不变。适配层只读取这份元数据，再归一化互斥缓存桶。缺少兼容元数据时保守返回未知。补丁升级须重新通过真实 SDK/SSE 的缺失、部分、显式零、非零、缓存、非法值、失败和取消测试，以及离线 frozen-lockfile 全新安装验证；不能直接改 node_modules 或只测试模拟的 SDK 对象。

没有这份元数据的历史 Journal 不保留原始字段存在性，不能猜测其中零计数的真实性，也不自动重写；请求次数仍按实际请求生命周期累计，不以 token 是否为零或未知决定是否计数。

## 历史费用与币种

[原始费用投影](../../../packages/util/shared/src/usage-cost.ts)保留带来源的有效金额，包括明确的零。负数、非有限值、未知来源标记、无币种或不支持的币种都不能直接记账。旧记录缺 `costProvenance` 时，保留有效非零金额并标记 `historicalUnverified`，不能把零值当成免费。

使用统计为主请求和辅助请求共用[补估逻辑](../../../packages/stats/stats-read-model/src/usage-estimate.ts)。只有缺少有效金额、模型明确、输入输出完整且有正用量时才补估。判断顺序如下。

1. 使用当次价格快照，已应用的倍率不再乘。遇到阶梯或其他复杂规则只算基础 Token 费，缺失的缓存读或普通写入单价按输入价估算，保留已有的零单价。1 小时写入仍从写入总数中扣出，按输入价两倍计一次。
2. 无快照时按实际 API 模型匹配随包目录，沿用目录的精确及日期等近似匹配。带次版本的 GPT 型号可再尝试相同主版本和同一档位，如 `gpt-6.3-astra` 参考 `gpt-6-astra`。快照的 `referenceModel` 单列参考 ID，不能改变实际模型或提供商归属。
3. 无匹配且有安装身份与费用来源记录时，以随包 models.dev 支持文本、无复杂计费规则、输入输出单价均为正的条目为样本，每个计费桶独立取正单价中位数，标为低置信估算。中位数每个统计进程只计算一次。目录价和中位数按记录的倍率换算一次，缺倍率按 1，不读取当前配置或其他连接的历史费用。无法可靠估算的旧记录继续显示未知。

补估结果只进入可重建的统计索引，`basis` 为 `estimated`。v21 重建旧索引，同一行同时提供明细金额、汇总金额和估算次数。已保存的有效费用、Journal、设置和对话轮尾的原始计量不变。以后重建时，缺价记录的估算可能随随包目录变化。

请求保留结算金额、币种和 `pricingSnapshot`。Host 生成价格快照时把配置里的 CNY 费率转成 USD。历史或外部记录仍可能带 CNY 金额或原币快照。统计活动将 USD 直接计入，将 CNY 按 `7.2 CNY = 1 USD` 折算后计入。默认统计窗口不取决于首次打开统计页的时间，`global-usage-reset.json` 不参与统计。缺价不丢请求或 Token。

桌面总额通常显示两位小数，单次请求三位，明细四位。正数小于最小单位时显示上界。悬浮卡按相同汇率展示历史 CNY 单价及分项，区分服务商返回、估算与未验证的历史金额。

没有任何已知金额且存在请求时显示「费用未知」；有部分金额时仍显示已知金额，缺少定价的请求数并入统计页下方的统一注脚；仅统计已有 token 用量但没有定价的请求，`running` 与没有 token 的失败请求不计入。没有请求时显示空状态。工具本身没有计费事实，不计入未知模型费用请求数。

辅助模型的真实 dispatch 必须独立计入请求、Token 与费用，覆盖图像识别、标题生成、上下文压缩和自动审核。图像识别与自动审核绑定实际父工具的 Run/Turn/Step/call；标题仅归属 Session，压缩归属 Session 并可关联实际 Turn，不能为后台任务虚构 Run。主 Step 与辅助请求各自消费自己的终结用量，禁止将辅助 Token 叠加到主 Step 后重复聚合。每次 attempt 使用 Prepared request 的实际唯一 requestId、路由与模型，logicalRequestId 仅关联同一逻辑请求。

辅助请求开始事实持久化后才派发，结束事实持久化后才返回；业务解析在计量结束之后，格式不合法也可能已经产生费用。失败、取消和未终结均保留真实的部分或未知用量，显式零保留。自动审核的并发检查仅忽略本次审核自身、完整身份一致的计量事实，其他并发事件仍使快照失效。辅助事实不得生成对话气泡或进入 Context。

会话和全局统计保留辅助请求的请求数、Token 和费用。标题和压缩不增加 Run 数，轮尾仅聚合属于实际 Run 的用量。明细、汇总与降级路径应保持相同口径。缺少辅助事实的 Journal 不能按工具或标题次数补算。详见[图片分析工具](../tool-system/agent-image-inspection-tool.md)和[用量口径](agent-token-usage-and-context-state.md)。

## 目录生成规则

`pnpm models:generate`（`scripts/generate-model-catalog.mjs`）把公共数据源的新结果合并进仓库里已有的目录，不整份重写。合并是纯函数 `mergeModelCatalog`（`packages/util/shared/src/model-catalog-merge.ts`），生成脚本只负责读写文件和联网。

目录条目由 `source + sourceProviderId + apiModel` 唯一标识。同名模型在不同服务商下各自保留价格，运行时选价见「模型有效值」。

| 情况 | 处理 |
| --- | --- |
| 已有条目 | 整条锁定：价格、上下文、显示名称等都不随上游变化 |
| 上游新出现的条目 | 新增 |
| 已有条目在上游消失 | 保留，不删除；引用它的会话和配置仍能查到价格 |
| 改价清单里的条目 | 用清单里的价格覆盖，每次生成都重新应用 |

- **改价清单**：`packages/util/shared/src/model-catalog-overrides.ts`，每行写服务商（`source` + `sourceProviderId`）、模型、四个单价（USD / 百万 token，缺失写 `null`）、价格来源链接和核对日期。需要改已有模型的价格时只改这里，不手改生成文件。清单指向目录里不存在的模型时生成失败，避免留下过期条目。测试会核对生成文件与清单一致。清单里的行删掉后，价格停留在最后一次覆盖的值，不会回到上游价格（已有条目锁定）。
- **报告**：每次生成在终端打印新增、保留、上游价格变了但被锁定、上游已下架、清单覆盖的条数；被锁定的价格变化逐条列出（服务商、模型、旧价 → 上游新价），维护者据此决定要不要写进改价清单。
- **离线模式**：`pnpm models:generate --offline` 不联网，只重新应用改价清单并重写文件，用于单独改价。
- **文件格式**：生成文件一行一个模型，diff 能直接看出加了哪些模型、改了哪些价格。内容没有变化时不重写文件，`generatedAt` 和 `contentHash` 保持不变。
- **新增服务商**：把 models.dev 的服务商 id 加进 `CATALOG_PROVIDERS`（`model-catalog-normalize.ts`），运行 `pnpm models:generate`；结果应只多出这个服务商的条目，以及其他服务商上游新出的模型，不会改动已有价格或删除模型。

目录只覆盖部分模型。核算前对照连接与参考价来源，尤其注意跨商、跨区和中转。缺价时保留用量与其他统计，离线也可读取本地目录。

## 取舍与范围

启动和每次请求都只读取本地快照。后台同步实现在 `packages/host/agent-host/src/catalog-sync.ts`，公共目录只能补充缺少的模型。不新增账单同步、余额、预算、图表库、货币转换服务或全局语言设置。

外部依赖仅为已核验的两个公共 HTTPS API，无新账号/API key/MCP/CLI 要求。费用真实性的最终验收需要现有可用 Provider；离线自动化只能证明计价逻辑，不能证明供应商实际扣款。

## 实现入口

目录归一化和端点匹配在 `packages/util/shared/src/model-catalog-normalize.ts`、`model-pricing.ts`；费用计算器在 `packages/llm/llm-service/src/usage-cost.ts`；目录合并和改价清单在 `model-catalog-merge.ts`、`model-catalog-overrides.ts`。统计的投影、游标、重建与降级预算见[统计存储与查询](../core-data-storage-design.md)第 15、16 节，重建只触及派生数据。
