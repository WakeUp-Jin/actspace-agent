import type { RuntimeJsonValue } from "./runtime-v2";
import type { RequestModelIdentity } from "./model-catalog";
import type { LlmUsageCost } from "./session";
import type { UsageActivityRow, UsageActivityTokens } from "./usage-statistics";

/** Usage 页面当前统一采用的固定折算口径：7.2 CNY = 1 USD。 */
export const CNY_PER_USD = 7.2;

export function convertUsageCostToUsd(
  cost: Pick<LlmUsageCost, "total" | "currency"> | undefined,
): number {
  if (!cost || !Number.isFinite(cost.total)) return 0;
  return cost.currency === "USD" ? cost.total : cost.total / CNY_PER_USD;
}

type UsageRecord = Readonly<Record<string, RuntimeJsonValue>>;

/** 从请求快照投影安装标识。只保留公开身份与可选倍率，旧会话可缺省。 */
export function requestModelIdentity(value: unknown): RequestModelIdentity | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { providerId, connectionId, modelKey, pricingMultiplier } = value as Record<string, unknown>;
  if (typeof providerId !== "string" || !providerId || typeof connectionId !== "string" || !connectionId ||
      typeof modelKey !== "string" || !modelKey) return;
  return { providerId, connectionId, modelKey, ...(typeof pricingMultiplier === "number" && Number.isFinite(pricingMultiplier) && pricingMultiplier >= 0 ? { pricingMultiplier } : {}) };
}

const nonNegative = (value: RuntimeJsonValue | undefined): number | null => typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : null;

/** 日志里一份 usage 记录 → 用量明细的 token 数；四项都没报时总数为 null。会话投影和统计读取服务共用。 */
export function usageActivityTokens(usage: UsageRecord): UsageActivityTokens {
  const inputTokens = nonNegative(usage.inputTokens);
  const outputTokens = nonNegative(usage.outputTokens);
  const cacheReadTokens = nonNegative(usage.cacheReadTokens);
  const cacheWriteTokens = nonNegative(usage.cacheWriteTokens);
  const reasoningTokens = nonNegative(usage.reasoningTokens);
  const known = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens];
  const cacheWrite1h = nonNegative(usage.cacheWrite1hTokens);
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, ...(cacheWrite1h && cacheWriteTokens !== null ? { cacheWrite1hTokens: Math.min(cacheWrite1h, cacheWriteTokens) } : {}), reasoningTokens, totalTokens: known.every((value) => value === null) ? null : known.reduce<number>((sum, value) => sum + (value ?? 0), 0) };
}

/** 日志里一份 usage 记录 → 用量明细的花费（统一折成美元）；口径不明时记为 unavailable。 */
export function usageActivityCost(usage: UsageRecord): Pick<UsageActivityRow, "costUsd" | "costBasis" | "costAmount" | "costCurrency" | "costProvenance" | "historicalUnverified"> {
  const cost = typeof usage.cost === "number" && usage.cost >= 0 && Number.isFinite(usage.cost) ? usage.cost : null;
  const currency = typeof usage.costCurrency === "string" && usage.costCurrency ? usage.costCurrency.toUpperCase() : undefined;
  const raw = usage.costProvenance !== null && typeof usage.costProvenance === "object" && !Array.isArray(usage.costProvenance) ? usage.costProvenance as UsageRecord : {};
  const provenance = raw.version === 1 && ["provider-reported", "estimated", "unknown"].includes(String(raw.basis)) ? raw as unknown as NonNullable<UsageActivityRow["costProvenance"]> : undefined;
  const unknown = { costUsd: null, costAmount: null, costCurrency: null, costBasis: "unavailable" as const, ...(provenance ? { costProvenance: provenance } : {}) };
  if (cost === null || (currency !== "USD" && currency !== "CNY") || provenance?.basis === "unknown") return unknown;
  if (!provenance && cost === 0) return unknown;
  const usd = currency === "CNY" ? cost / CNY_PER_USD : cost;
  return { costUsd: usd, costAmount: usd, costCurrency: "USD", costBasis: provenance?.basis === "provider-reported" ? "priced" : "estimated", ...(provenance ? { costProvenance: provenance } : { historicalUnverified: true }) };
}
