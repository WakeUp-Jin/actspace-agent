/**
 * 应用设置（Settings）共享契约。
 *
 * 设计要点：
 * - `AppSettings` 是 renderer 看到的完整视图；供应商 API Key **永不**进入这里，
 *   renderer 只通过 `providers[id].hasApiKey` 得知"是否已在页面配置"。
 * - 供应商 Key 的唯一来源是用户在页面输入，并单独落入 main-only、0600 权限的
 *   `secrets.json`；不再读取 .env 里的 Key。非敏感项落 `settings.json`。
 * - UI 偏好（主题等）不在这里，走 renderer localStorage。
 */
import type { ModelDefinition, ModelId, ModelKey } from "./model-config";
import type { ProviderId as LlmProviderId } from "./provider-config";

/** Settings v1 仍只包含两家 LLM provider；Plan 2 迁移后改用完整 ProviderId。 */
export type LegacySettingsProviderId = Extract<LlmProviderId, "deepseek" | "kimi">;
/** @deprecated Plan 2 前保持当前 settings/renderer 的两供应商语义。 */
export type ProviderId = LegacySettingsProviderId;

export const SETTINGS_PROVIDER_IDS: readonly LegacySettingsProviderId[] = ["deepseek", "kimi"];

/** 网络搜索供应商：deepseek、zhipu 为独立聚合通道，其余为国际通道候选。 */
export type SearchProviderId = "zhipu" | "tavily" | "tinyfish" | "exa" | "deepseek";

export const SEARCH_PROVIDER_IDS: readonly SearchProviderId[] = [
  "deepseek",
  "zhipu",
  "tavily",
  "tinyfish",
  "exa",
];

export const DEFAULT_IMAGE_GENERATION_BASE_URL = "https://www.duckcoding.ai/v1";
export const DEFAULT_IMAGE_GENERATION_MODEL = "gpt-image-2";
export type ImageGenerationSecretId = "image-generation";

export interface ImageGenerationSettingsView {
  hasApiKey: boolean;
  baseUrl: string;
  model: string;
}

/** 可在设置页保存本地凭据的全部供应商（LLM + 搜索 + 图片生成）。 */
export type SecretProviderId = LlmProviderId | SearchProviderId | ImageGenerationSecretId | "speech-minimax";

export interface ProviderSettingsView {
  /** 用户已在页面配置该供应商密钥；决定卡片"已连接/可断开"。 */
  hasApiKey: boolean;
  /** OpenRouter 可选 Management Key，仅用于账户 credits 余额查询。 */
  hasManagementKey?: boolean;
  /** Settings v2：供应商是否允许参与新请求。v1 读取时缺省为 true。 */
  enabled?: boolean;
  /** Settings v2：用户覆盖的 Base URL；null 表示 Provider Registry 默认值。 */
  baseUrl?: string | null;
  /** Settings v2：非敏感、无认证信息的服务商级代理配置。 */
  proxy?: ProviderProxySettings;
  /** Settings v2：最近一次显式连接测试结果。 */
  lastConnection?: ProviderConnectionState;
  installedModelCount?: number;
  enabledModelCount?: number;
  /** 默认 Key 的价格倍率；旧数据和未配置值按 1 处理。 */
  defaultPricingMultiplier?: number;
}

export type CredentialStorageIssueCode = "read_failed" | "invalid_format" | "migration_failed";

export type CredentialStorageView =
  | { status: "ready" }
  | { status: "unavailable"; code: CredentialStorageIssueCode; message: string };

export type ProviderConnectionStatus = "untested" | "available" | "unavailable";
export type ProviderConnectionErrorKind =
  | "proxy"
  | "network"
  | "timeout"
  | "auth"
  | "rate_limit"
  | "insufficient_balance"
  | "invalid_request"
  | "server";

export interface ProviderProxySettings {
  enabled: boolean;
  url: string | null;
}

export interface ProviderConnectionState {
  status: ProviderConnectionStatus;
  checkedAt?: string;
  errorKind?: ProviderConnectionErrorKind;
  message?: string;
}

