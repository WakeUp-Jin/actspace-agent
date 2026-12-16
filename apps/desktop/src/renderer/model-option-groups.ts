import { PROVIDER_IDS, PROVIDER_REGISTRY, type LlmProviderId } from "@actspace/shared";

export type ProviderModelOptionLike = {
  provider: LlmProviderId;
  label: string;
  apiModel: string;
  connectionId?: string;
  connectionLabel?: string;
};

export type CatalogModel = { readonly id: string; readonly label: string; readonly detail?: string };
export type ModelCatalogGroup = { readonly key: string; readonly label: string; readonly models: readonly CatalogModel[] };

const normalized = (label: string) => label.trim().toLocaleLowerCase();

/** 同名连接只在展示时加序号。按连接编号排序，设置和会话即使按不同顺序返回也能对应。 */
export function distinctGroupLabels<T extends { key: string; label: string }>(groups: readonly T[]): T[] {
  const byLabel = new Map<string, string[]>();
  for (const group of groups) {
    const label = normalized(group.label);
    const keys = byLabel.get(label) ?? [];
    keys.push(group.key);
    byLabel.set(label, keys);
  }
  const ordinals = new Map<string, number>();
  for (const keys of byLabel.values()) {
    if (keys.length > 1) keys.sort().forEach((key, index) => { ordinals.set(key, index + 1); });
  }
  return groups.map(group => {
    const n = ordinals.get(group.key);
    return n ? { ...group, label: `${group.label}（${n}）` } : group;
  });
}

/** 本机按连接分组。旧模型只有提供商，没有连接编号。 */
export function groupModelsByProvider(models: readonly (ProviderModelOptionLike & { id: string })[]): ModelCatalogGroup[] {
  const groups = new Map<string, { key: string; label: string; provider: LlmProviderId; models: CatalogModel[] }>();
  for (const model of models) {
    const provider = model.provider;
    const label = model.connectionLabel?.trim() || PROVIDER_REGISTRY[provider]?.label || provider;
    const key = model.connectionId ?? `${provider}:${label}`;
    const group = groups.get(key) ?? { key, label, provider, models: [] };
    group.models.push({ id: model.id, label: model.label, detail: model.apiModel });
    groups.set(key, group);
  }
  return distinctGroupLabels([...groups.values()]
    .sort((a, b) => PROVIDER_IDS.indexOf(a.provider) - PROVIDER_IDS.indexOf(b.provider))
    .map(({ key, label, models }) => ({ key, label, models })));
}

/** 选中项和提示都取菜单里的连接名，避免把中转使用的兼容协议当成服务商。 */
export function selectedModelText(groups: readonly ModelCatalogGroup[], id: string) {
  const group = groups.find(g => g.models.some(m => m.id === id));
  const model = group?.models.find(m => m.id === id);
  if (!group || !model) return;
  const name = normalized(model.label);
  const duplicate = (m: CatalogModel) => m.id !== id && normalized(m.label) === name;
  const sameGroup = group.models.some(duplicate);
  const qualify = sameGroup || groups.some(g => g.models.some(duplicate));
  const detail = model.detail && model.detail !== model.label ? model.detail : undefined;
  return {
    label: [model.label, qualify && group.label, sameGroup && model.detail].filter(Boolean).join(" · "),
    title: [group.label, model.label, detail].filter(Boolean).join(" / "),
  };
}
