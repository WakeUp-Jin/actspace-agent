import {
  THINKING_LEVELS,
  type ConnectionModelView,
  type ConnectionView,
  type EffectiveModel,
  type ModelOverrides,
  type ModelThinking,
  type ProviderLogoKey,
  type PurposeBinding,
  type PurposeId,
  type ThinkingLevel,
} from "@actspace/shared";
import { distinctGroupLabels, selectedModelText, type ModelCatalogGroup } from "../../../model-option-groups";

/** 设置 › 模型的格式化与判断。纯函数，组件只管排版。 */

export type PurposeMeta = { id: PurposeId; label: string; description: string; follow?: PurposeId; followLabel?: string; needImage?: boolean; noThinking?: boolean };

// 自动审批不设时由后端退回会话默认模型（不是轻量任务），这里照实写。
export const PURPOSES: readonly PurposeMeta[] = [
  { id: "chat", label: "会话默认", description: "新会话一开始用的模型" },
  { id: "utility", label: "轻量任务", description: "起标题、写摘要、压缩上下文", follow: "chat" },
  { id: "autoReview", label: "自动审批", description: "判断工具调用能否自动放行", follow: "chat" },
  { id: "subagent", label: "子智能体", description: "子智能体不指定模型时用它 · 通用子智能体可改文件、跑命令，不弹审批", follow: "chat", followLabel: "跟随主智能体", noThinking: true },
  { id: "vision", label: "看图", description: "当前模型看不了图时，由它代看", follow: "chat", needImage: true },
];

export const LEVEL_LABELS: Record<ThinkingLevel, string> = { off: "关", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高" };

export type ThinkingKind = "unknown" | "none" | "toggle" | "always" | "levels" | "mandatory";

export function thinkingKind(thinking: ModelThinking | null): ThinkingKind {
  if (!thinking) return "unknown";
  const on = thinking.levels.filter((level) => level !== "off");
  const canOff = thinking.levels.includes("off");
  if (on.length === 0) return "none";
  if (on.length === 1) return canOff ? "toggle" : "always";
  return canOff ? "levels" : "mandatory";
}

/** 档位在下拉、单选里的叫法：只有开 / 关两档的模型叫「开」「关」。 */
export function levelName(levels: readonly ThinkingLevel[], level: ThinkingLevel): string {
  if (levels.length === 2 && levels.includes("off")) return level === "off" ? "关" : "开";
  return LEVEL_LABELS[level];
}

/** 用途按钮上「模型名 · 档位」里的档位部分；没得选的模型不显示。 */
export function purposeLevelLabel(thinking: ModelThinking | null, level: ThinkingLevel | null): string {
  const kind = thinkingKind(thinking);
  const value = level ?? thinking?.default ?? null;
  if (!value || kind === "unknown" || kind === "none" || kind === "always") return "";
  if (kind === "toggle") return value === "off" ? "思考关" : "思考开";
  return value === "off" ? "思考关" : LEVEL_LABELS[value];
}

export function sortLevels(levels: Iterable<ThinkingLevel>): ThinkingLevel[] {
  const set = new Set(levels);
  return THINKING_LEVELS.filter((level) => set.has(level));
}

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  // 目录里常见 131072、163840 这类 1024 的整数倍，和展开区的输入框（formatTokenInput）一样写成 128K、160K，表里和展开区才是同一个数。
  if (value >= 1_000_000) return `${Number((value / (value % 1_048_576 === 0 ? 1_048_576 : 1_000_000)).toFixed(1))}M`;
  return `${Math.round(value / (value % 1024 === 0 && value % 1000 !== 0 ? 1024 : 1000))}K`;
}

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `$${Number(value.toFixed(3))}`;
}

export function formatMultiplier(value: number): string {
  return String(Number(value.toFixed(4)));
}

/** 输入框里的 token 数：整千写成 K，整百万写成 M，按 1024 整除的也写成 K（262144 → 256K）。 */
export function formatTokenInput(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_048_576 === 0) return `${value / 1_048_576}M`;
  if (value % 1000 === 0) return `${value / 1000}K`;
  if (value % 1024 === 0) return `${value / 1024}K`;
  return String(value);
}