export interface ProviderConnectionSettings {
  enabled: boolean;
  baseUrl: string | null;
  proxy: ProviderProxySettings;
  lastConnection: ProviderConnectionState;
  defaultPricingMultiplier: number;
}

export interface InstalledModelSettings {
  enabled: boolean;
  addedAt: string;
  /** Optional V4 connection binding; omitted means the provider default connection. */
  connectionId?: string;
  customLabel?: string;
}

export interface TaskModelSettings {
  defaultChatModel: ModelKey | null;
  utilityModel: ModelKey | null;
  autoReviewModel?: ModelKey | null;
  /** 子智能体默认模型；null = 跟随父会话当前模型。不是用途表里的用途，没有思考档位。 */
  subagentDefaultModel: ModelKey | null;
  /** 看图；null = 跟随会话默认（需能看图）。 */
  visionModel?: ModelKey | null;
  /** 每个用途的思考档位；缺省用模型的默认档位。 */
  thinking?: Partial<Record<import("./model-connections").PurposeId, import("./model-thinking-profiles").ThinkingLevel>>;
}

export interface AgentSettings {
  /** 主 Agent 系统提示词文件路径；正文由 main 进程单独读写，不长期存入 settings.json。 */
  systemPromptPath: string;
  /** 主 Agent 采样温度；null = 用各 LLM service 默认。范围 0–2。 */
  temperature: number | null;
  /** 主 Agent 最大输出 token；null = 用默认。 */
  maxTokens: number | null;
  /** 被禁用的工具名列表（由工具开关派生），写入 ACTSPACE_DISABLED_TOOLS。 */
  disabledTools: string[];
  /** 「自动审查」开关 → ACTSPACE_BASH_ALWAYS_ASK：每条 bash 命令执行前都要确认。 */
  bashAlwaysAsk: boolean;
}

export interface SkillsSettings {
  /**
   * 主 Agent 的 Skill 黑名单（按 Skill name）。
   * 默认空数组 = 全部已发现 Skill 进主 Agent catalog；列入即从 catalog 剔除。
   */
  disabled: string[];
}

export const DEFAULT_QUICK_OPEN_ACCELERATOR = "CommandOrControl+Shift+Space";

export type QuickOpenTarget =
  | { kind: "automatic" }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "session"; sessionId: string };

export interface QuickOpenShortcutSettings {
  enabled: boolean;
  accelerator: string;
  target: QuickOpenTarget;
}

export interface ShortcutsSettings {
  quickOpen: QuickOpenShortcutSettings;
}

export interface AppSettingsV1 {
  version: 1;
  /** 默认模型；null = 用内置 DEFAULT_MODEL_ID。决定 Composer 初始选中。 */
  defaultModelId: ModelId | null;
  providers: Record<LegacySettingsProviderId, ProviderSettingsView>;
  /** 网络搜索供应商的密钥状态（web_search 工具）。 */
  searchProviders: Record<Exclude<SearchProviderId, "deepseek">, ProviderSettingsView> & Partial<Record<"deepseek", ProviderSettingsView>>;
  agent: AgentSettings;
  skills: SkillsSettings;
}

export type AgentSettingsV2 = AgentSettings;
export interface AppSettingsV2 {
  version: 2;
  providers: Record<LlmProviderId, ProviderSettingsView>;
  installedModels: Partial<Record<ModelKey, InstalledModelSettings>>;
  customModels: Partial<Record<ModelKey, ModelDefinition>>;
  taskModels: TaskModelSettings;
  /** 网络搜索供应商继续独立于 LLM Provider Registry。 */
  searchProviders: Record<Exclude<SearchProviderId, "deepseek">, ProviderSettingsView> & Partial<Record<"deepseek", ProviderSettingsView>>;
  /** OpenAI-compatible 图片生成连接；与 LLM/search provider 布局保持独立。 */
  imageGeneration: ImageGenerationSettingsView;
  agent: AgentSettingsV2;
  skills: SkillsSettings;
  shortcuts: ShortcutsSettings;
}

