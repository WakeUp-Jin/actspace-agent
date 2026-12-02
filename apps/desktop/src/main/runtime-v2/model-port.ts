import { usableModelSummary, type ModelApi, type ModelsHostPort, type resolveModelPricing } from "@actspace/shared";

export type DesktopRuntimeResolvedModel = {
  readonly key: string;
  readonly connectionId?: string;
  readonly pricingSnapshot?: import("@actspace/shared").ModelPricingSnapshot | null;
  readonly definition: {
    readonly source?: import("@actspace/shared").ModelSource;
    readonly pricing?: import("@actspace/shared").ModelPricing;
    readonly api: ModelApi;
    readonly provider: string;
    readonly apiModel: string;
    readonly contextWindow: number | null;
    readonly maxTokens?: number | null;
    readonly thinkingDefault?: boolean;
    readonly requestModelByReasoningEffort?: Partial<Record<import("@actspace/shared").ModelReasoningEffort, string>>;
    readonly capabilities?: import("@actspace/shared").ModelCapabilities;
    readonly effective?: Pick<import("@actspace/shared").EffectiveModel, "sources" | "ratesUnsupported">;
  };
  readonly providerRuntime: {
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly transport?: { readonly proxyUrl?: string };
    readonly pricingMultiplier?: number;
    readonly promptCacheMode?: import("@actspace/shared").CustomConnectionPromptCacheMode;
    readonly authScheme?: import("@actspace/shared").CustomConnectionResolvedAuth;
  };
};

export type DesktopRuntimeModelResolution =
  | { readonly ok: true; readonly model: DesktopRuntimeResolvedModel }
  | { readonly ok: false; readonly message: string };

export interface DesktopRuntimeModelPort {
  resolveAutoReviewModel?(requestedMain?: string | null): DesktopRuntimeModelResolution;
  resolveUtilityTaskModel?(requestedMain?: string | null): DesktopRuntimeModelResolution;
  /** 用途表里的思考档位；null = 模型默认。 */
  purposeThinking?(purpose: "utility" | "autoReview" | "vision"): import("@actspace/shared").ThinkingLevel | null;
  resolvePricing?(model: DesktopRuntimeResolvedModel, apiModel: string): import("@actspace/shared").ModelPricingSnapshot | null;
  resolveMainModel(requested?: string | null): DesktopRuntimeModelResolution;
  /** 设置 › 模型 里能用的模型（`ModelStoreService.listUsableModels`）。 */
  listUsableModels?(purpose: "chat"): readonly import("@actspace/shared").UsableModelView[];
  /** 设置里的子智能体默认模型（ModelKey）；null = 跟随父会话。 */
  subagentDefaultModel?(): string | null;
  resolveImageInspectionModel(): DesktopRuntimeModelResolution;
  isDeepseekDeepSearchAvailable?(): boolean;
  isDeepseekDocumentAvailable?(): boolean;
  /** DeepSeek 默认连接的 Key；主进程内使用，每次调用时读取。 */
  getDeepseekApiKey?(): string | undefined;
  getToolEnvironment(): {
    readonly deepseekFetchApiKey?: string;
    readonly searchCredentials: Partial<Record<"zhipu" | "tavily" | "tinyfish" | "exa" | "deepseek", string>>;
    readonly imageGeneration?: { readonly apiKey: string; readonly baseUrl: string; readonly model: string };
  };
}

/** 运行时和 legacy 兜底共用的计价参数。definition.pricing 是快照里算好的最终价（参考价已乘倍率）。 */
export function customConnectionPricingInput(model: DesktopRuntimeResolvedModel, apiModel: string): Parameters<typeof resolveModelPricing>[1] {
  return {
    providerId: model.definition.provider,
    apiModel,
    modelKey: model.key,
    baseUrl: model.providerRuntime.baseUrl ?? "",
    connectionId: model.connectionId,
    multiplier: model.providerRuntime.pricingMultiplier,
    configured: apiModel === model.definition.apiModel ? model.definition.pricing : undefined,
    configuredByUser: model.definition.effective?.sources.rates === "user",
    unsupportedBilling: model.definition.effective?.ratesUnsupported === true,
  };
}

/**
 * `actspace.host.models` for Desktop: the models usable for chat right now.
 * `subagentDefaultModel` reads the 子智能体默认模型 setting on every call (null = follow the parent session).
 */
export function createDesktopModelsHostPort(models: Pick<DesktopRuntimeModelPort, "listUsableModels" | "subagentDefaultModel">): ModelsHostPort {
  return Object.freeze({
    listUsableModels: () => Object.freeze((models.listUsableModels?.("chat") ?? []).map(usableModelSummary)),
    subagentDefaultModel: () => models.subagentDefaultModel?.() ?? null,
  });
}

/** resolveMainModel 内部已用 getConnectionRuntimeConfig 解析用户连接，每次调用都取最新值。 */
export function createDesktopModelConnectionPort(models: Pick<DesktopRuntimeModelPort, "resolveMainModel" | "listUsableModels">): import("@actspace/shared").ModelConnectionPort {
  const connection = (result: DesktopRuntimeModelResolution, requested?: string): import("@actspace/shared").ResolvedModelConnection | undefined => {
    if (!result.ok) return undefined;
    const { definition, providerRuntime } = result.model;
    if (requested && requested !== definition.apiModel && !Object.values(definition.requestModelByReasoningEffort ?? {}).includes(requested)) return undefined;
    if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(definition.api) || !providerRuntime.apiKey?.trim() || !providerRuntime.baseUrl?.trim()) return undefined;
    return { model: requested ?? definition.apiModel, provider: definition.provider, api: definition.api as "openai-completions" | "openai-responses" | "anthropic-messages", baseUrl: providerRuntime.baseUrl, apiKey: providerRuntime.apiKey,
      ...(providerRuntime.authScheme ? { authScheme: providerRuntime.authScheme } : {}),
      ...(providerRuntime.transport?.proxyUrl ? { proxyUrl: providerRuntime.transport.proxyUrl } : {}),
    };
  };
  return Object.freeze({
    resolveDefaultModel: async () => connection(models.resolveMainModel()),
    resolveModel: async (model: string) => {
      const main = connection(models.resolveMainModel(), model);
      if (main) return main;
      for (const usable of models.listUsableModels?.("chat") ?? []) {
        const found = connection(models.resolveMainModel(usable.key), model);
        if (found) return found;
      }
      return undefined;
    },
  });
}
