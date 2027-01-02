import {
  cacheWrite1hRate, CNY_PER_USD, matchCatalogModel, type CatalogRates, type ModelPricingSnapshot,
  type RequestModelIdentity, type usageActivityCost,
} from "@actspace/shared";
import { BUILTIN_MODEL_CATALOG as catalog } from "@actspace/shared/model-catalog-data";

type Cost = ReturnType<typeof usageActivityCost>;
const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

// Only used for installed models with neither a recorded price nor a matching public ID.
// One fixed population per worker, never based on other connections' activity or settings.
let typical: CatalogRates | undefined;
function medianRates(): CatalogRates {
  if (typical) return typical;
  const entries = catalog.entries.filter(e => e.source === "models.dev" && e.input.includes("text") && !e.unsupportedBilling && (e.rates.input ?? 0) > 0 && (e.rates.output ?? 0) > 0);
  const median = (field: keyof CatalogRates) => {
    const values = entries.map(e => e.rates[field]).filter((n): n is number => valid(n) && n > 0).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length ? (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2 : null;
  };
  typical = { input: median("input"), output: median("output"), cacheRead: median("cacheRead"), cacheWrite: median("cacheWrite") };
  return typical;
}

function referencePrice(model: string, identity: RequestModelIdentity | undefined, time: string, providerId: string | undefined, allowMedian: boolean): ModelPricingSnapshot | null {
  const id = model.replace(/^openai:(?=gpt-)/i, "");
  const bare = id.split("/").pop()!.split(":")[0].toLowerCase();
  // Keep the generation and tier. A versioned Astra cannot fall through to Sol or Luna.
  const family = bare.replace(/^(gpt-\d+)[.-]\d+(-[a-z]+)$/, "$1$2");
  const match = matchCatalogModel(catalog, id, identity?.providerId ?? providerId) ?? (family !== bare ? matchCatalogModel(catalog, family, "openai") : null);
  const entry = match?.entry;
  if (!entry && (!identity || !allowMedian)) return null;
  const prices = entry?.rates ?? medianRates();
  const multiplier = identity?.pricingMultiplier ?? 1;
  const rate = (n: number | null) => valid(n) ? n * multiplier : null;
  return {
    providerId: identity?.providerId ?? providerId ?? "", connectionId: identity?.connectionId ?? null,
    modelKey: identity?.modelKey ?? model, apiModel: model, currency: "USD", multiplier,
    rates: { input: rate(prices.input), output: rate(prices.output), cacheRead: rate(prices.cacheRead), cacheWrite: rate(prices.cacheWrite) },
    source: entry?.source ?? "models.dev", strategy: entry ? "catalog-reference" : "catalog-median",
    ...(entry ? { referenceModel: entry.apiModel } : {}), unsupportedBilling: entry?.unsupportedBilling ?? false,
    contentHash: catalog.contentHash, fetchedAt: entry?.fetchedAt ?? catalog.generatedAt, capturedAt: time,
  };
}

/** Statistics-only estimate. The provider record and the strict billing calculator stay untouched. */
export function estimateMissingCost(
  usage: Parameters<typeof usageActivityCost>[0], cost: Cost, model: string | undefined,
  identity: RequestModelIdentity | undefined, time: string, providerId?: string,
): Cost {
  if (cost.costAmount != null || !model || model === "default") return cost;
  const input = usage.inputTokens, output = usage.outputTokens;
  const read = usage.cacheReadTokens ?? 0, write = usage.cacheWriteTokens ?? 0, long = usage.cacheWrite1hTokens ?? 0;
  if (!valid(input) || !valid(output) || !valid(read) || !valid(write) || !valid(long) || input + output + read + write === 0) return cost;
  const recorded = cost.costProvenance?.pricingSnapshot;
  // Older logs can lack a price and even the provenance marker. Only use a broad
  // median when the request explicitly recorded that a price was unavailable.
  const snapshot = recorded ?? referencePrice(model, identity, time, providerId, cost.costProvenance?.basis === "unknown");
  const currency: string | undefined = snapshot?.currency;
  if (!snapshot?.rates || (currency !== "USD" && currency !== "CNY")) return cost;
  const rates = { ...snapshot.rates };
  const oneHour = Math.min(write, long);
  const missingRead = read > 0 && rates.cacheRead == null;
  const missingWrite = write > oneHour && rates.cacheWrite == null;
  if (missingRead) rates.cacheRead = rates.input;
  if (missingWrite) rates.cacheWrite = rates.input;
  const buckets = [[input, rates.input], [output, rates.output], [read, rates.cacheRead], [write - oneHour, rates.cacheWrite], [oneHour, cacheWrite1hRate(rates)]] as const;
  let amount = 0;
  for (const [tokens, rate] of buckets) {
    if (!tokens) continue;
    if (!valid(rate)) return cost;
    amount += tokens * rate / 1e6;
  }
  const usd = currency === "CNY" ? amount / CNY_PER_USD : amount;
  if (!valid(usd)) return cost;
  return {
    costUsd: usd, costAmount: usd, costCurrency: "USD", costBasis: "estimated",
    costProvenance: { version: 1, basis: "estimated", reason: missingRead || missingWrite ? "cache-at-input-rate" : "base-token-rates", pricingSnapshot: { ...snapshot, rates } },
  };
}
