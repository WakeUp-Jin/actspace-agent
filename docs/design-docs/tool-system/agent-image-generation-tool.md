# Agent 图片生成工具设计规范

> V0 已实现：真实 Chat 单图生成、会话产物保存与右侧预览已验收；批量、取消与跨重启图片恢复仍需独立验证。
>
> V0 范围：通过用户配置的 OpenAI-compatible Images API，提供 `generate_image` 工具；默认 Base URL 为 DuckCoding，默认模型名称为 `gpt-image-2`，两者都可在设置页修改；图片数量 `n` 由模型按用户意图选择，默认 1、最大 10。

## 1. 目标

图片生成是一个独立的 Agent 工具能力，不是主对话模型的附属配置。用户完成 API Key、Base URL 与模型名称配置后，可以直接在对话中要求 Agent 生成一张或多张图片，生成结果作为当前会话的持久产物保存；工具过程使用单行日志展示，最终图片从回复下方的产物栏打开到右侧面板预览。

V0 需要满足：

- 用户在设置页配置生图 Key、Base URL 与模型名称。表单可临时持有新输入的 Key，已保存的值由服务端管理。
- 插件贡献 `generate_image`，Agent / Chat 模式允许该工具；缺 Key 时执行返回 `IMAGE_GENERATION_NOT_CONFIGURED`，不通过 Key 动态删减 schema。
- 模型可以选择生成数量 `n`，范围为 1 到 10，未传时默认 1。
- 一次工具调用对应一次图片生成请求，返回的每张有效图片都保存为独立会话产物。
- 消息流能够恢复并展示单图或多图结果，不依赖短期有效的远程 URL。
- 工具返回的 Base64 图片正文、Authorization 头、API Key 和上游原始错误正文不得进入会话、客户端持久状态或日志。

## 2. 非目标

V0 不处理以下能力：

- 不建立通用图片模型目录或动态模型安装机制。
- 不建立多图片 provider 列表；V0 只有一份 OpenAI-compatible 图片生成连接配置。
- 不建立图片模型目录、能力元数据或下拉选择器；V0 只提供一个可填写的模型名称字段。
- 不开放 `quality`、`style`、`response_format` 给主模型选择。
- 不支持图片编辑、局部重绘、参考图生成或蒙版输入。
- 不把图片生成供应商并入 LLM Provider Registry。
- 付费生图应先确认用户意图。工具的实际可见范围和现有校验见第 11 节。
- 不提供历史图片资产库、跨会话素材管理或云端同步。

这些能力可以在 V1 以后基于本规范的 provider adapter、artifact 和 preview 契约继续扩展。

## 3. 产品行为

用户路径：

```text
设置 → 图片生成配置 → 填写 API Key / Base URL / 模型名称
  ↓
Runtime 按插件、Scope 与 Agent mode 提供 generate_image
  ↓
执行时由 Host 读取图片生成配置
  ↓
用户提出图片生成需求
  ↓
模型构造 prompt / size / n
  ↓
配置的 Images API 返回 1..n 个结果
  ↓
下载或解码 → 交给 Host Artifact Store 保存并绑定 Session
  ↓
工具行记录生成结果 → Agent 回复 → 产物栏逐行展示成功图片
```

典型例子：

- “生成一张日落锦鲤池的浮世绘” → `n` 省略，默认生成 1 张。
- “给我 3 个不同构图版本” → `n: 3`。
- “多做几个方向让我挑” → 模型根据任务选择合理数量；通常为 2 到 4 张。
- “生成 10 张头像候选” → `n: 10`。

设计要求模型按用户明确的生图意图选择数量。批量数量会影响成本和等待时间。当前描述与校验的差距见第 11 节。

## 4. 能力边界与命名

