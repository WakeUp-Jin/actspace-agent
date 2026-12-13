import { expect, it, vi } from "vitest";
import { createHostModelsPort, HostModelRouter } from "../node-ports/model-router.js";
import { NodeLlmAdapter } from "../node-ports/llm-adapter.js";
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
