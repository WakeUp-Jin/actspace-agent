import { expect, it, onTestFinished, vi } from "vitest";
import { createHostModelsPort, HostModelRouter } from "../node-ports/model-router.js";
import { NodeLlmAdapter } from "../node-ports/llm-adapter.js";
import { BUILTIN_MODEL_CATALOG } from "@actspace/shared/model-catalog-data";
import { fixture } from "../node-ports/test/model-settings.js";
it("selects model-specific credentials for each request without sharing provider keys", async () => {
  const seen: unknown[] = [];
  const prepare = vi.spyOn(NodeLlmAdapter.prototype, "prepare").mockImplementation(input => ({ request: input.request, dispatch: async input => { seen.push(input.credential); return (async function* () {})(); } }));
  const config = await fixture({ id: "a", type: "openai-completions", baseUrl: "https://a.example", key: "key-a", models: ["m"] },
    { id: "b", type: "openai-completions", baseUrl: "https://b.example", key: "key-b", models: ["n"] });
  const router = new HostModelRouter(config, { readArtifact: async () => { throw new Error("unused"); } });
  try {
    await router.dispatch({ request: { model: "b/n" }, signal: new AbortController().signal, credential: { apiKey: "wrong" } } as never);
    await router.dispatch({ request: { model: "a/m" }, signal: new AbortController().signal, credential: { apiKey: "wrong" } } as never);
    expect(seen).toEqual([{ apiKey: "key-b", baseUrl: "https://b.example" }, { apiKey: "key-a", baseUrl: "https://a.example" }]);
    expect(() => router.prepare({ request: { model: "unknown" } } as never)).toThrow("not published");
  } finally { prepare.mockRestore(); await router.dispose(); }
});

it("switches all three routes atomically while a prepared attempt keeps its original binding", async () => {
  const seen: string[] = [];
  const prepare = vi.spyOn(NodeLlmAdapter.prototype, "prepare").mockImplementation(input => ({
    request: input.request,
    dispatch: async dispatch => { seen.push(input.request.model + "@" + dispatch.credential.apiKey); return (async function* () {})(); },
  }));
  const store = await fixture({ id: "one", type: "openai-completions", baseUrl: "https://a.example", key: "old", models: ["a","b","c"] });
  const router = new HostModelRouter(store, { readArtifact: async () => { throw new Error("unused"); } });
  const request = (routeId: string) => router.prepare({ request: { routeId, model: "default" } } as never);
  const send = async (routeId: string) => request(routeId).dispatch({} as never);
  try {
    const original = request("default");
    await send("utility"); await send("auto-review");
    await store.commit(store.revision, ["models"], ({settings: {models}}) => {
      const [a,b,c] = Object.values(models.definitions).map(def => def!.key);
      Object.assign(models.taskBindings, { defaultChat: b, utility: c, autoReview: a });
    }, { "connection:one": "new" });
    await send("default"); await send("utility"); await send("auto-review");
    await original.dispatch({} as never);
    expect(seen).toEqual(["a@old","a@old","b@new","c@new","a@new","a@old"]);
  } finally { prepare.mockRestore(); await router.dispose(); }
});

it("pins the Anthropic connection setting per request, including retries after a settings change", async () => {
  const store = await fixture({ id: "relay", type: "anthropic-messages", baseUrl: "https://relay.example", key: "k", models: ["claude"] });
  const router = new HostModelRouter(store, { readArtifact: vi.fn() });
  onTestFinished(() => router.dispose());
  const prepare = (cacheRetention?: "short" | "long") => router.prepare({
    request: { routeId: "default", requestId: "first", model: "default", credentialRef: "fixture", messages: [], tools: [], options: { cacheRetention } },
    signal: new AbortController().signal,
  });
  const set = (mode: "off" | "short" | "long") => store.commit(store.revision, ["models"], ({ settings }) => {
    settings.models.connections.relay!.promptCacheMode = mode;
  });
  expect(prepare("long").request.options.cacheRetention).toBe("long");
  expect(prepare().request.options.cacheRetention).toBe("short");
  await set("off");
  const original = prepare("long");
  expect(original.request.options.cacheRetention).toBe("none");
  await set("long");
  expect(prepare("short").request.options.cacheRetention).toBe("long");
  expect(original.forAttempt!({ ...original.request, requestId: "retry" }).request.options.cacheRetention).toBe("none");
  await set("short");
  expect(prepare("long").request.options.cacheRetention).toBe("short");
});

it("refreshes public model availability when a credential disappears", async () => {
  const store = await fixture({ id: "one", type: "openai-completions", baseUrl: "https://fixture.invalid", key: "fixture-key", models: ["a"] });
  const port = createHostModelsPort(store);
  const first = port.listUsableModels();
  expect(first).toHaveLength(1);
  expect(JSON.stringify(first)).not.toContain("fixture-key");
  await store.commit(store.revision, ["models"], () => {}, { "connection:one": null });
  expect(port.listUsableModels()).toEqual([]);
  expect(first).toHaveLength(1);
});