| 概念 | V0 值 | 说明 |
|---|---|---|
| 工具名 | `generate_image` | 给 LLM 与 ToolRuntime 使用，snake_case |
| 工具目录 | `packages/image/tool-image-generation/` | 仓库目录使用 kebab-case |
| `ToolUiPreview.kind` | `image_generation` | Client 投影语义，供 renderer 使用 |
| 接入协议 | `openai-compatible` | V0 只有一份连接配置，不建立图片 provider registry |
| 默认模型名称 | `gpt-image-2` | 用户可在设置页覆盖，但不作为单次工具参数 |
| 默认 Base URL | `https://www.duckcoding.ai/v1` | 用户可在设置页覆盖 |
| Endpoint | `<normalizedBaseUrl>/images/generations` | OpenAI-compatible Images API |
| Key 的来源 | 设置插件的 `image` 前缀 | 服务在每次调用时读取，不从环境变量读，也不回写全局环境 |

图片生成服务与现有配置保持三类分离：

```text
LLM providers       → DeepSeek / Kimi / OpenRouter
Search providers    → Zhipu / Tavily / TinyFish / Exa
Image generation    → one user-configured OpenAI-compatible endpoint
```

三类服务可以复用同一套只有服务读写的凭据文件、连接/断开接口和密钥表单交互，但共享基础设施不代表共享业务类型。V0 使用单例 `imageGeneration` 设置，不虚构 `ImageGenerationProviderId`，也不把它加入 `ProviderId` 或 `SearchProviderId`。

## 5. 工具参数契约

V0 对模型开放三个参数：

| 参数 | 类型 | 必填 | 默认值 | 约束 | 说明 |
|---|---|---:|---|---|---|
| `prompt` | string | 是 | - | trim 后 1 到 32,000 字符 | 想要生成图片的文字描述 |
| `size` | enum | 否 | `1024x1024` | 只接受 provider 已验证支持的尺寸 | 输出图片尺寸 |
| `n` | integer | 否 | `1` | 最小 1，最大 10 | 本次生成的图片数量 |

建议的 JSON Schema：

```json
{
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "description": "Describe the image or images to generate. Include subject, composition, style, lighting, color, and constraints when relevant."
    },
    "size": {
      "type": "string",
      "enum": ["1024x1024", "1536x1024", "1024x1536"],
      "default": "1024x1024",
      "description": "Output size. Use square by default, landscape for wide compositions, and portrait for vertical compositions."
    },
    "n": {
      "type": "integer",
      "minimum": 1,
      "maximum": 10,
      "default": 1,
      "description": "Number of images to generate. Choose based on the user's requested quantity or need for alternatives; omit when one image is enough."
    }
  },
  "required": ["prompt"],
  "additionalProperties": false
}
```

工具声明和本机参数校验已支持 `1024x1024`、`1536x1024`、`1024x1536`，默认用正方形。用户示例只确认了 `1024x1024`。默认 DuckCoding 网关的两种非方形尺寸仍待脱敏实测，见第 16 节。如果网关不支持，应评估收窄枚举。用户改用其他 Base URL 后，如支持范围不同，要求明确返回服务商参数错误，不动态改变工具声明。

### `n` 的选择规则

- 用户给出明确数量时，在 1 到 10 范围内原样遵循。
- 用户未给出数量时，schema 默认值为 1，模型可以根据“多个候选、不同构图、多个方向”等意图主动选择大于 1。
- 没有明显批量价值时使用 1。
- 超过 4 张通常应有明确的用户批量意图；不能仅因为上限是 10 就生成 10 张。
- `n` 不是字符串，也不接受小数。
- 超出范围时 executor 返回明确参数错误，不静默 clamp，避免实际费用和模型预期不一致。

### 暂不开放的上游参数

用户提供的接口说明还包含 `quality`、`style`、`response_format`。V0 不把它们加入工具 schema：

- `quality` / `style`：由上游默认值决定，减少模型无依据试参和跨模型兼容负担。
- `response_format`：属于 provider adapter 的传输细节，不是用户生成意图。adapter 必须同时解析 URL 和 Base64 两种常见返回形态。
- `model`：不作为单次工具参数；由设置页的模型名称统一决定，默认 `gpt-image-2`。这样主模型不能在每次调用时自行切换计费模型。

