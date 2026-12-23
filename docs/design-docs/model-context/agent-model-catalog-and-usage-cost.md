# 本地模型目录与使用费用设计

## 目标与已有证据

每次请求都要能解释费用来源。先看服务商报告的有效金额，再按当次价格和用量估算，证据不足时显示未知。基础目录随包交付，桌面本机 Host 在后台补充新条目，断网可用随包目录和上次成功的缓存。

现状与约束：

- `pi-ai-stream.ts` 与 `legacy-proxy-wire-engine.ts` 共用[费用计算器](../../../packages/llm/llm-service/src/usage-cost.ts)。SDK 默认估算不能当作账单。
- 会话投影见 `packages/core/runtime/src/projection/durable-session.ts`。跨会话统计通过 `usage.getActivity` 读取[服务查询](../../../packages/stats/stats-read-model/src/usage-activity-query.ts)，详见[统计存储与查询](../core-data-storage-design.md)。活动行只计模型请求。
- 参考价只乘一次连接倍率。模型手填价直接用于估算。

## 参考 pi，明确移植边界

- [pi 生成脚本](https://github.com/earendil-works/pi/blob/main/packages/ai/scripts/generate-models.ts)：提取 models.dev、OpenRouter 等来源，生成随包交付的模型数据。

维护者可以重新生成随包目录。已安装的桌面端独立从同样的两个公共数据源补充新模型，无需等待发版。

## 桌面端自动同步

- 本机 Host 启动时读主目录的 `cache/model-catalog.json`。缺少缓存或距上次成功已满 24 小时的来源会在后台刷新，启动不等待网络。运行期间按来源计时，失败的来源 15 分钟后重试。停止 Host 时取消下载和计时器。模拟模式、独立服务器和一次性 CLI 不发起这项同步。
- 只向 models.dev 和 OpenRouter 的公共 HTTPS 地址发送无凭据的 GET，不上传设置、模型列表或 API Key。每个来源超时 30 秒，解压后上限 32 MiB。一个来源失败时仍采用另一个的有效结果。缓存损坏时回退到随包数据并重新拉取，写入失败时保留现有目录。
- 用生成脚本的归一化和合并规则，按来源、服务商、模型 ID 追加新条目。只缓存新增部分与检查时间。升级后随包数据优先，旧缓存和上游改价都不能替换已锁定条目。2026-11-08 移除的旧版 `model-catalog/` 全量缓存仍不读取。
- 目录更新与设置写入串行发布，复用 models 变更通知，不修改设置版本。设置页、可用模型列表和后续请求共用新快照，已经准备的请求和重试继续使用原值。新模型不会自动安装或启用。连接的「获取可用模型」仍只做连接探测。

## 数据流与所有权

```text
models.dev / OpenRouter public API
                    |
        生成脚本（维护时）或本机 Host（后台）
                    |
        随包目录 + 本机增量缓存
                    v
           Host 解析实际模型与价格
                    |
             请求开始时冻结快照
                    v
            LLM 引擎规范化用量
                    |
              统一费用计算器
                    v
            Journal 原始请求事实
                    |
              Usage 投影 / IPC
                    v
             使用统计页面
```

- `packages/util/shared`：JSON-safe 目录、价格和 IPC 契约，以及生成的静态模型数据；不放网络、文件系统或 Electron 代码。
- `packages/llm/llm-service`：规范化计费用量和纯费用计算；不读取用户目录，不负责刷新。
- 桌面和 CLI 使用的 Agent Host 按实际选中的连接和模型准备价格快照。连接重载后，新请求使用新配置，已准备的请求及其重试沿用原快照。
- 准备请求时独立记录 `modelIdentity`。包含提供商、连接编号和安装键。自定义中转以连接编号区分提供商，模型键的兼容前缀不能用来判断实际服务。未定价或中断的请求仍可按连接筛选，未知费用保持未知。
- Journal：保存当次请求实际使用的价格依据；目录变化只能影响后续请求。
- Renderer：使用统计仅消费投影和请求价格快照，不加载价目目录；只格式化单价与金额，不重算历史总费用。

## 目录契约

新增 `packages/util/shared/src/model-catalog.ts` 定义契约，生成数据放在 `packages/util/shared/src/generated/model-catalog.generated.ts`，通过独立的 `@actspace/shared/model-catalog-data` 公开入口消费，避免 renderer 因导入 shared 根入口而打包整份目录。`packages/util/shared/src/test/model-catalog-entry-boundary.test.ts` 核对这一条：除 `./model-catalog-data` 外，`package.json` 里每个公开入口都不能加载生成的目录。生成脚本为 `scripts/generate-model-catalog.mjs`，不引入新运行时或第三方服务。

| 字段 | 约束 |
| --- | --- |
| schemaVersion | 首版固定为 1；未知版本拒绝加载并回退 |
| source / sourceProviderId / apiModel | 保留原始来源和精确模型身份；不能只按显示名称匹配 |
| 请求 providerId / connectionId / modelKey | 请求快照补充配置身份；区域通过 HTTPS 端点的显式映射识别 |
| fetchedAt / generatedAt / contentHash | 获取、生成时间与内容摘要；`generatedAt` 是最近一次内容有变化的生成时间，不声称是价格生效时间 |
| currency / rates | 币种、每百万 token 的输入、输出、缓存读写单价；缺失为 null，推理已包含于输出 |
| unsupportedBilling | 检测到阶梯或非 token 收费时标记 true，首版不保存或计算阶梯详情 |
| contextWindow / maxOutput / input / reasoning | 来源能力元数据；不覆盖现有用户模型配置 |

来源归一化规则：

1. [models.dev API](https://models.dev/api.json) 的 token 价格单位为 USD/百万；[OpenRouter API](https://openrouter.ai/api/v1/models) 的 token 单价转换为 USD/百万。保留来源字段，验证有限非负数。
2. 缺失、负数、动态路由哨兵价格为 null；来源明确给出的零价格保留零，不能把 null 补成零。
3. 仅生成当前 ActSpace 支持的服务商及 OpenRouter 模型；外部目录出现新服务商不自动启用新适配器。过滤表覆盖现有连接预设支持的官方端点，不受旧 ProviderId 命名空间数量限制。
4. 目录按来源、服务商和 API 模型 ID 分条存价。运行时匹配的优先级见下一节，同名条目的隔离只在目录存储层成立。
5. 模型安装键、实际 API 模型和连接端点应分别核对。不能从兼容前缀推断 Kimi / Moonshot 区域或代理的实际结算价格。
6. 价格与能力的优先级见下一节「模型有效值（2026-10-21）」。DeepSeek 官方端点的固定高峰规则保留；源码中标注“示意”的内置价格不作为可靠依据。
7. 能力数据不覆盖用户修改和协议兼容选项；对话框的模型选择器不随本规则改动。

## 模型有效值（2026-10-21）

> 2026-10-21 改：删掉连接级 `billingMode`（reference / token / manual）和「已乘倍率」开关，价格与能力统一按四层数据模型算。页面见 [设置页规范](../frontend/front-设置页规范.md)。

每个模型字段（显示名称、上下文、最大输出、输入类型、思考档位、价格）的有效值按下面的顺序取第一个有值的，并记录来源（`EffectiveModel.sources`）：

1. **用户修改**：`settings.models.overrides[modelKey]`，对所有模型都一样。「恢复目录值」就是删掉这一项。
2. **服务商数据**：连接 `/models` 返回的富字段，存在 `definitions[key].providerFacts`；内置模型的 `MODEL_REGISTRY` / `deepseek-model-facts` 也算这一层。中转站自带的字段优先于目录（D9）。
3. **模型目录**用 `overrides.canonical` 指定的可定位条目，未命中时按实际 API 模型匹配。下面说明哪些匹配会参与定价。
4. **未知**：上下文、价格为空，思考为 `null`（不发思考参数）。

[匹配器](../../../packages/util/shared/src/model-catalog-match.ts)先找原 ID，再尝试去掉路径前缀和 `:tag` 后缀、忽略大小写并统一点号和连字符。两种均算精确匹配。同一轮候选中优先选模板的 `catalogProvider`，其次是其他非 OpenRouter 来源，最后是 OpenRouter。跨商同名项因此可能进入价格快照。去掉日期、四位数字、`latest` 或 `preview` 后缀才匹配上的只是近似项，[解析器](../../../packages/util/shared/src/model-layers.ts)不会直接取它的值。手动添加面板会把近似项预填到 `canonical` 草稿，可取消，提交成功才保存。

**待确认的产品要求**　原有要求限定同一服务商和区域的价格，并要求用户主动接受近似项。当前匹配和预填范围更宽。排查估算差异时要核对实际连接、匹配来源、用户覆盖和请求快照，不能把同名模型的参考价当成该连接的账单。

- 设置页和 Host 都通过 `effectiveModelDefinitions` 调用 `resolveEffectiveModel`。Host 使用 `definition.effective.rates` 和来源生成价格快照，保留未知的缓存读写单价。`definition.pricing` 只用于兼容展示。
- 目录没有思考档位数据，思考档位由 `model-thinking-profiles.ts` 按模型 id 规则匹配；`thinkingToCapabilities` 把档位映射回 `ModelCapabilities`，对话框不用改。
- 推理速度只适用于 OpenAI Chat Completions 和 Responses。按模型安装键取 `overrides.fast`、服务商 `supported_service_tiers` 里的 Fast 声明、已知 GPT 型号提示，来源记在 `effective.speed.source`。未知型号不推断，允许中转用户手动声明。只有支持 Fast 的模型才暴露 `capabilities.defaultSpeed`。只有用户设置 `overrides.defaultSpeed = "fast"` 才会把 Fast 设为模型默认值。
- 速度表示请求偏好。中转可能忽略参数或改变服务档位，费用估算沿用模型单价，不根据请求偏好推算附加费。
- **价格 = 参考价 × 连接倍率**。参考价是服务商数据或目录价；倍率只在这里乘一次（`ratesScaled: true`）。用户在模型上手填的价格（USD / 百万 token）就是最终价，不乘倍率。
- 价格为空时费用显示未知；不再有「只统计 Token」模式。

## DeepSeek 固定高峰估算

按用户确认的产品策略，官方 `api.deepseek.com` 端点使用固定高峰 USD 估算，不按每日峰谷时段切换。官方模型档案集中在 `packages/util/shared/src/deepseek-model-facts.ts`，由设置页、模型定义与请求价格解析共同消费。

| 官方模型 / 请求时间（北京时间） | 输入未命中 | 输出 | 缓存读取（USD/百万 token） |
|---|---:|---:|---:|
| V4 Flash / Flash Vision，2026-09-10 12:00 前 | 0.44 | 1.32 | 0.014 |
| `deepseek-flash` 与旧 Flash 别名，2026-09-10 12:00 起 | 0.30 | 1.20 | 0.006 |

依据 [DeepSeek 官方价格](https://api-docs.deepseek.com/quick_start/pricing/) 和 [V4.1 公告](https://api-docs.deepseek.com/zh-cn/news/news260910)，核验于 2026-09-10。缓存写入单价保持 null；图片按返回的输入 token 计价，不另收一次图片费用。官方实际空闲时段价格为高峰一半，估算不是实际账单。

`model-pricing.ts` 保存 source=deepseek-official、strategy=fixed-peak；连接倍率只应用一次。Pro 已从可选模型和目录中移除，旧配置引用归一到 Flash，不保留 9 月 14 日定时切换；仅 Flash 价目生效日期影响费率，目录重新生成不会覆盖官方档案。只匹配明确官方端点；同名 OpenRouter 或自定义端点不套用直连价格。每次请求冻结价格快照，已保存的历史费用不重算。

## 费用与来源契约

保持 `LlmUsage.source` 的 token 来源含义，追加可选 `costProvenance`；不再用一个字段同时表示 token 来源与费用来源。旧 Journal 可继续读取。

`costProvenance` 包含：`version: 1`、`basis`（provider-reported / estimated / unknown）、`reason`、`pricingSnapshot`（可空）。快照包含 `providerId`、`connectionId`（可空）、`apiModel`、`modelKey`、`currency`、归一化单价、倍率、unsupportedBilling、source、contentHash、fetchedAt、capturedAt。只保存所用模型，不保存整份目录、凭据或请求正文。

- 只有响应协议中可验证的实际费用字段才允许标记 provider-reported。官方 OpenRouter 端点的 Chat Completions / Responses 经公共 OpenAI SDK 读取原始 usage.cost，保留有限非负 USD 金额（包括 0），优先于估算。当前由 `PiAiAdapter` 在请求前选择对应 wire backend；官方 OpenRouter 请求在兼容 backend 读取实际费用，代理仍使用 request-scoped fetch。其他端点不能仅凭 providerId 或 SDK cost 冒充实际扣款。没有可验证实际金额时继续估算。
- 本地估算统一由纯计算器负责，不读取 SDK 默认零费用。SDK 如需数值型 cost 配置可保留兼容占位，但不能作为账单事实。
- 输入先统一为未缓存输入、缓存读取、缓存写入等互斥计费桶；不同协议的 input 是否包含 cache 必须在引擎映射层处理。缓存命中率分母使用总输入，不叠加已经包含的缓存。
- Anthropic 缓存写入分 5 分钟和 1 小时两档，单价分别为基础输入价的 1.25 倍和 2 倍。`LlmUsage.cacheWrite1hTokens`（可选，可空）记录 `cache_creation.ephemeral_1h_input_tokens`，是 `cacheWriteTokens` 的子集；计价时 `cacheWriteTokens - cacheWrite1hTokens` 用 `rates.cacheWrite`，1 小时部分用 `cacheWrite1hRate(rates)`（基础输入价 × 2，输入价缺失则未知）。旧记录没有该字段，全部按 5 分钟价计。
- 推理 token 若已包含于输出，不重复收费。只有协议明确提供独立计费桶及对应价格时才单独计算。
- 任意实际发生的计费桶缺少单价，或计费桶无法可靠拆分，整次估算为未知；零 token 的缺价桶不阻止其他桶计价。
- 缺 usage、取消或失败请求也保留记录；有可靠已消耗用量即可估算，没有则未知，不能根据请求失败推断费用为零。
- 显式免费与未知分开。自定义代理可能匹配到参考价，在没有有效实付金额、可用参考价或手填价时费用才保持未知。
- 清空手填单价后回到参考价与倍率规则。Host 将已合并的有效费率作为 `configured` 传入[价格解析](../../../packages/util/shared/src/model-pricing.ts)。除 DeepSeek 固定高峰等专门规则外，服务商数据和目录参考价也可能得到 `source: "configured"`。仅看这个标记不能断定用户手填过价格。需要另查当时的生效字段来源。
- 每个请求使用最终模型身份，覆盖按 reasoning effort 改写的模型、子 Agent、重试；请求开始后不受目录更新影响。

### 协议字段存在性与 SDK 适配

Token 的已知性按字段保存：没有 usage、空对象、缺失字段和无效的负数/非数值均为 `null`；供应商明确返回的有限非负数（包括 `0`）才是用量事实。部分响应只能推进已经报告的字段，后续部分帧不清空早先事实。成功、失败和取消使用同一规则，缺输入或输出时不生成整次费用估算。SDK 预填的零计数和零费用均不能充当响应事实。

固定依赖 `@earendil-works/pi-ai@1.5.0`（2026-11-08 从 0.82.1 升级，补丁同步移植）通过版本化 pnpm patch，在 Chat Completions、Responses 和 Anthropic 原始 usage 边界附带 `actspaceWireUsage.version = 1` 的字段存在性元数据；普通 SDK 消费者的数值契约不变。适配层只读取这份元数据，再归一化互斥缓存桶。缺少兼容元数据时保守返回未知。补丁升级须重新通过真实 SDK/SSE 的缺失、部分、显式零、非零、缓存、非法值、失败和取消测试，以及离线 frozen-lockfile 全新安装验证；不能直接改 node_modules 或只测试模拟的 SDK 对象。

这项修复仅影响新请求。历史 Journal 没有保留原始字段存在性，不能猜测旧零计数的真实性或自动重写历史事实；请求次数仍按实际请求生命周期累计，不以 token 是否为零或未知决定是否计数。

## 历史费用与币种

不改写 Journal，也不按新价重算历史请求。[统计投影](../../../packages/util/shared/src/usage-cost.ts)对非数字或非有限金额、未知来源标记（`basis: "unknown"`）、无币种或不支持的币种返回未知。旧记录缺 `costProvenance` 时，零值降为未知，非零有效金额保留并标记 `historicalUnverified`。注意历史读取的 `nonNegative` 会先将有限负数截为零，带有效费用来源和币种时可被计为零。这和新请求应拒绝无效金额的要求不同。

请求保留结算金额、币种和 `pricingSnapshot`。当前 Host 生成价格快照时已把旧配置的 CNY 费率转成 USD。历史或外部记录仍可能带 CNY 金额或原币快照。统计活动将 USD 直接计入，将 CNY 按 `7.2 CNY = 1 USD` 折算后计入。默认统计窗口不取决于首次打开统计页的时间，`global-usage-reset.json` 已停用。缺价不丢请求或 Token。

桌面总额通常显示两位小数，单次请求三位，估算明细四位。悬浮卡目前会把快照原始单价和分项直接写成美元，也可能把缺快照的历史金额标成服务商返回。两项都需要核实展示，见[技术债](../../exec-plans/tech-debt-tracker.md)。保留小额精度和可信来源是验收要求。

没有任何已知金额且存在请求时显示“费用未知”；有部分金额时仍显示已知金额，缺少定价的请求数并入统计页下方的统一注脚；仅统计已有 token 用量但没有定价的请求，`running` 与没有 token 的失败请求不计入。没有请求时显示空状态。工具本身没有计费事实，不计入未知模型费用请求数。

辅助模型的真实 dispatch 必须独立计入请求、Token 与费用，覆盖图像识别、标题生成、上下文压缩和自动审核。图像识别与自动审核绑定实际父工具的 Run/Turn/Step/call；标题仅归属 Session，压缩归属 Session 并可关联实际 Turn，不能为后台任务虚构 Run。主 Step 与辅助请求各自消费自己的终结用量，禁止将辅助 Token 叠加到主 Step 后重复聚合。每次 attempt 使用 Prepared request 的实际唯一 requestId、路由与模型，logicalRequestId 仅关联同一逻辑请求。

辅助请求开始事实持久化后才派发，结束事实持久化后才返回；业务解析在计量结束之后，格式不合法也可能已经产生费用。失败、取消和未终结均保留真实的部分或未知用量，显式零保留。自动审核的并发检查仅忽略本次审核自身、完整身份一致的计量事实，其他并发事件仍使快照失效。辅助事实不得生成对话气泡或进入 Context。

会话和全局统计保留辅助请求的请求数、Token 和费用。标题和压缩不增加 Run 数，轮尾仅聚合属于实际 Run 的用量。明细、汇总与降级路径应保持相同口径。缺少辅助事实的旧 Journal 不能按工具或标题次数补算。详见[图片分析工具](../tool-system/agent-image-inspection-tool.md)和[用量口径](agent-token-usage-and-context-state.md)。

## 目录生成规则（2026-11-08）

`pnpm models:generate`（`scripts/generate-model-catalog.mjs`）不再整份重写目录，而是把公共数据源的新结果合并进仓库里已有的目录。合并是纯函数 `mergeModelCatalog`（`packages/util/shared/src/model-catalog-merge.ts`），生成脚本只负责读写文件和联网。

目录条目由 `source + sourceProviderId + apiModel` 唯一标识。同名模型在不同服务商下各自保留价格，运行时选价见「模型有效值」。

| 情况 | 处理 |
| --- | --- |
| 已有条目 | 整条锁定：价格、上下文、显示名称等都不随上游变化 |
| 上游新出现的条目 | 新增 |
| 已有条目在上游消失 | 保留，不删除；旧会话和旧配置仍能查到价格 |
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

## 实现入口与验证边界

目录归一化、端点匹配位于 `packages/util/shared/src/model-catalog-normalize.ts`、`model-pricing.ts`；费用计算器位于 `packages/llm/llm-service/src/usage-cost.ts`。目录合并规则位于 `model-catalog-merge.ts`，改价清单位于 `model-catalog-overrides.ts`，生成脚本为 `scripts/generate-model-catalog.mjs`。

`stats-read-model` 插件通过 `UsageReadModelService` 和 SQLite Worker 分批投影 Journal。`invalidate()` 目前为空，查询以 `throughSeq`、来源戳和 `codecSetDigest` 等判断能否复用，时间窗在查询时过滤。schema 10（历史截断）和 14（辅助请求）是过往升级节点。现行版本、游标、重建与降级预算统一见[统计存储与查询](../core-data-storage-design.md)第 15、16 节。重建只触及派生数据，需要预留回放时间。
