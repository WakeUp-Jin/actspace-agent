import { MODEL_REASONING_EFFORTS, MODEL_SPEEDS, type AgentModelRef, type AgentRecord } from "@actspace/shared";
import type { ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import type { PermissionMode, SessionModelSelection, TaskConfiguration } from "@actspace/shared/runtime-v2";

export interface ModelPolicy {
  models(): ServiceSettingsV4["models"] | undefined;
  usable?(key: string): boolean;
  owner(id: string): Promise<AgentRecord | null | undefined>;
  limit?(mode: PermissionMode): PermissionMode;
}
const rank = { default: 0, "auto-review": 1, "full-access": 2 };
export function stricter(a: PermissionMode, b: PermissionMode) { return rank[a] < rank[b] ? a : b; }

export function selection(models: ReturnType<ModelPolicy["models"]>, requested: TaskConfiguration,
  explicit = false, usable?: ModelPolicy["usable"]): SessionModelSelection | undefined {
  const speed = requested.speed ? { speed: requested.speed } : {};
  if (!models) {
    if (!requested.model) return;
    return { ...speed, model: requested.model, connectionId: requested.connectionId ?? requested.model.split(/[:/]/)[0],
      thinkingEnabled: !!requested.thinkingEnabled, ...(requested.reasoningEffort ? { reasoningEffort: requested.reasoningEffort } : {}) };
  }
  const find = (key?: string | null, connection?: string) => {
    const definition = Object.values(models.definitions).find(d => d && (d.key === key ||
      (connection !== undefined && models.installed[d.key]?.connectionId === connection && d.apiModel === key) ||
      (models.installed[d.key]?.connectionId + "/" + d.apiModel === key)));
    if (!definition || (usable && !usable(definition.key))) return;
    const installed = models.installed[definition.key];
    const id = installed?.connectionId;
    if (!id || !installed.enabled || !models.connections[id]?.enabled) return;
    if (connection && id !== connection) {
      // 旧桌面曾把模型键的提供商前缀存成连接。仅在恢复且完整键确实指向这条安装时兼容。
      const legacy = !explicit && connection === definition.provider && key === definition.key
        && key.startsWith(`${definition.provider}:connection/${encodeURIComponent(id)}/`);
      if (!legacy) return;
    }
    return { model: definition.key, connectionId: id, thinkingEnabled: definition.thinkingDefault };
  };
  const match = find(requested.model, requested.connectionId);
  if (!match && explicit && requested.model !== "default") throw new Error("所选模型或连接不可用。");
  if (!match) {
    const fallback = find(models.taskBindings.defaultChat);
    if (!fallback) throw new Error("服务没有可用的默认模型。");
    const thinking = models.taskBindings.thinking?.chat;
    return { ...fallback, ...(thinking ? { thinkingEnabled: thinking !== "off",
      ...(thinking !== "off" ? { reasoningEffort: thinking } : {}) } : {}) };
  }
  return { ...match, ...speed, thinkingEnabled: requested.thinkingEnabled ?? match.thinkingEnabled,
    ...(requested.reasoningEffort ? { reasoningEffort: requested.reasoningEffort } : {}) };
}

export function fromAgent(ref?: AgentModelRef | null): TaskConfiguration {
  if (!ref) return {};
  return { model: ref.model, connectionId: ref.connectionId, ...(ref.thinking ? { thinkingEnabled: ref.thinking !== "off",
    ...(ref.thinking !== "off" ? { reasoningEffort: ref.thinking } : {}) } : {}) };
}
export function recorded(value: unknown): Omit<TaskConfiguration, "model"> & { model?: string; permissionMode?: PermissionMode } {
  if (!value || typeof value !== "object") return {};
  const effort = "reasoningEffort" in value ? MODEL_REASONING_EFFORTS.find(e => e === value.reasoningEffort) : undefined;
  const speed = "speed" in value ? MODEL_SPEEDS.find(s => s === value.speed) : undefined;
  const mode = "permissionMode" in value ? value.permissionMode : undefined;
  return {
    ...("model" in value && typeof value.model === "string" ? { model: value.model } : {}),
    ...("connectionId" in value && typeof value.connectionId === "string" ? { connectionId: value.connectionId } : {}),
    ...("thinkingEnabled" in value && typeof value.thinkingEnabled === "boolean" ? { thinkingEnabled: value.thinkingEnabled } : {}),
    ...(speed ? { speed } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(mode === "full-access" || mode === "default" || mode === "auto-review" ? { permissionMode: mode } : {}),
  };
}
