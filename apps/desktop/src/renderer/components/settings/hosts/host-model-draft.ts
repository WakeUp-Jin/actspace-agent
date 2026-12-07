import type { HostModelSource, HostModelSourceView } from "@actspace/shared";
import type { HostProviderAuthScheme, HostProviderType } from "@actspace/shared/host-protocol";

// 服务器模型编辑区的草稿：用本机的 / 手动填，以及由草稿得到要交给 `hosts.setModel` 的来源。

export type ModelSegment = "local" | "manual";

export type ManualDraft = { type: HostProviderType; model: string; baseUrl: string; key: string; authScheme: HostProviderAuthScheme };
export type ModelDraft = {
  segment: ModelSegment;
  /** 选中的本机连接。 */
  connectionId: string | null;
  /** 每个连接各自选的模型；没选过的用默认。 */
  models: Record<string, string>;
  manual: ManualDraft;
};

export const MANUAL_TYPE_OPTIONS: readonly { value: HostProviderType; label: string }[] = [
  { value: "openai-completions", label: "OpenAI 兼容" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic" },
];
export const AUTH_SCHEME_OPTIONS: readonly { value: HostProviderAuthScheme; label: string }[] = [
  { value: "x-api-key", label: "x-api-key" },
  { value: "bearer", label: "Bearer" },
];
export const SOURCE_REASON_LABELS: Record<NonNullable<HostModelSourceView["reason"]>, string> = {
  subscription: "订阅登录",
  unreachable: "服务器连不到",
};

/** 一行默认选哪个模型：本机默认聊天模型，没有就是第一个。 */
export function defaultModelOf(source: HostModelSourceView): string | null {
  return source.defaultModel ?? source.models[0]?.id ?? null;
}

/** 默认选中本机默认模型所在的连接；没有就是第一个能选的；都不能选时没有选中。 */
export function initialDraft(sources: readonly HostModelSourceView[]): ModelDraft {
  const selectable = sources.filter(source => source.selectable);
  const picked = selectable.find(source => source.defaultModel !== null) ?? selectable[0] ?? null;
  return {
    segment: picked ? "local" : "manual",
    connectionId: picked?.connectionId ?? null,
    models: {},
    manual: { type: "openai-completions", model: "", baseUrl: "", key: "", authScheme: "x-api-key" },
  };
}

export function chosenModel(draft: ModelDraft, source: HostModelSourceView): string | null {
  const own = draft.models[source.connectionId];
  return own !== undefined && source.models.some(model => model.id === own) ? own : defaultModelOf(source);
}

/** 草稿对应的来源；没填齐、选的连接不能用时返回 null（「应用」不可点）。 */
export function draftToSource(draft: ModelDraft, sources: readonly HostModelSourceView[]): HostModelSource | null {
  if (draft.segment === "manual") {
    const { type, model, baseUrl, key, authScheme } = draft.manual;
    if (!model.trim() || !baseUrl.trim() || !key.trim()) return null;
    return { kind: "manual", type, baseUrl: baseUrl.trim(), model: model.trim(), key: key.trim(), ...(type === "anthropic-messages" ? { authScheme } : {}) };
  }
  const source = sources.find(item => item.connectionId === draft.connectionId);
  if (!source || !source.selectable) return null;
  const model = chosenModel(draft, source);
  return model === null ? null : { kind: "local", providerId: source.providerId, connectionId: source.connectionId, model };
}
