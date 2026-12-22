import { DEEPSEEK_FLASH_ALIASES, DEEPSEEK_FLASH_KEY, deepSeekPeakPricing } from "./deepseek-model-facts";
import type { ProviderId } from "./provider-config";

export type LegacyModelId =
  | "deepseek-v4-flash"
  | "deepseek-v4-pro"
  | "kimi-k2.6"
  | "kimi-k2.7-code";

/** @deprecated 新配置使用 provider-qualified ModelKey；该别名只保留现有消费者兼容。 */
export type ModelId = LegacyModelId;
export type ModelKey = `${ProviderId}:${string}`;
export type ModelSelectionId = ModelKey | LegacyModelId;

export type ModelApi = "openai-completions" | "openai-responses" | "anthropic-messages";
export type ModelProvider = Extract<ProviderId, "deepseek" | "kimi">;
export type ModelInputKind = "text" | "image";
export type ModelVisibility = "public" | "internal";
export type ModelSource = "builtin" | "curated" | "provider-catalog" | "custom";
export type ModelToolUseCapability = "verified" | "declared" | "unsupported" | "unknown";
export const MODEL_SPEEDS = ["default", "fast"] as const;
export type ModelSpeed = (typeof MODEL_SPEEDS)[number];
export const MODEL_REASONING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type ModelReasoningEffort = (typeof MODEL_REASONING_EFFORTS)[number];

export type ModelPricing = {
  currency: "USD" | "CNY";
  inputCacheHitPerMillion: number;
  inputCacheMissPerMillion: number;
  inputCacheWritePerMillion?: number;
  outputPerMillion: number;
  reasoningPerMillion?: number;
};

export interface ModelSpec {
  id: ModelId;
  label: string;
  /** API protocol family. It selects the LLM service / message conversion path. */
  api: ModelApi;
  /** Provider brand / endpoint owner. It selects credentials and default base URL. */
  provider: ModelProvider;
  apiModel: string;
  defaultBaseUrl: string;
  thinkingDefault: boolean;
  supportsThinkingToggle: boolean;
  reasoning: boolean;
  reasoningEfforts?: ModelReasoningEffort[];
  reasoningDefaultEffort?: ModelReasoningEffort;
  input: ModelInputKind[];
  contextWindow: number;
  maxTokens: number;
  visibility: ModelVisibility;
  pricing?: ModelPricing;
}

export interface ModelCapabilities {
  /** Absent when this installation does not offer speed selection. */
  defaultSpeed?: ModelSpeed;
  input: ModelInputKind[];
  toolUse: ModelToolUseCapability;
  reasoning: boolean;
  thinkingToggle: boolean;
  /** undefined = provider catalog does not expose effort control; null = all normalized efforts are accepted. */
  reasoningEfforts?: ModelReasoningEffort[] | null;
  reasoningDefaultEffort?: ModelReasoningEffort;
  reasoningMandatory?: boolean;
}

export interface ModelDefinition {
  reasoningConfig?: import("./custom-model-reasoning").CustomModelReasoning;
  key: ModelKey;
  provider: ProviderId;
  api: ModelApi;
  apiModel: string;
  label: string;
  source: ModelSource;
  contextWindow: number | null;
  maxTokens: number | null;
  thinkingDefault: boolean;
  capabilities: ModelCapabilities;
  /** Optional provider-specific model names used when reasoning effort is encoded in `model`. */
  requestModelByReasoningEffort?: Partial<Record<ModelReasoningEffort, string>>;
  /** Provider-local catalog grouping such as `codex` or `grok`. */
  family?: string;
  pricing?: ModelPricing;
  catalogUpdatedAt?: string;
  /** 连接 /models 返回的字段（服务商数据层），刷新模型列表时更新。 */
  providerFacts?: import("./model-layers").ModelFacts;
  /** 只在 ModelStoreService 的快照里出现：这一份 definition 是按哪些有效值算出来的。不落盘。 */
  effective?: import("./model-layers").EffectiveModel;
}

