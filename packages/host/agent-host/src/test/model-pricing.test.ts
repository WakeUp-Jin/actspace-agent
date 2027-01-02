import { expect, it, onTestFinished, vi } from "vitest";
import { addModels } from "@actspace/settings";
import type { LlmPreparedAdapterCall } from "@actspace/llm-service";
import { HostModelRouter } from "../node-ports/model-router.js";
import { fixture } from "../node-ports/test/model-settings.js";

async function relay() {
  const store = await fixture({ id: "relay", type: "openai-completions", baseUrl: "https://relay.example/v1", key: "fixture", models: ["custom"] });
  const key = store.current.models.taskBindings.defaultChat!;
  const router = new HostModelRouter(store, { readArtifact: async () => { throw new Error("unused"); } });
  onTestFinished(() => router.dispose());
  onTestFinished(() => { vi.unstubAllGlobals(); });
  // 12 input = 6 uncached + 4 cache reads + 2 cache writes.
  const usage = { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 2 } };
  const chunk = { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage };
  vi.stubGlobal("fetch", async () => new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
  const prepare = (routeId = "default") => router.prepare({
    request: { requestId: "req", routeId, model: "default", credentialRef: "host-router", messages: [{ role: "user", content: "hi" }], tools: [], options: {} },
    signal: new AbortController().signal,
  });
  return { store, key, prepare };
}

async function bill(call: LlmPreparedAdapterCall) {
  const stream = await call.dispatch({ request: call.request, credential: {}, signal: new AbortController().signal });
  for await (const event of stream) {
    if (event.type === "done") return event.usage;
    if (event.type === "error") throw new Error(event.failure.message);
  }
  throw new Error("Missing provider completion");
}

it("applies a relay multiplier once, preserves prepared prices on retry and uses manual rates unchanged on the next request", async () => {
  const { store, key, prepare } = await relay();
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    models.connections.relay!.defaultPricingMultiplier = 0.5;
    models.definitions[key]!.providerFacts = { rates: { input: 4, output: 16, cacheRead: 1, cacheWrite: 5 } };
  });
  const original = prepare();
  const manual = { input: 1, output: 2, cacheRead: 0.25, cacheWrite: 0.5 };
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    models.overrides = { [key]: { rates: manual } };
  });
  const retry = await bill(original.forAttempt!({ ...original.request, requestId: "retry" }));
  expect(retry.cost).toBeCloseTo(43 / 1_000_000, 12);
  expect(retry.costProvenance?.pricingSnapshot).toMatchObject({
    providerId: "relay", connectionId: "relay", modelKey: key, apiModel: "custom", multiplier: 0.5, rates: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2.5 },
  });
  for (const route of ["default", "utility", "auto-review"]) {
    const current = await bill(prepare(route));
    expect(current.cost).toBeCloseTo(14 / 1_000_000, 12);
    expect(current.costProvenance?.pricingSnapshot?.rates).toEqual(manual);
  }
});

it("retains the unpriced connection multiplier for statistics, including retries", async () => {
  const { store, prepare } = await relay();
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => { models.connections.relay!.defaultPricingMultiplier = 0.5; });
  const original = prepare();
  expect(original.request.modelIdentity).toMatchObject({ connectionId: "relay", pricingMultiplier: 0.5 });
  expect(original.forAttempt!({ ...original.request, requestId: "again" }).request.modelIdentity).toEqual(original.request.modelIdentity);
});

it("leaves missing relay rates unknown and distinguishes them from an explicit zero", async () => {
  const { store, key, prepare } = await relay();
  const missing = prepare();
  const unpriced = await bill(missing);
  expect(unpriced.cost).toBeNull();
  expect(missing.request.modelIdentity).toEqual({ providerId: "relay", connectionId: "relay", modelKey: key });
  expect(unpriced.costProvenance).toEqual({ version: 1, basis: "unknown", reason: "model-price-unavailable", pricingSnapshot: null });
  for (const cacheRead of [null, 0]) {
    await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
      models.overrides = { [key]: { rates: { input: 0, output: 0, cacheWrite: 0, cacheRead } } };
    });
    const usage = await bill(prepare());
    expect(usage.costProvenance?.pricingSnapshot?.rates.cacheRead).toBe(cacheRead);
    expect(usage.cost).toBe(cacheRead);
  }
  const attempt = missing.forAttempt!({ ...missing.request, requestId: "retry", modelIdentity: undefined });
  expect(attempt.request.modelIdentity).toEqual(missing.request.modelIdentity);
  const retry = await bill(attempt);
  expect(retry.costProvenance).toEqual(unpriced.costProvenance);
});

it("uses the selected catalog alias after clearing a manual price and respects unsupported provider tariffs", async () => {
  const { store, key, prepare } = await relay();
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    models.connections.relay!.defaultPricingMultiplier = 0.25;
    models.overrides = { [key]: { canonical: "claude-sonnet-5", rates: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } } };
  });
  expect((await bill(prepare())).costProvenance?.pricingSnapshot?.rates.input).toBe(1);
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    delete models.overrides![key]!.rates;
  });
  expect((await bill(prepare())).costProvenance?.pricingSnapshot?.rates.input).toBe(0.5);
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    models.definitions[key]!.providerFacts = { rates: { input: 3, output: 4, cacheRead: 2, cacheWrite: 1 }, ratesUnsupported: true };
  });
  expect(await bill(prepare())).toMatchObject({ cost: null, costProvenance: { reason: "unsupported-billing-rule" } });
});

it("keeps prices separate when utility and chat use the same API model on different connections", async () => {
  const { store, key, prepare } = await relay();
  await addModels(store, { id: "other", type: "openai-completions", baseUrl: "https://other.example/v1", key: "fixture", models: ["custom"] }, store.revision);
  await store.commit(store.revision, ["models"], ({ settings: { models } }) => {
    const other = Object.values(models.definitions).find(def => def && models.installed[def.key]?.connectionId === "other")!;
    models.taskBindings.utility = other.key;
    models.overrides = {
      [key]: { rates: { input: 2, output: 4, cacheRead: 0, cacheWrite: 0 } },
      [other.key]: { rates: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
    };
  });
  expect((await bill(prepare())).cost).toBeCloseTo(24 / 1_000_000, 12);
  const utility = await bill(prepare("utility"));
  expect(utility.cost).toBeCloseTo(12 / 1_000_000, 12);
  expect(utility.costProvenance?.pricingSnapshot?.connectionId).toBe("other");
});