/**
 * Settings v4 is the logical namespace contract used by the new Settings Authority.
 * It is deliberately separate from AppSettingsV2: v2 remains a renderer compatibility
 * view while v4 is the persisted, provider-qualified shape used by new pages.
 */
export type SettingsRevision = string;

export type SettingsV4Namespace =
  | "general"
  | "models"
  | "tools"
  | "media"
  | "skills"
  | "subagents"
  | "activity";

export interface SettingsV4General {
  performanceMonitoring?: boolean;
  /** 轮尾是否显示「本轮代码改动」卡；缺省视为开启。 */
  showTurnCodeChanges?: boolean;
  /** 思考进行时只显示一行标题（用时 + 开头一句），不展开正文；缺省视为开启。 */
  simplifyThinking?: boolean;
  /** 新建会话时写入的权限模式；缺省视为 "default"（界面上叫「自动」）。之后在输入框状态行改的只影响当前会话。 */
  defaultPermissionMode?: import("./runtime-v2").PermissionMode;
  /** Absent in older v4 snapshots. Runtime enablement is never persisted. */
  englishLearning?: { lastSessionId: string | null };
  personalization: {
    displayName: string;
    responseStyle: string;
  };
  agentInstructions: {
    systemPromptPath: string;
  };
  taskDefaults: {
    temperature: number | null;
    maxOutputTokens: number | null;
    /** Automatic compaction threshold used only by Chat-form sessions. */
    chatCompactionTriggerRatio: number;
  };
  shortcuts: ShortcutsSettings;
}

export interface SettingsV4ConnectionSettings extends ProviderConnectionSettings {
  connectionId: string;
  /** Missing in older settings: preserve Chat Completions behavior. */
  protocol?: import("./model-config").ModelApi;
  providerId: LlmProviderId;
  displayName?: string;
  defaultModel?: string | null;
  catalogId?: string;
  /** Anthropic prompt caching. Missing legacy Anthropic values resolve to short. */
  promptCacheMode?: CustomConnectionPromptCacheMode;
  /** Anthropic 协议的认证头。旧数据缺省按 x-api-key。 */
  authMode?: CustomConnectionAuthMode;
  /** 只有 authMode 为 auto 时才有值：测试时确认能用的那种。 */
  resolvedAuth?: CustomConnectionResolvedAuth;
}

/** Anthropic 提示缓存：short = 5 分钟，long = 1 小时（写入按输入价 2 倍），off = 不发 cache_control。 */
export type CustomConnectionPromptCacheMode = "short" | "long" | "off";
export type CustomConnectionAuthMode = "auto" | "x-api-key" | "bearer";
export type CustomConnectionResolvedAuth = "x-api-key" | "bearer";

export type CustomConnectionProbeResult = {
  readonly ok: boolean;
  readonly message: string;
  readonly checkedAt: string;
  readonly errorKind?: ProviderConnectionErrorKind;
  readonly statusCode?: number;
  readonly resolvedAuth?: CustomConnectionResolvedAuth;
  /** 服务不提供模型列表时为 null（404/405/501） */
  readonly models: readonly { readonly id: string; readonly label?: string; readonly facts?: import("./model-layers").ModelFacts }[] | null;
};

export interface SettingsV4InstalledModelSettings extends InstalledModelSettings {
  connectionId: string;
}

export interface SettingsV4Models {
  connections: Record<string, SettingsV4ConnectionSettings>;
  definitions: Partial<Record<ModelKey, ModelDefinition>>;
  installed: Partial<Record<ModelKey, SettingsV4InstalledModelSettings>>;
  taskBindings: {
    defaultChat: ModelKey | null;
    utility: ModelKey | null;
    autoReview?: ModelKey | null;
    subagentDefaultModel: ModelKey | null;
    vision?: ModelKey | null;
    thinking?: TaskModelSettings["thinking"];
  };
  /** 用户对模型的修改，按 ModelKey 索引；对内置、目录、自定义模型都一样。 */
  overrides?: Partial<Record<ModelKey, import("./model-layers").ModelOverrides>>;
  /** 四层模型迁移的版本；缺省表示还没迁移过旧的自定义模型和计费模式。 */
  layersVersion?: number;
}