## 6. 工具描述规范

建议 definition 描述：

```text
Generate one or more new images from a text prompt using the configured image generation service.
Use this only when the user asks to create or generate images, visual concepts, illustrations, covers, or image variations.
Choose n from 1 to 10 based on the user's requested quantity and need for alternatives; omit n when one image is enough.
Use size to match square, landscape, or portrait composition.
Do not use this tool to search for existing images, analyze an existing image, or edit workspace files.
```

描述需要明确正向场景、数量选择和负面边界，避免模型把图片搜索、图片理解或文件编辑误路由到 `generate_image`。

## 7. Provider 请求与响应适配

V0 请求形态：

```http
POST <normalizedBaseUrl>/images/generations
Authorization: Bearer <IMAGE_GENERATION_API_KEY>
Content-Type: application/json
```

```json
{
  "model": "<configuredModel>",
  "prompt": "...",
  "size": "1024x1024",
  "n": 1
}
```

adapter 负责：

1. 校验并规范化 Base URL、`prompt`、`size`、`n`。
2. 用规范化 Base URL 拼接固定路径 `/images/generations`，发起带超时和 turn abort signal 的请求。
3. 解析 `data[]`，兼容每项包含 `url` 或 `b64_json`。
4. URL 结果下载为本地文件；Base64 结果直接解码到本地文件。
5. 验证 MIME、响应大小和实际结果数量。
6. 返回轻量文本摘要和结构化 artifact 元数据。

### Base URL 规范化

- 设置字段填写 API 根地址，例如 `https://www.duckcoding.ai/v1`，不是完整的 `/images/generations` endpoint。
- trim 后必须是合法绝对 URL，只接受 `http:` 或 `https:`。
- 禁止 URL 内嵌用户名、密码、query 或 fragment。
- 保留必要路径前缀，例如 `/v1`；去掉末尾 `/` 后再拼接 `/images/generations`。
- 应填写 API Base URL。当前设置校验和生成端口没有专门检查已包含 `/images/generations` 的后缀，误填完整 endpoint 可能重复拼接。专用错误提示仍是设计要求。
- 生成服务要求 HTTPS。HTTP 仅允许 URL 解析后的 hostname 为 `localhost`、`127.0.0.1` 或 `[::1]`。返回图片的下载地址另按下文检查。
- Base URL 本身不是秘密，可以进入 renderer 设置视图和 `service-settings.json`，但日志只记录脱敏后的 origin/host，不记录可能包含租户标识的完整路径。

### URL 下载安全

远程图片 URL 不是直接交给 renderer 的最终产物。adapter 必须先下载到本地，并遵守：

- 只允许 `https:`；拒绝 URL 内嵌用户名或密码。
- 拒绝 localhost、loopback、link-local 和私网目标，避免 provider 响应被利用为 SSRF 跳板。
- 只接受允许的图片 MIME，例如 PNG、JPEG、WebP。
- 生成接口的响应体最多 32 MiB。解析和下载后的单图上限为 25 MiB，整批成功图片合计最多 100 MiB。
- 下载失败不能把短期 URL 当作成功产物持久化。

### 超时与重试

- 图片生成比普通搜索耗时更长，当前生成请求与单张下载各使用 120 秒 timeout，并响应调用 abort。
- 用户停止 turn 时必须中止尚未完成的请求和下载。
- V0 不自动重试完整生成请求。图片请求可能已经被上游接受并计费，盲目重试会产生重复图片和重复费用。
- 工具本身不自动重发。认证与参数错误不可重试；429、5xx 可带 retryable failure 元数据，但这不表示已经重发或可以忽略重复计费风险。
- 网络或 5xx 错误返回可诊断但脱敏的失败信息，由用户或下一轮 Agent 决定是否重试。

### 部分成功

- `data[]` 中至少有一张图片成功保存时，工具可以返回部分成功。
- 如果上游返回少于请求的 `n`，保留已生成图片并在摘要中说明“请求 N 张，实际保存 M 张”。
- 单个条目无效不应让其他有效图片丢失。
- `data[]` 为空或没有任何图片成功保存时，工具整体失败。

