import {
  DEFAULT_MODEL_ID,
  normalizeModelKey,
  type SettingsV4Models,
  type ModelSelectionId,
  type UsableModelView,
} from "@actspace/shared";

export function resolvePreferredChatModel(
  configured: SettingsV4Models["taskBindings"]["defaultChat"],
  usableModels: UsableModelView[],
): ModelSelectionId {
  if (configured) {
    if (usableModels.some((model) => model.key === configured)) return configured;
    const canonical = normalizeModelKey(configured) ?? configured;
    if (usableModels.some((model) => model.key === canonical)) return canonical;
    // 老安装记录可能还保留旧别名。发送时始终使用目录中真实存在的编号。
    return usableModels.find((model) => normalizeModelKey(model.key) === canonical)?.key ?? configured;
  }

  const legacyDefault = normalizeModelKey(DEFAULT_MODEL_ID) ?? DEFAULT_MODEL_ID;
  if (usableModels.some((model) => model.key === legacyDefault)) return legacyDefault;
  return usableModels[0]?.key ?? legacyDefault;
}

/** 会话用途的档位只覆盖绑定模型的默认值，保留模型本身的能力和会话手选。 */
export function chatModelDefaults(bindings: SettingsV4Models["taskBindings"], models: UsableModelView[]) {
  const defaultModelId = resolvePreferredChatModel(bindings.defaultChat, models);
  const level = bindings.defaultChat && bindings.thinking?.chat;
  if (!level) return { defaultModelId, models };
  return {
    defaultModelId,
    models: models.map((model) => {
      if (model.key !== defaultModelId) return model;
      const { thinkingToggle, reasoningMandatory, reasoningEfforts } = model.capabilities;
      if (level === "off") return thinkingToggle && !reasoningMandatory ? { ...model, thinkingDefault: false } : model;
      if (reasoningEfforts === null || reasoningEfforts?.includes(level)) {
        return { ...model, thinkingDefault: true, capabilities: { ...model.capabilities, reasoningDefaultEffort: level } };
      }
      return thinkingToggle && !reasoningEfforts ? { ...model, thinkingDefault: true } : model;
    }),
  };
}
