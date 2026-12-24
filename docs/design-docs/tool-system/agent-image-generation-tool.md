# Agent 图片生成工具设计规范

`generate_image` 通过用户配置的 OpenAI-compatible Images API 生成图片。默认 Base URL 是 DuckCoding（`https://www.duckcoding.ai/v1`），默认模型名称是 `gpt-image-2`，两者都可在设置页修改。节号有空缺，是为了不改动别处对第 11、12 节的引用。

## 1. 目标

图片生成是独立的 Agent 工具能力，不是主对话模型的附属配置。

- 用户在设置页配置生图 Key、Base URL 与模型名称。表单可临时持有新输入的 Key，已保存的值由服务端管理。
- 插件贡献 `generate_image`，Agent 和 Chat 模式可用，Plan 不可用。缺 Key 时执行返回 `IMAGE_GENERATION_NOT_CONFIGURED`，不因为 Key 的有无增删工具声明。
- 一次工具调用对应一次图片生成请求，返回的每张有效图片都保存为独立的会话产物。工具过程用单行日志展示，图片从回复下方的产物栏打开到右侧面板预览。
- 消息流能恢复单图或多图结果，不依赖短期有效的远程 URL。
- Base64 图片正文、Authorization 头、API Key 和上游原始错误正文不得进入会话、客户端持久状态或日志。

## 2. 不做

- 图片模型目录、能力元数据、下拉选择和多个图片服务商。只有一份连接配置和一个可填写的模型名称。
- 把图片生成供应商并入 LLM Provider Registry，或接入它的代理、模型安装和余额逻辑。
- 向主模型开放 `quality`、`style`、`response_format`。
- 图片编辑、局部重绘、参考图生成和蒙版输入。
- 历史图片资产库、跨会话素材管理和云端同步。
- 用量和成本统计。

## 4. 能力边界与命名

| 概念 | 值 | 说明 |
|---|---|---|
| 工具名 | `generate_image` | 包在 `packages/image/tool-image-generation/` |
| `ToolUiPreview.kind` | `image_generation` | Client 投影语义 |
| Endpoint | `<规范化后的 Base URL>/images/generations` | OpenAI-compatible Images API |
| Key 的来源 | 设置插件的 `image` 前缀 | 服务在每次调用时读取，不从环境变量读，也不回写全局环境 |

LLM 服务商、搜索通道和图片生成三类服务共用只有服务读写的凭据文件和密钥表单交互，但业务类型分开：图片生成是单例的 `imageGeneration` 设置，不加入 `ProviderId` 或 `SearchProviderId`。

## 5. 工具参数

| 参数 | 必填 | 默认值 | 约束 |
|---|---:|---|---|
| `prompt` | 是 | 无 | trim 后 1 到 32,000 字符 |
| `size` | 否 | `1024x1024` | `1024x1024`、`1536x1024`、`1024x1536` |
| `n` | 否 | `1` | 整数，1 到 10 |

- 参数不合法时返回 `INVALID_ARGUMENTS`，不静默收窄到范围内，避免实际费用和模型预期不一致。
- 用户换了 Base URL 后，如果对方支持的尺寸不同，由服务商返回参数错误，不动态改变工具声明。
- `model` 不是单次调用的参数，由设置页的模型名称决定。这样主模型不能在每次调用时自行切换计费模型。`quality`、`style` 用上游默认值。`response_format` 是传输细节，适配层同时解析 URL 和 Base64 两种返回。
- 工具描述只有一句「Generate images from a detailed prompt using the configured image service.」。「只在用户要求生图时调用、不用来搜图或分析图片、数量怎么选」这些指引应该写进描述，还没有写，见第 11 节。

`n` 的产品要求：用户给出明确数量时照做；没给数量时用 1，只有「多个候选、不同构图」这类意图才多于 1；超过 4 张应有明确的批量意图，不能因为上限是 10 就生成 10 张。

## 7. 请求与响应适配

请求是 `POST <Base URL>/images/generations`，带 `Authorization: Bearer <Key>`，正文是 `model`、`prompt`、`size`、`n`。响应的 `data[]` 每项可以是 `url` 或 `b64_json`：URL 下载到本地，Base64 直接解码，再按文件内容判断图片格式后保存。

### Base URL

- 设置里填 API 根地址，例如 `https://www.duckcoding.ai/v1`，不是完整的 `/images/generations`。去掉末尾 `/` 后再拼接固定路径。
- 要求 HTTPS。HTTP 只允许 hostname 是 `localhost`、`127.0.0.1` 或 `[::1]`。保存设置时拒绝内嵌用户名、密码、query 和 fragment；生成端口再查一遍协议和内嵌凭据，不满足时返回 `IMAGE_GENERATION_NOT_CONFIGURED`。
- 设置校验和生成端口都不检查地址是否已经带了 `/images/generations`，误填完整 endpoint 会重复拼接。
- Base URL 不是秘密，可以进入 renderer 设置视图和 `service-settings.json`；日志只记脱敏后的 origin，不记可能带租户标识的完整路径。