/**
 * 外部子智能体的取值。和 `@actspace/subagent-codex`、`@actspace/subagent-claude-code` 导出的常量保持一致
 * （desktop 里有测试逐一比对）；renderer 不能 import 后端包，所以在这里放一份。
 */
export const CODEX_APPROVAL_POLICY_VALUES = ["untrusted", "on-request", "never"] as const;
export const CODEX_SANDBOX_VALUES = ["read-only", "workspace-write", "danger-full-access"] as const;
export const CLAUDE_CODE_PERMISSION_MODE_VALUES = ["dontAsk", "acceptEdits", "auto", "manual", "plan", "bypassPermissions"] as const;

export interface ExternalSubagentSettings {
  codex?: {
    approvalPolicy?: (typeof CODEX_APPROVAL_POLICY_VALUES)[number];
    sandbox?: (typeof CODEX_SANDBOX_VALUES)[number];
  };
  claudeCode?: {
    permissionMode?: (typeof CLAUDE_CODE_PERMISSION_MODE_VALUES)[number];
  };
}

export const DEFAULT_EXTERNAL_SUBAGENT_SETTINGS = Object.freeze({
  codex: Object.freeze({ approvalPolicy: "never", sandbox: "workspace-write" }),
  claudeCode: Object.freeze({ permissionMode: "dontAsk" }),
} as const);

/** 只保留认识的取值；一个字段都没有时返回 undefined（缺省 = 默认）。 */
export function sanitizeExternalSubagentSettings(value: unknown): ExternalSubagentSettings | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const pick = <T extends string>(input: unknown, allowed: readonly T[]): T | undefined => allowed.find((item) => item === input);
  const codexRaw = typeof raw.codex === "object" && raw.codex !== null ? raw.codex as Record<string, unknown> : {};
  const claudeRaw = typeof raw.claudeCode === "object" && raw.claudeCode !== null ? raw.claudeCode as Record<string, unknown> : {};
  const approvalPolicy = pick(codexRaw.approvalPolicy, CODEX_APPROVAL_POLICY_VALUES);
  const sandbox = pick(codexRaw.sandbox, CODEX_SANDBOX_VALUES);
  const permissionMode = pick(claudeRaw.permissionMode, CLAUDE_CODE_PERMISSION_MODE_VALUES);
  const codex = { ...(approvalPolicy ? { approvalPolicy } : {}), ...(sandbox ? { sandbox } : {}) };
  const claudeCode = { ...(permissionMode ? { permissionMode } : {}) };
  const result: ExternalSubagentSettings = { ...(Object.keys(codex).length ? { codex } : {}), ...(Object.keys(claudeCode).length ? { claudeCode } : {}) };
  return Object.keys(result).length ? result : undefined;
}

export interface SettingsV4Tools {
  disabledTools: string[];
  bash: {
    alwaysAsk: boolean;
  };
  /** Show live additions/deletions while write/edit tools are running. */
  showFileChangeStats?: boolean;
  /** Explicit opt-in to paid DeepSeek Fetch; missing means false. */
  deepseekFetchEnabled?: boolean;
  /** Explicit opt-in to paid DeepSeek deep search; missing means false. */
  deepseekDeepSearchEnabled?: boolean;
  /** Explicit opt-in to sending documents to DeepSeek OCR; missing means false. */
  deepseekDocumentEnabled?: boolean;
  /** 「停用所有自定义插件」：启动时只加载内置版本（Harness 仓库里的插件包都不加载）；缺省为假。下次启动生效。 */
  customPluginsDisabled?: boolean;
  /**
   * Plugin switches. The key is a plugin Entry id (see `PLUGIN_CATALOG`); a missing key takes the manifest's
   * `display.defaultEnabled`. Only plugins with `display.canDisable` read it. Takes effect after a restart.
   */
  plugins?: Record<string, boolean>;
  /** 外部子智能体插件（Codex、Claude Code）自己的设置；缺省或不认识的值按默认。下次启动生效。 */
  externalSubagents?: ExternalSubagentSettings;
  searchProviders: Partial<Record<SearchProviderId, { enabled: boolean }>>;
}

