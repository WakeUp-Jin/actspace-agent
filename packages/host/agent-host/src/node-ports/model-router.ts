import { ModelSettingsView } from "@actspace/llm-service";
import { usableModelSummary, type ModelsHostPort } from "@actspace/shared";
import type { ServiceSettings } from "@actspace/settings";
import type { LlmAdapter, LlmAdapterDispatchInput, LlmAdapterPrepareInput, LlmPreparedAdapterCall, LlmRouteRegistration } from "@actspace/llm-service";
import type { ResolvedModelConnection } from "@actspace/shared";
import { NodeLlmAdapter } from "./llm-adapter.js";
import { connectionTable, type ModelSettings } from "./model-connection.js";

type Options = { mock?: boolean; readArtifact: ConstructorParameters<typeof NodeLlmAdapter>[0]["readArtifact"] };
function prepareTable(input: Parameters<typeof connectionTable>, options: Options, pool: Map<string, NodeLlmAdapter>) {
  const table = connectionTable(...input);
  const adapters = new Map<ResolvedModelConnection, NodeLlmAdapter>();
  for (const entry of new Set(table.byKey.values())) {
    // No keys in the cache. The provider port is immutable, credentials stay on the prepared attempt.
    const key = JSON.stringify([entry.model, entry.provider, entry.api, entry.baseUrl, entry.authScheme, entry.proxyUrl]);
    let adapter = pool.get(key);
    if (!adapter) {
      adapter = new NodeLlmAdapter({ mock: !!options.mock, model: entry.model,
      provider: { providerId: entry.provider, route: entry.api, baseUrl: entry.baseUrl, authScheme: entry.authScheme, proxyUrl: entry.proxyUrl },
      readArtifact: options.readArtifact });
      pool.set(key, adapter);
    }
    adapters.set(entry, adapter);
  }
  return { table, adapters, catalog: input[2], connections: input[0].models.connections };
}

/** All three routes switch in one synchronous commit. Prepared attempts retain their original binding. */
export class HostModelRouter implements LlmAdapter {
  readonly adapterVersion = "actspace.host-model-router.v2";
  readonly #pool = new Map<string, NodeLlmAdapter>();
  #active: ReturnType<typeof prepareTable>;
  readonly #unsubscribe: () => void;
  constructor(store: ModelSettings, options: Options) {
    this.#active = prepareTable([store.current, id => store.read("connection", id), store.modelCatalog], options, this.#pool);
    this.#unsubscribe = store.prepareModels((settings, read, catalog) => {
      const next = prepareTable([settings, read, catalog], options, this.#pool);
      return () => { this.#active = next; };
    });
  }
  prepare(input: LlmAdapterPrepareInput): LlmPreparedAdapterCall {
    const { table, adapters, catalog, connections } = this.#active;
    const entry = table.resolve(input.request.model, input.request.routeId);
    if (!entry) throw new Error(table.main ? "Model is not published by this Host" : "This Host has no model configured; add one with actspace-agent model add.");
    const { pricing, modelFacts, defaultSpeed } = table.factsOf(entry)!;
    const modelIdentity = Object.freeze({
      providerId: pricing.providerId, connectionId: entry.provider, modelKey: pricing.modelKey,
      ...(!pricing.configured && pricing.multiplier !== undefined && pricing.multiplier !== 1 ? { pricingMultiplier: pricing.multiplier } : {}),
    });
    // One lookup per prepared call. The pooled adapter stays independent of settings and retries keep these options.
    let options = input.request.options;
    // A stale session selection cannot enable Fast on a different or disabled installation.
    if (defaultSpeed || options?.speed) {
      const { speed, ...rest } = options ?? {};
      options = Object.freeze(defaultSpeed && (speed ?? defaultSpeed) === "fast" ? { ...rest, speed: "fast" as const } : rest);
    }
    if (entry.api === "anthropic-messages") {
      const mode = connections[entry.provider]?.promptCacheMode;
      const cacheRetention = mode === "off" ? "none" : mode ?? options.cacheRetention ?? "short";
      options = Object.freeze({ ...options, cacheRetention });
    }
    const prepared = adapters.get(entry)!.prepare({ ...input, request: { ...input.request, options, model: entry.model, contextWindow: modelFacts.contextWindow } }, modelFacts, pricing, catalog);
    const bind = (call: LlmPreparedAdapterCall): LlmPreparedAdapterCall => ({
      request: Object.freeze({ ...call.request, modelIdentity }),
      dispatch: dispatch => call.dispatch({ ...dispatch, credential: { apiKey: entry.apiKey, baseUrl: entry.baseUrl } }),
      forAttempt: call.forAttempt ? request => bind(call.forAttempt!(request)) : undefined,
    });
    return bind(prepared);
  }
  dispatch(input: LlmAdapterDispatchInput) { return this.prepare({ request: input.request, signal: input.signal }).dispatch(input); }
  async dispose(): Promise<void> {
    this.#unsubscribe();
    await Promise.all([...this.#pool.values()].map(adapter => adapter.dispose()));
  }
}
export function createHostModelRoutes(store: ModelSettings, options: Options): LlmRouteRegistration[] {
  const adapter = new HostModelRouter(store, options);
  return ["default", "utility", "auto-review"].map(routeId => ({
    routeId, providerId: "host", modelPattern: "*", credentialRef: "host-router", defaults: {}, adapter,
  }));
}

export function createHostModelsPort(store: ServiceSettings): ModelsHostPort {
  const view = new ModelSettingsView(store);
  let cache: { revision: string; catalog: ServiceSettings["modelCatalog"]; items: ReturnType<ModelsHostPort["listUsableModels"]> } | undefined;
  const listUsableModels = () => {
    if (cache?.revision !== store.revision || cache.catalog !== store.modelCatalog) {
      cache = { revision: store.revision, catalog: store.modelCatalog, items: Object.freeze(view.usable("chat").map(model => Object.freeze(usableModelSummary(model)))) };
    }
    return cache.items;
  };
  return {
    listUsableModels,
    subagentDefaultModel: () => {
      const id = store.current.models.taskBindings.subagentDefaultModel;
      return id && listUsableModels().some(m => m.key === id) ? id : null;
    },
  };
}