### URL 下载安全

远程图片 URL 不直接交给 renderer。适配层先下载到本地：

- 只允许 `https:`，拒绝 URL 内嵌用户名或密码，不跟随重定向。
- 拒绝 localhost、loopback、link-local 和私网目标，避免服务商的响应被用作 SSRF 跳板。
- 生成接口的响应体最多 32 MiB。单图上限 25 MiB，整批成功图片合计最多 100 MiB。
- 下载失败不能把短期 URL 当作成功产物保存。

### 超时与重试

- 生成请求和单张下载各有 120 秒超时，并响应调用的中止信号。DNS 预检查不在下载的超时内。用户停止时中止尚未完成的请求和下载。
- 工具自己不重发。图片请求可能已经被上游接受并计费，盲目重试会产生重复图片和重复费用。
- 下载、解码和保存失败不标记为可重试，以免上层重新执行整次付费生成。哪些失败带可重试标记见第 13 节。

### 部分成功

- `data[]` 里至少有一张图片保存成功，工具就算完成，摘要是 `Generated M/N images.`。单个条目无效不影响其他图片。
- `data[]` 为空，或没有任何图片保存成功时，工具整体失败。

## 8. 会话产物

图片是会话产物，不属于工作区文件，也不放进会被清理的 `tmp/tool-output`。存储由 Host Artifact Store 统一分配，规则见[存储与可观测性](../core-storage-and-observability.md)的 Artifact 一节。

- 每张图片有独立的 `artifactId`，不用 prompt 作文件名。
- 先完成文件写入和摘要计算，再把产物引用（`ToolArtifact`）交给工具结果与 Journal。Journal 不保存 Base64、Authorization 或短期签名 URL。
- 会话分叉时产物是否复制由 Artifact Store 的归属规则决定，不能假定复制整个会话目录。归档会话不隐式删除产物。

## 9. 模型上下文

工具结果包含文本摘要与每张图片的产物引用，Journal 不存像素。Agent Loop 按 MIME 把 `image/*` 产物转成逻辑图片块，到请求边界才读取字节。支持图片的模型在后续请求里能看到这些图片；只支持文本的模型得到图片的元信息和按需 `inspect_image` 的提示，不隐式调用另一个视觉模型。并行结果顺序和图片读取边界见[工具输出与引用](agent-tool-output-references.md)。

## 10. 配置

- 设置界面以[设置页规范](../frontend/front-设置页规范.md)第 7、8 节为准。
- 模型名称接受非空字符串，最长 512 个字符；Base URL 最长 2,048 个字符。不建立模型白名单。
- 可以只改 Base URL 或模型名称而不重新输入已保存的 Key。[设置弹窗](../../../apps/desktop/src/renderer/components/settings/dialogs/ImageGenerationSettingsDialog.tsx)用 `hasApiKey` 判断是否已有配置；已保存的密钥不能从客户端回读，文件权限与平台差异见[安全约束](../../SECURITY.md)。
- Base URL 和模型名称写入 `service-settings.json` 的 `media.imageGeneration`，不进入 `secrets.json`。
- 服务在每次调用时读取 Key、服务地址和模型，显式注入执行器（`packages/host/agent-host/src/node-ports/tool-host-services.ts`）；执行器不读 `process.env`。新增、更换和移除配置从下一次调用生效，已经开始的请求用它开始时的配置。
- 插件注册不依赖 Key。每一步按模式、Scope 和工具开关决定可见性。
- 保存 Key 时不发起付费的探测请求，第一次真实生成才验证鉴权。所以界面不能把「本地有 Key」说成「已连接」。

## 11. 暴露范围与调度

- 插件为 Chat、Agent 声明 `generate_image`。本地 `general` 子智能体能继承父级可用的生图工具，`explore` 的只读预设不包含它。实际集合还受开关和调用范围限制，见[内置子智能体](../collaboration/agent-subagent-runtime.md)。
- 工具以 `exclusive` 执行，按 `n` 发出一次批量请求，逐张保存有效图片。上游可能按请求或结果收费。
- 不加二次审批弹窗，用户的生图请求即本次调用授权。权限契约对这个工具一律放行。
- **产品要求**是用户明确提出生图需求后才调用。工具描述只说明功能，参数校验也验证不了用户意图。要不要加意图校验、子智能体该不该继承，还没有定，见[技术债](../../exec-plans/tech-debt-tracker.md)。仅凭工具可见不能断言发生过调用或扣费。

