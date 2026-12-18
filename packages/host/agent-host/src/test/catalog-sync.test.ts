import { mkdir, readFile, writeFile } from "node:fs/promises";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { homePath } from "@actspace/shared";
import { ModelSettingsView } from "@actspace/llm-service";
import { ServiceSettings } from "@actspace/settings";
import { fixture } from "../node-ports/test/model-settings.js";
import { createHostModelsPort, HostModelRouter } from "../node-ports/model-router.js";
import { startCatalogSync } from "../catalog-sync.js";

const day = 86_400_000;
const source = (id: string, context = 777_000) => Response.json({ openai: { models: {
  [id]: { id, name: "New model", limit: { context }, reasoning: true, cost: { input: 1, output: 2 } },
  "gpt-6.1-sol": { id: "gpt-6.1-sol", cost: { input: 999, output: 999 } },
} } });
const relay = () => Response.json({ data: [{ id: "vendor/new-relay", context_length: 30000 }] });
const url = "https://models.dev/api.json";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("updates live settings, routes and usable models, then reuses cache across restarts without writing settings", async () => {
  const store = await fixture({ id: "one", type: "openai-completions", baseUrl: "https://fixture.invalid", key: "dummy", models: ["future-model", "private-name"] });
  const router = new HostModelRouter(store, { mock: true, readArtifact: async () => { throw new Error(); } });
  onTestFinished(() => router.dispose());
  const request = () => router.prepare({ request: { routeId: "default", model: "one/future-model" } } as never).request;
  const view = new ModelSettingsView(store), port = createHostModelsPort(store);
  const before = request(), list = port.listUsableModels(), snapshot = store.snapshot();
  const locked = view.catalog().entries.find(e => e.apiModel === "gpt-6.1-sol");
  const listener = vi.fn();
  store.subscribe(listener);
  expect(before.contextWindow).toBeNull();
  const fetcher = vi.fn(async (address: string) => address === url ? source("future-model") : relay());
  vi.stubGlobal("fetch", fetcher);
  const stop = await startCatalogSync(store, vi.fn());
  onTestFinished(stop);
  await vi.waitFor(() => expect(request().contextWindow).toBe(777_000));
  expect(before.contextWindow).toBeNull();
  expect(port.listUsableModels()).not.toBe(list);
  expect(view.usable("chat").find(m => m.apiModel === "future-model")?.label).toBe("New model");
  expect(view.usable("chat").find(m => m.apiModel === "private-name")?.contextWindow).toBeNull();
  expect(view.catalog().entries.find(e => e.apiModel === "gpt-6.1-sol")).toEqual(locked);
  expect(listener).toHaveBeenCalledWith({ revision: snapshot.revision, changedNamespaces: ["models"] });
  expect(store.snapshot()).toEqual(snapshot);
  await store.commit(snapshot.revision, ["models"], ({ settings: { models } }) => {
    const key = models.taskBindings.defaultChat!;
    models.overrides = { [key]: { contextWindow: 456_000 } };
  });
  expect(request().contextWindow).toBe(456_000);
  await stop();
  const cache = await readFile(homePath(store.root, "cache", "model-catalog.json"), "utf8");
  expect(cache).not.toMatch(/private-name|dummy|fixture.invalid/);
  const reopened = await ServiceSettings.open(store.root, async () => {});
  onTestFinished(() => reopened.dispose());
  const close = await startCatalogSync(reopened, vi.fn());
  onTestFinished(close);
  expect(new ModelSettingsView(reopened).usable("chat")[0]).toMatchObject({ contextWindow: 456_000, label: "New model" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("retries only the failed source and keeps running daily, including after a corrupt cache", async () => {
  const store = await fixture();
  await mkdir(homePath(store.root, "cache"), { recursive: true });
  await writeFile(homePath(store.root, "cache", "model-catalog.json"), '{"version":1,"checked":{},"entries":[{}]}');
  vi.useFakeTimers();
  const fetcher = vi.fn(async (address: string) => address === url ? source("next", 1234) : relay())
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetcher);
  const stop = await startCatalogSync(store, vi.fn());
  onTestFinished(stop);
  const has = (name: string) => store.modelCatalog.entries.find(row => row.apiModel === name);
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(has("vendor/new-relay")).toBeDefined());
  expect(has("next")).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  await vi.waitFor(() => expect(has("next")?.contextWindow).toBe(1234));
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[2][0]).toBe(url);
  await vi.advanceTimersByTimeAsync(day - 16 * 60_000);
  expect(fetcher).toHaveBeenCalledTimes(3);
  fetcher.mockImplementation(async address => address === url ? source("next", 9000) : Response.json({ data: [{ id: "tomorrow" }] }));
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(has("tomorrow")).toBeDefined());
  expect(fetcher).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  expect(fetcher).toHaveBeenCalledTimes(5);
  await stop();
  expect(has("next")?.contextWindow).toBe(1234);
  expect(has("vendor/new-relay")).toBeDefined();
  await vi.advanceTimersByTimeAsync(day);
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it("keeps stale facts when offline and cancels in-flight requests at shutdown", async () => {
  const store = await fixture();
  await mkdir(homePath(store.root, "cache"), { recursive: true });
  const path = homePath(store.root, "cache", "model-catalog.json");
  const stale = JSON.stringify({ version: 1, checked: { openrouter: Date.now() - day }, entries: [
    { ...store.modelCatalog.entries[0], apiModel: "stale-model" },
  ] });
  await writeFile(path, stale);
  vi.useFakeTimers();
  const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetcher);
  const stop = await startCatalogSync(store, vi.fn());
  onTestFinished(stop);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(store.modelCatalog.entries.some(e => e.apiModel === "stale-model")).toBe(true);
  const cancelled = vi.fn();
  fetcher.mockImplementation((_address, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { cancelled(); reject(signal.reason); });
  }));
  await vi.advanceTimersByTimeAsync(day);
  expect(fetcher).toHaveBeenCalledTimes(4);
  await stop();
  expect(cancelled).toHaveBeenCalledTimes(2);
  expect(await readFile(path, "utf8")).toBe(stale);
});