export interface SettingsV4Media {
  /** Absent in older v4 snapshots; SettingsService supplies defaults. */
  speech?: import("./english-learning").SpeechSettings;
  imageGeneration: {
    baseUrl: string;
    model: string;
  };
}

export interface SettingsV4SubagentRoute {
  enabled: boolean;
  model: ModelKey | null;
}

/** 使用统计页的偏好（front-统计页规范.md §2.5）；模型 / 提供商 / 工作区筛选不持久化。 */
export interface SettingsV4UsagePreferences {
  range: "24h" | "7d" | "30d" | "all";
  activeTab: "requests" | "models" | "providers" | "tools" | "commands" | "skills";
  tokenView: "type" | "model";
  timeView: "phase" | "tool";
  trendMetric: "tokens" | "cost" | "requests";
  heatMetric: "sessions" | "tokens";
}

export interface SettingsV4 {
  version: 4;
  general: SettingsV4General;
  models: SettingsV4Models;
  tools: SettingsV4Tools;
  media: SettingsV4Media;
  skills: SkillsSettings;
  subagents: {
    routes: Record<string, SettingsV4SubagentRoute>;
  };
  activity: {
    usage: SettingsV4UsagePreferences;
  };
}

/** models 的补丁：connections 和三张模型表按「null = 删除」合并，taskBindings 按字段覆盖。 */
export type SettingsV4ModelsPatch = Omit<Partial<SettingsV4Models>, "connections" | "definitions" | "installed" | "overrides" | "taskBindings"> & {
  connections?: Partial<Record<string, SettingsV4ConnectionSettings | null>>;
  definitions?: Partial<Record<ModelKey, ModelDefinition | null>>;
  installed?: Partial<Record<ModelKey, SettingsV4InstalledModelSettings | null>>;
  overrides?: Partial<Record<ModelKey, import("./model-layers").ModelOverrides | null>>;
  taskBindings?: Partial<SettingsV4Models["taskBindings"]>;
};

export type SettingsV4NamespacePatch = {
  [N in SettingsV4Namespace]: {
    namespace: N;
    patch: N extends "models" ? SettingsV4ModelsPatch : Partial<SettingsV4[N]>;
  };
}[SettingsV4Namespace];

export type SettingsV4UpdateInput = SettingsV4NamespacePatch & {
  expectedRevision: SettingsRevision;
};

export interface SettingsV4Snapshot {
  version: 4;
  revision: SettingsRevision;
  settings: SettingsV4;
}

export type SettingsV4UpdateResult =
  | { ok: true; snapshot: SettingsV4Snapshot }
  | { ok: false; code: "revision_conflict"; latest: SettingsV4Snapshot; message: string };

export interface SettingsV4ChangedNotification {
  revision: SettingsRevision;
  changedNamespaces: SettingsV4Namespace[];
}

/**
 * Settings v2 迁移期 renderer 视图。
 *
 * settings.json 已使用纯 v2 结构；旧字段只为 Plan 4/5 尚未迁移的消费方并行保留，
 * 不再作为持久化事实来源。消费方迁移完成后删除该兼容层并直接使用 AppSettingsV2。
 */