## 12. 前端预览

预览是 `ToolUiPreview` 里 `kind: "image_generation"` 的那一支（`packages/util/shared/src/session/tool-preview.ts`）。

- 参数不完整时展示单行 `Generate image…`。
- 运行中：和 Read 同级的一行 `Generate image · size · n · prompt`，用文字流光，不用图标、边框卡片或行内缩略图。
- 完成：按该 `toolCallId` 立即切换为 `Generated image · size · count · prompt`。
- 预览类型里有 `model` 字段，但投影不填它，行上不会出现模型名。
- 部分成功时保留成功图片。`tool-card.ts` 把有图片的结果投影成 `completed`，不保证显示「实际数 / 请求数」。
- 失败：展示单行失败摘要，没有图片产物行。

工具行和图片产物分层：

- 工具行展示过程，成功的图片通过会话产物引用展示。桥参数 `artifactPath` 传的是产物标识，不是可以任意读取的本机路径。
- 预览调用 `sessions.readArtifact`。桌面主进程按会话选择 Host，先请求 `artifacts.describe`，再分块请求 `artifacts.read`，校验大小和摘要后才把支持的图片转成 data URL（`apps/desktop/src/main/remote-hosts/artifacts.ts`）。
- 右键操作由 `ipc/native.ts` 分流。本机图片先经 `artifacts.resolvePath` 和预览检查，再提供打开、复制路径、复制图片和在文件管理器中显示。远端产物的菜单只有「保存远端文件…」，由用户选择本机位置，已有文件不覆盖。
- renderer 禁止自行拼接或加载 `file://`，也不在聊天区预加载全部图片的 Base64。只消费 `MessageBlock`，不从原始参数、服务商响应或 Base64 反推图片列表。
- 右侧 Image Tab 用 `object-contain` 展示完整图片，不裁掉内容。
- `TurnOutputArtifacts.tsx` 逐行展示图片，按引用去重。普通文件读写不会仅凭文件路径加入图片列表。

## 13. 失败码

| 失败码 | 触发 | 可重试标记 |
|---|---|---|
| `INVALID_ARGUMENTS` | prompt 为空或超长、size 不支持、n 越界 | 否 |
| `IMAGE_GENERATION_NOT_CONFIGURED` | 没有配置、Base URL 不合法或不是 HTTPS | 否 |
| `IMAGE_GENERATION_AUTH` | 401、403 | 否 |
| `IMAGE_GENERATION_RATE_LIMIT` | 429 | 是 |
| `IMAGE_GENERATION_PROVIDER` | 5xx | 是 |
| `IMAGE_GENERATION_INVALID_REQUEST` | 其他 4xx，包括模型名称不存在、额度不足 | 否 |
| `IMAGE_GENERATION_REQUEST_FAILED` | 请求没发出去或中途失败，包括超时 | 是 |
| `IMAGE_GENERATION_DOWNLOAD_FAILED` | 图片 URL 下载或安全检查失败 | 否 |
| `IMAGE_GENERATION_INVALID_RESPONSE` | 上游 JSON 无效、没有可用图片、解码失败、格式不支持、超过大小上限 | 否 |
| `IMAGE_GENERATION_STORAGE_FAILED` | 会话产物保存失败 | 否 |
| `TOOL_ABORTED` | 用户取消 | 否 |

- 没有单独的「模型不存在」「额度不足」分类。
- 可重试标记只是给上层的元数据，不表示工具已经重发，也不表示可以忽略重复计费。请求阶段超时时上游可能已经生成并计费，它同样被标成可重试，见[技术债](../../exec-plans/tech-debt-tracker.md)。
- 诊断只输出受控文案和已知的网络、系统错误码（例如 `UND_ERR_CONNECT_TIMEOUT`、`ECONNRESET`、`ENOSPC`）。不输出 API Key、Authorization、上游响应正文、Base64、签名 URL、本机路径或任意的 cause 消息。非法响应不得把原始 HTML 正文写进 Journal。

## 15. 实现入口

工具定义在 `packages/image/tool-image-generation/src/plugin.ts`，请求、响应解析、下载和产物保存在同目录的 `node-ports.ts`。端口由 `packages/host/agent-host/src/node-ports/tool-host-services.ts` 装配。生成插件不依赖图片分析插件。CLI 是否提供这个能力由它的 Host 组合决定，桌面端的设置不会自动进入 CLI。

## 16. 还没验证的

- 默认 DuckCoding 网关只确认过 `1024x1024`，两种非方形尺寸没有实测。不支持的话应收窄枚举。
- 批量生成、取消和跨重启后恢复图片没有做过真实验收。