## 8. 会话产物与持久化

图片属于会话产物，不属于工作区代码文件，也不应放进 7 天清理的通用 `tmp/tool-output`。

当前持久化路径由 Host Artifact Store 统一分配：

```text
<dataRoot>/artifacts/<artifactId>
<dataRoot>/artifacts/<artifactId>.json
```

约束：

- 每张图片使用独立 `artifactId`，不使用完整 prompt 作为文件名。
- Artifact Store 先完成文件写入和 digest 计算，再把轻量 `ArtifactRef` 交给 Tool result 与 Journal。
- 元数据记录 owner、MIME、大小、digest 和产物 ID；Journal 不持久化 Base64、Authorization 或短期签名 URL。
- Session Fork 复制的是 Journal 事实并重写 lineage；产物是否复制或继续引用由 Artifact Store 的 owner/reference 契约决定，不能假定“复制整个旧 session 目录”。
- 归档会话不应隐式删除产物；未来删除能力必须先检查 owner/reference，再执行可审计回收。

## 9. 模型上下文边界

工具结果包含文本摘要与每张图片的 `artifact` 引用；Journal 不直接存像素。Agent Loop 按 MIME 将 `image/*` artifact 转为逻辑 image block，wire adapter 才读取字节并适配供应商协议。

支持图片的模型可以在后续请求收到这些图片；text-only 模型得到不可见图片的元信息和按需 `inspect_image` 提示，不隐式调用另一个视觉模型。不能再宣称生成结果只返回文件名、永远不进入模型图片上下文。

并行工具结果顺序、协议归一化和图片读取边界统一遵循[工具输出与引用](agent-tool-output-references.md)。

## 10. Key 配置与工具暴露

共享设置对外视图：

```ts
type ImageGenerationSecretId = "image-generation";
type SecretProviderId = LlmProviderId | SearchProviderId | ImageGenerationSecretId;

interface ImageGenerationSettingsView {
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
}

// 当前持久配置位于 settings v4 的 media 命名空间；
// 对外设置视图继续提供 imageGeneration。
```

配置边界：

- 设置页保留独立「图片生成服务」Section，默认只展示「已配置 / 未配置」、当前模型、Base URL host 和 Key 已本地保存的摘要；完整表单通过「立即配置 / 编辑配置」弹窗打开，避免低频配置长期占据页面空间。
- 首次配置弹窗显示 Key 输入框，Base URL 与模型名称收进默认折叠的「高级设置」。已有 Key 只显示保存状态，用户选择「更换 Key」后才出现密码输入框。
- Base URL 默认预填 `https://www.duckcoding.ai/v1`；用户可以覆盖为其他 OpenAI-compatible API 根地址。
- 模型名称默认预填 `gpt-image-2`；接受 trim 后非空的字符串，不建立模型白名单，建议最大长度 200 且拒绝控制字符。
- 用户可以只修改 Base URL 或模型名称而不重新输入已保存的 Key；保存后下一轮 Runtime 使用新配置。
- 状态使用「已配置」而不是「已连接」：V0 保存时不发起连接探针，不能把本地存在 Key 误表述为上游鉴权已经验证。
- [设置弹窗](../../../apps/desktop/src/renderer/components/settings/dialogs/ImageGenerationSettingsDialog.tsx)用 `hasApiKey` 判断已有配置，临时保留用户新填的值。已保存的密钥不能从客户端回读，文件权限与平台差异见[安全约束](../../SECURITY.md)。
- Base URL 和模型名称规范化后写入 `service-settings.json`，不进入 `secrets.json`。
- 服务在每次调用时从设置插件读取图片服务的 Key（`image` 前缀）和 `media.imageGeneration` 里的服务地址、模型，向 executor 注入显式 apiKey/baseUrl/model（`packages/host/agent-host/src/node-ports/tool-host-services.ts`）；executor 不直接读取 `process.env`。
- 插件注册不依赖 Key。每一步按模式、Scope 和工具开关决定可见性。每次调用读取最新的 Base URL、模型和 Key，执行时缺配置仍返回不可重试的 `IMAGE_GENERATION_NOT_CONFIGURED`。
- V0 保存 Key 时不额外发起付费图片探针；第一次真实生成请求完成鉴权验证。