/** 解析 token 数，接受 128000、128K、1M；空 → null，非法 → undefined。 */
export function parseTokens(text: string): number | null | undefined {
  const trimmed = text.trim().replace(/,/g, "");
  if (!trimmed) return null;
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/.exec(trimmed);
  if (!match) return undefined;
  const unit = match[2].toLowerCase();
  const value = Math.round(Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1));
  return value > 0 ? value : undefined;
}

/** 输入框里的价格：去掉多余的小数位，未知为空。 */
export function formatRateInput(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "" : String(Number(value.toFixed(6)));
}

/** 解析用户输入的正数；空 → null，非法 → undefined。 */
export function parsePositive(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseRate(text: string): number | null | undefined {
  const trimmed = text.trim().replace(/^\$/, "");
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 窄屏下模型行第二行的摘要：「200K · 入 $1.8 · 出 $9」。表格的三列数字放不下时用它。都不知道时为空。 */
export function modelRowSummary(effective: EffectiveModel): string {
  const parts: string[] = [];
  if (effective.contextWindow) parts.push(formatTokens(effective.contextWindow));
  if (effective.rates) parts.push(`入 ${formatPrice(effective.rates.input)}`, `出 ${formatPrice(effective.rates.output)}`);
  return parts.join(" · ");
}

/** 上下文长度的常用几档，展开的模型里直接点选。 */
export const CONTEXT_PRESETS: readonly number[] = [32_000, 128_000, 200_000, 1_000_000];

/** 当前上下文长度落在哪一档；按显示出来的写法比（131072 和 128000 都写成 128K，算同一档）。不在预设里或未知时为 null。 */
export function contextPreset(value: number | null): number | null {
  if (value === null) return null;
  const text = formatTokenInput(value);
  return CONTEXT_PRESETS.find((preset) => formatTokenInput(preset) === text) ?? null;
}

/** 字段旁的「已修改 · 恢复」：只有目录认得的模型才有可恢复的值。 */
export function canRestore(effective: EffectiveModel, field: keyof EffectiveModel["sources"]): boolean {
  if (effective.sources[field] !== "user") return false;
  return field === "label" || Boolean(effective.catalog?.exact) || effective.aliased;
}

/** 什么都不知道的模型（上下文和思考都没有来源）才有的一句说明。 */
export function unknownNote(effective: EffectiveModel): string | null {
  if (effective.sources.contextWindow !== "unknown" || effective.sources.thinking !== "unknown") return null;
  return effective.catalog && !effective.catalog.exact ? `像是 ${effective.catalog.name}` : "目录里没有";
}

/** 模型行名字后面的灰色小字：按哪个目录模型填的，或者目录里没有。目录直接认得的模型不写。 */
export function modelNote(effective: EffectiveModel): string | null {
  if (effective.aliased && effective.catalog) return `按 ${effective.catalog.name} 填`;
  return unknownNote(effective);
}

export type KnownModel = { apiModel: string; name: string };

/** 用户已有连接里目录认得的模型，按名称排序去重。「参照已知模型填」从这里挑。 */
export function knownCatalogModels(connections: readonly ConnectionView[]): KnownModel[] {
  const byId = new Map<string, KnownModel>();
  for (const connection of connections) {
    for (const model of connection.models) {
      const catalog = model.effective.catalog;
      if (catalog && (catalog.exact || model.effective.aliased) && !byId.has(catalog.apiModel)) byId.set(catalog.apiModel, { apiModel: catalog.apiModel, name: catalog.name });
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 展开区只给三项关键信息的模型：目录或服务商给齐了上下文。其余要展开完整字段让用户补。 */
export function isWellKnown(effective: EffectiveModel): boolean {
  return Boolean(effective.catalog?.exact) || effective.aliased || effective.sources.contextWindow === "provider";
}

export function canSeeImages(effective: EffectiveModel): boolean {
  return effective.input.includes("image");
}

/** 连接列表行上的提醒：有几个模型不知道上下文长度。不知道就没法判断何时自动压缩。 */
export function missingContextCount(connection: ConnectionView): number {
  return connection.models.filter((model) => model.effective.contextWindow === null).length;
}

/** 地址里的主机名（带非默认端口）；不是合法 URL 时原样返回。 */
export function hostOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 价格后面的「×倍率」：只有参考价乘了倍率才显示。 */
export function rateMultiplierNote(effective: EffectiveModel): string | null {
  return effective.ratesScaled && effective.multiplier !== 1 ? `×${formatMultiplier(effective.multiplier)}` : null;
}

export function withOverride<K extends keyof ModelOverrides>(overrides: ModelOverrides | null, field: K, value: ModelOverrides[K] | undefined): ModelOverrides | null {
  const next: ModelOverrides = { ...(overrides ?? {}) };
  if (field === "fast" && value !== true) delete next.defaultSpeed;
  if (value === undefined) delete next[field];
  else next[field] = value;
  return Object.keys(next).length > 0 ? next : null;
}

/** 勾选 / 取消一个思考档位；默认档位不在新列表里时交给后端按规则补。 */
export function toggleLevel(thinking: ModelThinking | null, level: ThinkingLevel): ModelThinking {
  const current = new Set(thinking?.levels ?? []);
  if (current.has(level)) current.delete(level);
  else current.add(level);
  const levels = sortLevels(current);
  return thinking?.default && levels.includes(thinking.default) ? { levels, default: thinking.default } : { levels };
}

export type PickerGroup = { connection: ConnectionView; models: ConnectionModelView[] };

/** 选择器左栏：模型按连接分组；看图只列能看图的。 */
export function pickerGroups(connections: readonly ConnectionView[], purpose: PurposeMeta, query: string): PickerGroup[] {
  const q = query.trim().toLowerCase();
  return connections
    .filter((connection) => connection.enabled)
    .map((connection) => ({
      connection,
      models: connection.models.filter((model) => (!purpose.needImage || canSeeImages(model.effective))
        && (!q || model.apiModel.toLowerCase().includes(q) || model.effective.label.toLowerCase().includes(q))),
    }))
    .filter((group) => group.models.length > 0);
}

export function findModel(connections: readonly ConnectionView[], key: string | null): ConnectionModelView | null {
  if (!key) return null;
  for (const connection of connections) {
    const model = connection.models.find((item) => item.key === key);
    if (model) return model;
  }
  return null;
}

export function connectionGroups(connections: readonly ConnectionView[], purpose?: PurposeMeta): ModelCatalogGroup[] {
  const available = purpose ? pickerGroups(connections, purpose, "") : connections.map(connection => ({ connection, models: connection.models }));
  return distinctGroupLabels(available.map(({ connection, models }) => ({
    key: connection.connectionId,
    label: connection.label,
    models: models.map(model => ({ id: model.key, label: model.effective.label, detail: model.apiModel })),
  })));
}

export function purposeSummary(connections: readonly ConnectionView[], binding: PurposeBinding, groups?: readonly ModelCatalogGroup[]): { label: string; level: string; missing: boolean } | null {
  if (!binding.model) return null;
  const model = findModel(connections, binding.model);
  if (!model) return { label: "模型已不可用，重新选择", level: "", missing: true };
  const label = selectedModelText(groups ?? connectionGroups(connections), model.key)?.label ?? model.effective.label;
  return { label, level: purposeLevelLabel(model.effective.thinking, binding.thinking), missing: false };
}

const FAMILY_LOGOS: readonly [RegExp, ProviderLogoKey][] = [
  [/^claude/, "anthropic"],
  [/^(gpt|o\d|chatgpt|codex)/, "openai"],
  [/^deepseek/, "deepseek"],
  [/^(kimi|moonshot)/, "moonshot"],
  [/^glm/, "zai"],
  [/^minimax/, "minimax"],
  [/^mimo/, "xiaomi"],
  [/^doubao/, "volcengine"],
  [/^qwen/, "alibaba"],
  [/^grok/, "grok"],
  [/^(mistral|codestral|devstral)/, "mistral"],
];

/**
 * 模型家族 mark：先按模型自己的 id 前缀认，认不出再按目录 id，都认不出返回 null。
 * 自己的 id 优先：参照另一个模型填属性时（qwen 参照 DeepSeek），mark 还是它自己家的。
 */
export function familyLogo(model: { apiModel: string; effective: EffectiveModel }): ProviderLogoKey | null {
  const ids = [model.apiModel, ...(model.effective.catalog?.exact ? [model.effective.catalog.apiModel] : [])];
  for (const raw of ids) {
    const id = raw.split("/").pop()!.toLowerCase();
    const logo = FAMILY_LOGOS.find(([pattern]) => pattern.test(id))?.[1];
    if (logo) return logo;
  }
  return null;
}