export const MODEL_REGISTRY: Record<ModelId, ModelSpec> = {
  "deepseek-v4-flash": {
    id: "deepseek-v4-flash",
    label: "deepseek-flash",
    api: "openai-completions",
    provider: "deepseek",
    apiModel: "deepseek-flash",
    defaultBaseUrl: "https://api.deepseek.com",
    thinkingDefault: true,
    supportsThinkingToggle: true,
    reasoning: true,
    reasoningEfforts: ["low", "high", "max"],
    reasoningDefaultEffort: "high",
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 393_216,
    visibility: "public",
    pricing: deepSeekPeakPricing("deepseek-flash"),
  },
  // Retired ID kept only for legacy session readers; never offered as a separate model.
  "deepseek-v4-pro": {
    id: "deepseek-v4-pro", label: "deepseek-flash", api: "openai-completions", provider: "deepseek",
    apiModel: "deepseek-flash", defaultBaseUrl: "https://api.deepseek.com", thinkingDefault: true,
    supportsThinkingToggle: true, reasoning: true, reasoningEfforts: ["low", "high", "max"], reasoningDefaultEffort: "high",
    input: ["text", "image"], contextWindow: 1_000_000, maxTokens: 393_216, visibility: "internal",
    pricing: deepSeekPeakPricing("deepseek-flash"),
  },
  "kimi-k2.6": {
    id: "kimi-k2.6",
    label: "Kimi K2.6",
    api: "openai-completions",
    provider: "kimi",
    apiModel: "kimi-k2.6",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    thinkingDefault: false,
    supportsThinkingToggle: true,
    reasoning: false,
    input: ["text", "image"],
    contextWindow: 256_000,
    maxTokens: 8192,
    visibility: "public",
    // Model pricing is stored in USD per million tokens. External CNY prices are
    // converted at the boundary before they enter the runtime model registry.
    pricing: {
      currency: "USD",
      inputCacheHitPerMillion: 0.13,
      inputCacheMissPerMillion: 0.95,
      outputPerMillion: 4,
    },
  },
  "kimi-k2.7-code": {
    id: "kimi-k2.7-code",
    label: "Kimi K2.7 Code",
    api: "openai-completions",
    provider: "kimi",
    apiModel: "kimi-k2.7-code",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    thinkingDefault: false,
    supportsThinkingToggle: true,
    reasoning: false,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    visibility: "public",
    pricing: {
      currency: "USD",
      inputCacheHitPerMillion: 0.1805555556,
      inputCacheMissPerMillion: 0.9027777778,
      outputPerMillion: 3.75,
    },
  },
};

export const ALL_MODEL_LIST: ModelSpec[] = Object.values(MODEL_REGISTRY);

/** Public user-facing models. Internal helper models, such as Kimi, stay in MODEL_REGISTRY. */
export const MODEL_LIST: ModelSpec[] = ALL_MODEL_LIST.filter((spec) => spec.visibility === "public");

export const DEFAULT_MODEL_ID: ModelId = "deepseek-v4-flash";

export const LEGACY_MODEL_KEY_MAP: Record<LegacyModelId, ModelKey> = {
  "deepseek-v4-flash": DEEPSEEK_FLASH_KEY,
  "deepseek-v4-pro": DEEPSEEK_FLASH_KEY,
  "kimi-k2.6": "kimi:kimi-k2.6",
  "kimi-k2.7-code": "kimi:kimi-k2.7-code",
};

export const DEFAULT_MODEL_KEY: ModelKey = LEGACY_MODEL_KEY_MAP[DEFAULT_MODEL_ID];

export const BUILTIN_MODEL_REGISTRY: Partial<Record<ModelKey, ModelDefinition>> = Object.fromEntries(
  MODEL_LIST.map((spec) => [
    LEGACY_MODEL_KEY_MAP[spec.id],
    {
      key: LEGACY_MODEL_KEY_MAP[spec.id],
      provider: spec.provider,
      api: spec.api,
      apiModel: spec.apiModel,
      label: spec.label,
      source: "builtin" as const,
      contextWindow: spec.contextWindow,
      maxTokens: spec.maxTokens,
      thinkingDefault: spec.thinkingDefault,
      capabilities: {
        input: [...spec.input],
        toolUse: "verified" as const,
        reasoning: spec.reasoning,
        thinkingToggle: spec.supportsThinkingToggle,
        ...(spec.reasoningEfforts && { reasoningEfforts: [...spec.reasoningEfforts] }),
        ...(spec.reasoningDefaultEffort && { reasoningDefaultEffort: spec.reasoningDefaultEffort }),
      },
      ...(spec.pricing && { pricing: { ...spec.pricing } }),
    } satisfies ModelDefinition,
  ]),
) as Partial<Record<ModelKey, ModelDefinition>>;

export const BUILTIN_MODEL_LIST: ModelDefinition[] = Object.values(BUILTIN_MODEL_REGISTRY).filter(
  (definition): definition is ModelDefinition => Boolean(definition),
);

/**
 * OpenRouter defaults are deliberately small. Catalog metadata was checked against
 * https://openrouter.ai/api/v1/models on 2026-07-24; tool support remains `declared`
 * until a credentialed actspace tool-call smoke promotes a model to `verified`.
 */