export interface AppSettings extends Omit<AppSettingsV1, "version" | "providers"> {
  /** 生产返回 2；测试/旧 renderer fixture 在 Plan 5 前仍允许 1。 */
  version: 1 | 2;
  providers: Record<LegacySettingsProviderId, ProviderSettingsView> &
    Partial<Record<Exclude<LlmProviderId, LegacySettingsProviderId>, ProviderSettingsView>>;
  installedModels?: Partial<Record<ModelKey, InstalledModelSettings>>;
  customModels?: Partial<Record<ModelKey, ModelDefinition>>;
  taskModels?: TaskModelSettings;
  /** 迁移期可选，旧测试 fixture 缺失时 renderer 使用内置默认值。 */
  imageGeneration?: ImageGenerationSettingsView;
  /** 旧测试 fixture 缺失时 renderer 使用内置快捷键默认值。 */
  shortcuts?: ShortcutsSettings;
}

// ─── IPC 输入 / 输出 ───

export type SettingsUpdateInput = Partial<{
  defaultModelId: ModelId | null;
  agent: Partial<AgentSettings>;
  skills: Partial<SkillsSettings>;
}>;

export type SettingsV2UpdateInput = Partial<{
  providers: Partial<Record<LlmProviderId, Partial<ProviderConnectionSettings>>>;
  installedModels: Partial<Record<ModelKey, Partial<InstalledModelSettings>>>;
  customModels: Partial<Record<ModelKey, ModelDefinition | null>>;
  taskModels: Partial<TaskModelSettings>;
  agent: Partial<AgentSettingsV2>;
  skills: Partial<SkillsSettings>;
  imageGeneration: Partial<Pick<ImageGenerationSettingsView, "baseUrl" | "model">>;
  shortcuts: Partial<{ quickOpen: Partial<ShortcutsSettings["quickOpen"]> }>;
}>;

export type QuickOpenShortcutUpdateInput = Partial<{
  enabled: boolean;
  accelerator: string;
  target: QuickOpenTarget;
}>;

export type QuickOpenShortcutStatus = {
  registered: boolean;
  accelerator: string;
  error?: string;
};

export type QuickOpenShortcutUpdateResult =
  | { ok: true; settings: AppSettings; status: QuickOpenShortcutStatus }
  | { ok: false; settings: AppSettings; status: QuickOpenShortcutStatus; error: string };

/** main 在快捷键触发后记录的待消费请求；渲染层只判断有无。 */
export type QuickOpenRequest = {
  requestedAt: string;
};

export type AgentSystemPromptFile = {
  path: string;
  content: string;
};

export type WriteAgentSystemPromptInput = {
  content: string;
};

export type SetProviderKeyInput = {
  provider: SecretProviderId;
  apiKey: string;
};

export type SetProviderKeyResult = {
  ok: boolean;
  /** 仅在失败时给出（如凭据文件不可写）；不包含任何明文密钥。 */
  error?: string;
};

export type ClearProviderKeyInput = {
  provider: SecretProviderId;
};

export type ClearProviderKeyResult = {
  ok: boolean;
};

export type UpdateImageGenerationSettingsInput = {
  /** 缺省表示保留现有密钥；空白字符串视为无效输入。 */
  apiKey?: string;
  baseUrl: string;
  model: string;
};

export type UpdateImageGenerationSettingsResult = {
  ok: boolean;
  settings?: ImageGenerationSettingsView;
  error?: string;
};

export type TestConnectionInput = {
  provider: ProviderId;
};

export type TestConnectionResult = {
  ok: boolean;
  /** 面向用户的脱敏提示文案，绝不包含明文密钥。 */
  message: string;
  detail?: string;
};

/**
 * 搜索供应商用量查询结果。
 * 目前只有 Tavily 提供公开的用量接口（GET /usage）；TinyFish 搜索免费（限速），
 * 智谱 / Exa 无公开用量 API，UI 侧展示静态计费说明。
 */
export type SearchUsageResult = {
  ok: boolean;
  tavily?: {
    /** 当前计费周期已用 credits（账户级） */
    planUsage: number;
    /** 当前套餐 credits 上限；null = 无限制 */
    planLimit: number | null;
  };
  /** 查询失败时的脱敏提示。 */
  error?: string;
};