图片生成配置不加入 LLM provider 的代理、模型安装或余额逻辑。未来若具体 endpoint 提供稳定的免费鉴权探针或用量接口，再单独设计连接测试与用量展示。

## 11. Agent 暴露范围与调度

- 插件为 Chat、Agent 声明 `generate_image`。本地 `general` 子智能体能继承父级可用的生图工具，`explore` 的只读预设不包含它。实际集合还受开关和调用范围限制，见[内置子智能体](../collaboration/agent-subagent-runtime.md)。
- 工具以 `exclusive` 执行，按 `n` 发出一次批量请求，逐张保存有效图片。上游可能按请求或结果收费。
- **产品要求**是用户明确提出生图需求后才调用。当前 `tool-image-generation/src/plugin.ts` 的工具描述只说明功能，参数校验不能验证用户意图。是否限制到主 Agent、是否另加校验仍待决定。仅凭工具可见性不能断言发生过调用或扣费。

## 12. 前端预览契约

新增稳定 preview：

```ts
type ImageGenerationPreview = {
  kind: "image_generation";
  status: "running" | "completed" | "partial" | "failed";
  displayText: string;
  promptPreview: string;
  requestedCount: number;
  generatedCount?: number;
  model?: string;
  size: string;
  images?: ToolArtifact[];
  warning?: string;
  errorMessage?: string;
};
```

生命周期：

- streaming / dispatched：参数不完整时展示单行 `Generate image…`。
- running：与 Read 同级展示 `Generate image · size · n · prompt · model`，使用文字 shimmer，不使用图标、边框卡片或行内缩略图。
- completed：立即按该 `toolCallId` 切换为 `Generated image · size · count · prompt · model`。
- 部分成功时保留成功图片。`generated/requested` 是 `partial` 状态的展示要求。当前 `tool-card.ts` 可把已有图片的成功结果投影为 `completed`，不能保证每次都显示比例。
- failed：展示单行失败摘要，不产生图片产物行。

工具行和图片产物必须分层：

- 工具行展示处理过程。成功图片通过会话产物引用展示。桥参数 `artifactPath` 在这里传递产物标识，并非可任意读取的本机路径。
- 预览调用 `sessions.readArtifact`。桌面主进程按会话选择 Host，先请求 `artifacts.describe`，再分块请求 `artifacts.read`，校验大小和摘要后才将支持的图片转为 data URL。实现见 `apps/desktop/src/main/remote-hosts/artifacts.ts`。
- 右键操作由 `ipc/native.ts` 分流。本机图片先经 `artifacts.resolvePath` 和预览检查，再提供打开、复制路径、复制图片和在文件管理器中显示。远端产物菜单只提供「保存远端文件…」，由用户选择本机位置，已有文件不覆盖。
- renderer 禁止自行拼接或加载 `file://`，也不在聊天区预加载全部图片 Base64。
- 右侧 Image Tab 使用 `object-contain` 展示完整图片，不裁掉生成内容。
- `TurnOutputArtifacts.tsx` 逐行展示图片，按引用去重。普通文件读写不会仅凭文件路径加入图片列表。
- UI 颜色必须使用主题 token，浅色与深色主题都要验证。

Renderer 只消费 `MessageBlock`，不能从 raw tool args、raw provider response 或 Base64 反推图片列表。

## 13. 错误分类与用户提示