export const CURATED_OPENROUTER_MODEL_LIST: ModelDefinition[] = [
  {
    key: "openrouter:google/gemini-3.5-flash-lite",
    provider: "openrouter",
    api: "openai-completions",
    apiModel: "google/gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    source: "curated",
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    thinkingDefault: true,
    capabilities: {
      input: ["text", "image"],
      toolUse: "declared",
      reasoning: true,
      thinkingToggle: true,
      reasoningEfforts: ["minimal", "low", "medium", "high"],
      reasoningDefaultEffort: "medium",
    },
    pricing: {
      currency: "USD",
      inputCacheHitPerMillion: 0.03,
      inputCacheMissPerMillion: 0.3,
      outputPerMillion: 2.5,
    },
    catalogUpdatedAt: "2026-07-24T00:00:00.000Z",
  },
  {
    key: "openrouter:kwaipilot/kat-coder-air-v2.5",
    provider: "openrouter",
    api: "openai-completions",
    apiModel: "kwaipilot/kat-coder-air-v2.5",
    label: "KAT-Coder-Air V2.5",
    source: "curated",
    contextWindow: 256_000,
    maxTokens: 80_000,
    thinkingDefault: false,
    capabilities: { input: ["text"], toolUse: "declared", reasoning: false, thinkingToggle: false },
    pricing: {
      currency: "USD",
      inputCacheHitPerMillion: 0.03,
      inputCacheMissPerMillion: 0.15,
      outputPerMillion: 0.6,
    },
    catalogUpdatedAt: "2026-07-24T00:00:00.000Z",
  },
  {
    key: "openrouter:google/gemini-3.6-flash",
    provider: "openrouter",
    api: "openai-completions",
    apiModel: "google/gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    source: "curated",
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    thinkingDefault: true,
    capabilities: {
      input: ["text", "image"],
      toolUse: "declared",
      reasoning: true,
      thinkingToggle: true,
      reasoningEfforts: ["minimal", "low", "medium", "high"],
      reasoningDefaultEffort: "medium",
    },
    pricing: {
      currency: "USD",
      inputCacheHitPerMillion: 0.15,
      inputCacheMissPerMillion: 1.5,
      outputPerMillion: 7.5,
    },
    catalogUpdatedAt: "2026-07-24T00:00:00.000Z",
  },
];

export const CURATED_OPENROUTER_MODEL_REGISTRY: Partial<Record<ModelKey, ModelDefinition>> =
  Object.fromEntries(CURATED_OPENROUTER_MODEL_LIST.map((definition) => [definition.key, definition]));

export function normalizeModelKey(value: unknown): ModelKey | undefined {
  if (typeof value !== "string") return undefined;
  if (DEEPSEEK_FLASH_ALIASES.some((alias) => value === alias || value === `deepseek:${alias}`)) return DEEPSEEK_FLASH_KEY;
  if (value === "deepseek:deepseek-v4-pro") return DEEPSEEK_FLASH_KEY;
  if (value in LEGACY_MODEL_KEY_MAP) return LEGACY_MODEL_KEY_MAP[value as LegacyModelId];
  const separatorIndex = value.indexOf(":");
  if (separatorIndex <= 0 || separatorIndex === value.length - 1) return undefined;
  const provider = value.slice(0, separatorIndex);
  if (provider !== "deepseek" && provider !== "kimi" && provider !== "openrouter") return undefined;
  return value as ModelKey;
}

export function legacyModelIdFromKey(modelKey: ModelKey): LegacyModelId | undefined {
  return (Object.entries(LEGACY_MODEL_KEY_MAP) as Array<[LegacyModelId, ModelKey]>).find(
    ([, key]) => key === modelKey,
  )?.[0];
}

export function resolveModelDefinition(modelId: ModelSelectionId): ModelDefinition | undefined {
  const key = normalizeModelKey(modelId);
  return key ? BUILTIN_MODEL_REGISTRY[key] : undefined;
}

export function resolveModelDefinitionByApiModel(
  apiModel: string,
  provider?: ProviderId,
): ModelDefinition | undefined {
  if ((!provider || provider === "deepseek") && DEEPSEEK_FLASH_ALIASES.some((alias) => alias === apiModel)) return BUILTIN_MODEL_REGISTRY[DEEPSEEK_FLASH_KEY];
  return BUILTIN_MODEL_LIST.find(
    (definition) => definition.apiModel === apiModel && (!provider || definition.provider === provider),
  );
}

export function resolveModelSpec(modelId?: ModelId): ModelSpec {
  if (modelId && modelId in MODEL_REGISTRY) return MODEL_REGISTRY[modelId];
  return MODEL_REGISTRY[DEFAULT_MODEL_ID];
}

export function isPublicModelId(value: unknown): value is ModelId {
  return typeof value === "string" &&
    value in MODEL_REGISTRY &&
    MODEL_REGISTRY[value as ModelId].visibility === "public";
}

export function resolveModelSpecByApiModel(apiModel: string, provider?: ModelSpec["provider"]): ModelSpec | undefined {
  return ALL_MODEL_LIST.find((spec) => spec.apiModel === apiModel && (!provider || spec.provider === provider));
}
