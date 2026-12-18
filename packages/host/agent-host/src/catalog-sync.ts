import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { CATALOG_PROVIDERS, catalogEntryKey, homePath, mergeModelCatalog, normalizeModelCatalog,
  type CatalogSource, type ModelCatalogEntry } from "@actspace/shared";
import { BUILTIN_MODEL_CATALOG } from "@actspace/shared/model-catalog-data";
import type { ServiceSettings } from "@actspace/settings";
import { writeDurableJson } from "./storage.js";

const urls = { "models.dev": "https://models.dev/api.json", openrouter: "https://openrouter.ai/api/v1/models" };
const sources = Object.keys(urls) as CatalogSource[];
const day = 24 * 60 * 60_000;
const retry = 15 * 60_000;
const maxBytes = 32 * 1024 * 1024;
type Checks = Partial<Record<CatalogSource, number>>;
type Cache = { version: 1; checked: Checks; entries: ModelCatalogEntry[] };

function validEntry(row: ModelCatalogEntry) {
  const number = (n: number | null) => n === null || (Number.isFinite(n) && n >= 0);
  return row && (row.source === "models.dev" ? CATALOG_PROVIDERS.includes(row.sourceProviderId)
    : row.source === "openrouter" && row.sourceProviderId === "openrouter")
    && typeof row.apiModel === "string" && row.apiModel.trim() && row.apiModel.length <= 512
    && typeof row.name === "string" && row.name.length <= 512 && row.currency === "USD"
    && typeof row.reasoning === "boolean" && typeof row.unsupportedBilling === "boolean"
    && Array.isArray(row.input) && row.input.every(v => typeof v === "string")
    && number(row.contextWindow) && number(row.maxOutput) && row.rates
    && [row.rates.input, row.rates.output, row.rates.cacheRead, row.rates.cacheWrite].every(number);
}

async function download(source: CatalogSource, signal: AbortSignal) {
  const response = await fetch(urls[source], { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Catalog unavailable");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("Catalog too large");
    }
    chunks.push(value);
  }
  const rows = normalizeModelCatalog(source, JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (!rows.every(validEntry)) throw new Error("Invalid catalog");
  return rows;
}

/** Only the desktop-owned Host starts this job. Startup awaits local cache, never the network. */
export async function startCatalogSync(store: ServiceSettings, log: (message: string) => void) {
  const path = homePath(store.root, "cache", "model-catalog.json");
  const controller = new AbortController();
  const { signal } = controller;
  const builtin = new Set(BUILTIN_MODEL_CATALOG.entries.map(catalogEntryKey));
  let checked: Checks = {};
  const next = { "models.dev": 0, openrouter: 0 };
  let timer: ReturnType<typeof setTimeout>;
  let pending: Promise<void> | undefined;

  async function merge(rows: ModelCatalogEntry[], checks?: Checks) {
    const { entries, report } = mergeModelCatalog(store.modelCatalog.entries, rows, []);
    if (checks) {
      // Only keep additions. New releases always win over older local cache entries.
      const cache: Cache = { version: 1, checked: checks, entries: entries.filter(row => !builtin.has(catalogEntryKey(row))) };
      if (Buffer.byteLength(JSON.stringify(cache)) > maxBytes) throw new Error("Catalog cache too large");
      await writeDurableJson(path, cache);
    }
    if (!report.added.length || signal.aborted) return;
    const contentHash = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
    await store.publishModelCatalog({ schemaVersion: 1, generatedAt: new Date().toISOString(), contentHash, entries });
    log(`Model catalog ${checks ? "added" : "loaded from cache"} ${report.added.length} entries`);
  }

  try {
    if ((await stat(path)).size > maxBytes) throw new Error("Catalog cache too large");
    const cache: Cache = JSON.parse(await readFile(path, "utf8"));
    if (cache.version !== 1 || !cache.checked || !Array.isArray(cache.entries) || !cache.entries.every(validEntry)) throw new Error("Invalid cache");
    await merge(cache.entries);
    for (const source of sources) {
      const time = cache.checked[source];
      if (time && Number.isSafeInteger(time) && time <= Date.now()) {
        checked[source] = time;
        next[source] = time + day;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") log("Model catalog cache invalid, refreshing");
  }

  async function refresh() {
    const due = sources.filter(source => next[source] <= Date.now());
    if (!due.length) return;
    const results = await Promise.allSettled(due.map(source => download(source, signal)));
    if (signal.aborted) return;
    const checks = { ...checked };
    const rows: ModelCatalogEntry[] = [];
    const now = Date.now();
    const fetchedAt = new Date(now).toISOString();
    for (const [index, result] of results.entries()) {
      const source = due[index];
      next[source] = now + retry;
      if (result.status === "rejected") {
        log(`Model catalog refresh failed for ${source}, retrying in 15 min`);
        continue;
      }
      checks[source] = now;
      for (const row of result.value) rows.push({ ...row, fetchedAt });
    }
    if (!rows.length) return;
    await merge(rows, checks);
    checked = checks;
    for (const source of due) if (checked[source] === now) next[source] = now + day;
  }

  function schedule() {
    if (signal.aborted) return;
    const delay = Math.max(0, Math.min(...Object.values(next)) - Date.now());
    timer = setTimeout(() => {
      pending = refresh().catch(() => log("Model catalog update failed, keeping previous catalog")).finally(schedule);
    }, delay);
    timer.unref();
  }
  schedule();
  return async () => {
    controller.abort();
    clearTimeout(timer);
    await pending;
  };
}