| 分类 | 典型情况 | 行为 |
|---|---|---|
| `invalid_request` | prompt 为空、size 不支持、n 越界 | 明确指出参数问题，不重试 |
| `model_not_found` | 配置的模型名称不存在或当前 endpoint 不支持 | 提示检查模型名称与 Base URL 的匹配关系 |
| `auth` | 401 / 403 | 提示检查图片生成 API Key 与 Base URL 是否匹配 |
| `quota` | 余额或额度不足 | 提示检查服务商额度，不重试 |
| `rate_limit` | 429 | 提示稍后重试，不自动重复计费请求 |
| `timeout` | 生成或下载超时 | 说明未确认生成状态，不自动重试 |
| `network` | DNS、连接或下载失败 | 返回脱敏网络错误 |
| `provider` | 5xx、响应 schema 异常 | 提示上游暂不可用或响应无效 |
| `storage` | artifact 目录创建或写盘失败 | 工具失败；不能只保留远程 URL 假装成功 |

错误信息不得包含：

- API Key 或 Authorization header。
- 上游完整响应正文。
- Base64 图片内容。
- 带签名或短期凭据的完整图片 URL。
- 不必要的用户本机绝对路径。

## 14. 可观测性

run log 可以记录：

- protocol：`openai-compatible`。
- 脱敏后的 endpoint origin/host。
- 实际配置的 model name。
- size、requestedCount、generatedCount。
- 请求耗时、下载耗时、整体状态和脱敏错误分类。
- 每张图片的字节数与 MIME，不记录图片正文。

不得记录完整 prompt 的场景包括 prompt 可能包含用户隐私或未公开产品资料。V0 最多记录长度、哈希或截断后的脱敏 preview；session 中的 tool args 仍属于本地会话事实，外发日志或截图前需要脱敏。

## 15. 当前实现位置

- `packages/image/tool-image-generation/src/plugin.ts`：工具定义、注册和生命周期。
- `packages/image/tool-image-generation/src/node-ports.ts`：Provider 请求、响应解析、下载与 artifact 保存。
- `packages/image/tool-image-inspection/src/`：独立的图片分析工具和 LLM adapter。
- `packages/host/agent-host/src/node-ports/tool-host-services.ts` 装配工具端口，凭据由服务按用途提供。
- `apps/cli/src/runtime-v2/host-adapter.ts`：CLI Host 接线；是否提供具体能力由 Host 服务及组合决定，不假设 Desktop 设置会自动进入 CLI。
- `packages/settings/settings/src/store.ts` 管设置，`packages/host/agent-host/src/artifacts.ts` 管会话产物。
- `apps/desktop/src/renderer/components/messages/TurnOutputArtifacts.tsx`：产物展示。

生成插件不依赖分析插件，也不通过 Runtime 聚合导出具体执行器。当前 transport 与响应解析仍在生成包的 node-ports 中，进一步拆薄 adapter 属于后续内部重构。

## 16. 测试与验收

### Agent Core

- definition schema：`prompt` 必填，`n` 默认 1，范围 1 到 10，`additionalProperties: false`。
- 覆盖 Agent 和 Chat 可用、Plan 和 `explore` 不可用、本地 `general` 按父级范围继承、缺 Key 时返回配置错误。
- Base URL：默认值、用户覆盖、末尾斜线规范化、非法协议、内嵌凭据、query/fragment 和误填完整 endpoint。
- 模型名称：默认值、用户覆盖、空值、超长值和控制字符校验。
- 请求构造：使用配置后的 Base URL 与模型名称，正确传递 prompt / size / n。
- 参数错误：空 prompt、非法 size、`n=0`、`n=11`、小数和字符串。
- 响应解析：单 URL、多 URL、单 Base64、多 Base64、混合结果。
- 部分成功：请求 3 张只保存 2 张；单项失败不丢其他图片。
- 错误分类：auth、quota、rate limit、timeout、network、5xx、无效 JSON、空 data。
- 安全：日志与 session 序列化结果不包含 Key、Authorization、Base64 或签名 URL。
- 中止：turn abort 能停止生成请求和未完成下载。

所有自动化测试使用 fake fetch 和临时目录，不依赖真实 Key、真实网络或真实费用。

### Shared / Desktop