/** Effective model facts reach every prepared request: user override > provider facts > catalog. */
async function prepared(models: string[]) {
  const calls: { request: any; facts: any }[] = [];
  const prepare = vi.spyOn(NodeLlmAdapter.prototype, "prepare").mockImplementation(function (input, facts) {
    calls.push({ request: input.request, facts });
    return { request: input.request, dispatch: async () => (async function* () {})() };
  });
  const store = await fixture({ id: "one", type: "openai-completions", baseUrl: "https://a.example", key: "k", models });
  const router = new HostModelRouter(store, { readArtifact: async () => { throw new Error("unused"); } });
  onTestFinished(async () => { prepare.mockRestore(); await router.dispose(); });
  const keys = Object.values(store.current.models.definitions).map(def => def!.key);
  const send = (model = "default") => { router.prepare({ request: { routeId: "default", model, contextWindow: null } } as never); return calls.at(-1)!; };
  const change = (fn: (models: any) => void) => store.commit(store.revision, ["models"], ({ settings }) => fn(settings.models));
  return { send, change, keys };
}

it("takes contextWindow and capacity facts from provider facts when the definition has none", async () => {
  const { send, change, keys } = await prepared(["custom-model"]);
  expect(send().request.contextWindow).toBeNull();
  await change(models => { models.definitions[keys[0]].providerFacts = { contextWindow: 1_048_576, maxOutput: 393_216, input: ["text", "image"] }; });
  const call = send();
  expect(call.request.contextWindow).toBe(1_048_576);
  expect(call.facts).toMatchObject({ contextWindow: 1_048_576, maxTokens: 393_216, input: ["text", "image"] });
  expect(call.facts.reasoning).toBeUndefined();
});

it("takes contextWindow from the built-in catalog for a catalog model", async () => {
  const entry = BUILTIN_MODEL_CATALOG.entries.find(e => e.contextWindow && e.maxOutput && !/[/:]/.test(e.apiModel))!;
  const { send } = await prepared([entry.apiModel]);
  const call = send();
  expect(call.request.contextWindow).toBe(entry.contextWindow);
  expect(call.facts).toMatchObject({ contextWindow: entry.contextWindow, maxTokens: entry.maxOutput });
  expect(call.facts.reasoning).toBe(entry.reasoning);
});

it("prefers user overrides over provider facts and catalog, and follows later settings changes", async () => {
  const entry = BUILTIN_MODEL_CATALOG.entries.find(e => e.contextWindow && !/[/:]/.test(e.apiModel))!;
  const { send, change, keys } = await prepared([entry.apiModel]);
  await change(models => { models.definitions[keys[0]].providerFacts = { contextWindow: 555_000 }; });
  expect(send().request.contextWindow).toBe(555_000);
  await change(models => { models.overrides = { [keys[0]]: { contextWindow: 123_456, maxOutput: 7_777, input: ["text"] } }; });
  const call = send();
  expect(call.request.contextWindow).toBe(123_456);
  expect(call.request.maxOutputTokens).toBe(7_777);
  expect(call.facts).toMatchObject({ maxTokens: 7_777, input: ["text"] });
});

it("keeps contextWindow null when no layer knows it, and unknown input out of the facts", async () => {
  const { send } = await prepared(["no-such-model-xyz"]);
  const call = send();
  expect(call.request.contextWindow).toBeNull();
  expect(call.facts).toEqual({ contextWindow: null, maxTokens: null });
});

it("scopes default speed and session overrides to a single installation", async () => {
  const store = await fixture({ id: "a", type: "openai-completions", baseUrl: "https://a.example", key: "ka", models: ["alias"] },
    { id: "b", type: "openai-responses", baseUrl: "https://b.example", key: "kb", models: ["alias"] });
  const router = new HostModelRouter(store, { readArtifact: vi.fn() });
  onTestFinished(() => router.dispose());
  const key = Object.values(store.current.models.definitions).find(def => def && store.current.models.installed[def.key]?.connectionId === "a")!.key;
  const prepare = (model: string, speed?: "default" | "fast") => router.prepare({
    request: { routeId: "default", requestId: "s", model, credentialRef: "fixture", messages: [], tools: [], options: { speed } },
    signal: new AbortController().signal,
  });
  await store.commit(store.revision, ["models"], ({ settings }) => {
    settings.models.overrides = { [key]: { fast: true, defaultSpeed: "fast" } };
  });
  const fast = prepare("a/alias");
  expect(fast.request.options.speed).toBe("fast");
  expect(prepare("a/alias", "default").request.options.speed).not.toBe("fast");
  expect(prepare("b/alias", "fast").request.options.speed).not.toBe("fast");
  await store.commit(store.revision, ["models"], ({ settings }) => { settings.models.overrides = {}; });
  expect(prepare("a/alias", "fast").request.options.speed).not.toBe("fast");
  expect(fast.forAttempt!({ ...fast.request, requestId: "retry" }).request.options.speed).toBe("fast");
});