- settings：图片生成 Key 只返回 `hasApiKey`，Base URL 与模型名称可读写，只有服务读写的 `0600` 凭据存储与清除路径正确。
- session selectors：running / completed / partial / failed preview 都能恢复。
- renderer：图片工具单行状态、长 prompt 截断、本轮产物栏、点击加载与右侧 Image Tab。
- session artifact：合法图片读取、越界路径、逃逸 symlink、伪造扩展名和大小上限。
- tool lifecycle：每个 `toolCallId` 完成后立即更新自己的图片块。
- 主题：浅色、深色和系统主题下无字面量颜色回归。
- Fork：按 Host owner/reference 契约核验产物引用与预览，不以复制旧 Session 图片目录作为验收前提。

### 真实验收

真实 DuckCoding 验收由用户通过设置页输入 Key，并保留默认 Base URL 与 `gpt-image-2`：

1. 生成 1 张 `1024x1024` 图片。
2. 生成 3 张图片，确认 `n`、逐行展示数量及各自的预览内容。
3. 验证至少一种非方形尺寸；若 provider 不支持则收窄 schema enum。
4. 断开 Key，确认下一次调用返回配置错误且不请求 Provider。
5. 修改为另一个可用的 OpenAI-compatible Base URL 和对应模型名称，确认请求切换且不需要重新显示旧 Key。
6. 输入无效模型名称，确认返回可诊断错误且不修改工具 schema。
7. 检查 `sessions/<sessionId>/journal.jsonl`、run log、artifact metadata 和 settings 文件没有 Key、Authorization、Base64 或签名 URL；`service-settings.json` 的图片生成配置只包含非敏感 Base URL 与模型名称。

## 17. 后续演进

V1 可以引入：

- `ImageProviderId` / `ImageModelDefinition` / `ImageProviderRuntimeConfig`。
- 多图片服务商与图片模型目录。
- 图片模型目录、模型能力元数据、下拉选择和 quality/style/output format 偏好。
- 图片编辑、参考图、透明背景和蒙版。
- 图片资产库、复制到 workspace、导出与删除。
- 用量和成本统计。
- 高数量或高成本生成的显式审批策略。

升级时保持 `generate_image(prompt, size, n)` 的基础语义稳定；新增参数应是可选能力，不要求历史模型调用和 session 事件迁移后才能恢复。

## 2026-09-25：配置生效与失败阶段

Desktop `generate_image` 在每次调用时读取当前 Settings 的连接凭据快照，不再持有启动时的图片配置。新增、更换和移除配置从下一次调用生效；已开始的请求继续使用其调用开始时的配置。不重建其他工具端口，不影响文件缓存、Bash 生命周期或搜索配置。

失败分类：

- 请求传输失败：`IMAGE_GENERATION_REQUEST_FAILED`；HTTP 认证、限流、服务端错误继续使用既有分类。
- 图片 URL 下载或安全检查失败：`IMAGE_GENERATION_DOWNLOAD_FAILED`。
- 图片解码、格式、大小或上游 JSON 无效：`IMAGE_GENERATION_INVALID_RESPONSE`。
- 会话产物保存失败：`IMAGE_GENERATION_STORAGE_FAILED`。
- 用户取消：`TOOL_ABORTED`。

诊断仅输出受控文案和已知网络/系统错误码，例如 `UND_ERR_CONNECT_TIMEOUT`、`ECONNRESET`、`ENOSPC`；不输出任意 cause 消息、签名 URL、Authorization、本地路径。下载 fetch/body 使用 120 秒超时信号，继续禁止不安全地址、私网地址和自动重定向；DNS 预检查不在该 fetch 超时内。

下载/保存失败不标记为可重试，以免上层重新执行整次付费生成；本工具本身不新增自动重试。部分成功保留成功产物，返回实际生成数量。

验收边界：一次真实成功不证明供应商长期稳定，也不证明此前 `fetch failed` 网络故障已根除。配置热更新有确定性同实例回归覆盖；本轮未为了 UI 热更新测试反复更换用户真实凭据。
