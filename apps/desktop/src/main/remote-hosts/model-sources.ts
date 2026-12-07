import {
  PROTOCOL_LABELS, isLoopbackHostAddress, isPrivateHostAddress,
  type ConnectionView, type HostModelSource, type HostModelSourceReason, type HostModelSourceView, type LlmProviderId, type ModelConnectionsView, type SettingsV4ConnectionSettings,
} from "@actspace/shared";
import type { HostProviderAuthScheme, HostSetModelInput } from "@actspace/shared/host-protocol";
import type { ProviderRuntimeConfig, ProviderRuntimeError } from "../settings/types";

/** 服务器上的 provider id 的写法（和 Host 配置校验一致）。 */
const SERVER_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
/** 主机名里不当服务商名的前缀和二级后缀。 */
const HOST_NOISE = new Set(["api", "www", "gateway", "open", "openapi"]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/** 服务器（在公网上）连得到这个地址吗：只认 https，回环和内网地址都不行。 */
export function serverCanReach(baseUrl: string): boolean {
  let url: URL;
  try { url = new URL(baseUrl); } catch { return false; }
  return url.protocol === "https:" && !isLoopbackHostAddress(url.hostname) && !isPrivateHostAddress(url.hostname);
}

/** 本机连接不能复制的原因；能复制返回 null。订阅登录没有 API key；地址服务器连不到。 */
export function modelSourceReason(connection: Pick<ConnectionView, "hasApiKey" | "baseUrl">): HostModelSourceReason | null {
  if (!connection.hasApiKey) return "subscription";
  return serverCanReach(connection.baseUrl) ? null : "unreachable";
}

/**
 * 手动填的 Base URL → 服务器上的 provider id：`https://api.deepseek.com/v1` → `deepseek`。
 * 取主机名里最有辨识度的一段；IP 地址和 localhost 用 `custom`。
 */
export function providerIdFromBaseUrl(baseUrl: string): string {
  let hostname = "";
  try { hostname = new URL(baseUrl).hostname.toLowerCase(); } catch { return "custom"; }
  if (hostname === "" || hostname === "localhost" || /^[\d.]+$/.test(hostname) || hostname.includes(":")) return "custom";
  const labels = hostname.split(".");
  if (labels.length > 1) labels.pop();
  if (labels.length > 1 && SECOND_LEVEL.has(labels[labels.length - 1]!)) labels.pop();
  const meaningful = labels.filter((label) => !HOST_NOISE.has(label));
  const picked = (meaningful[meaningful.length - 1] ?? labels[labels.length - 1] ?? "").replace(/[^a-z0-9-]/g, "");
  return SERVER_ID.test(picked) ? picked : "custom";
}

/** 本机复制时服务器上的 provider id：官方和聚合平台用模板 id，自定义中转按地址取。 */
function serverProviderId(connection: Pick<ConnectionView, "templateId" | "baseUrl">): string {
  return connection.templateId !== "custom" && SERVER_ID.test(connection.templateId) ? connection.templateId : providerIdFromBaseUrl(connection.baseUrl);
}

/** 带过去的认证方式：只有 Anthropic 协议有；「自动」还没识别出来时不带，服务器按自己的默认。 */
export function copyAuthScheme(connection: Pick<SettingsV4ConnectionSettings, "authMode" | "resolvedAuth">): HostProviderAuthScheme | undefined {
  if (connection.authMode === "bearer") return "bearer";
  if (connection.authMode === "auto") return connection.resolvedAuth;
  return "x-api-key";
}

/** 「用本机的」列表：停用的连接不列出，其余每个连接一行。 */
export function buildHostModelSources(view: ModelConnectionsView, providerOf: (connectionId: string) => LlmProviderId | undefined): HostModelSourceView[] {
  return view.connections.flatMap((connection): HostModelSourceView[] => {
    const providerId = providerOf(connection.connectionId);
    if (!connection.enabled || providerId === undefined) return [];
    const reason = modelSourceReason(connection);
    return [{
      connectionId: connection.connectionId, providerId, templateId: connection.templateId, label: connection.label,
      protocolLabel: PROTOCOL_LABELS[connection.protocol],
      models: connection.models.map((model) => ({ id: model.apiModel, label: model.effective.label })),
      defaultModel: connection.models.find((model) => model.usedBy.includes("chat"))?.apiModel ?? null,
      selectable: reason === null && connection.models.length > 0,
      reason,
    }];
  });
}

export type HostModelSettings = {
  getV4(): { settings: { models: { connections: Record<string, SettingsV4ConnectionSettings> } } };
  getConnectionRuntimeConfig(provider: LlmProviderId, connectionId?: string): ProviderRuntimeConfig | ProviderRuntimeError;
};

/** 「用本机的」的来源：列出各连接，复制时在 main 里取 Key，renderer 碰不到。 */
export class HostModelSources {
  constructor(private readonly deps: { settings: HostModelSettings; connections: { list(): ModelConnectionsView } }) {}

  list(): HostModelSourceView[] {
    const connections = this.deps.settings.getV4().settings.models.connections;
    return buildHostModelSources(this.deps.connections.list(), (id) => connections[id]?.providerId);
  }

  /** 要交给 `host.setModel` 的内容；`null` 是移除。失败时抛出可以直接显示的中文消息。 */
  resolve(source: HostModelSource | null): HostSetModelInput | null {
    if (source === null) return null;
    if (source.kind === "manual") {
      const baseUrl = source.baseUrl.trim(), model = source.model.trim(), key = source.key.trim();
      if (!baseUrl || !model || !key) throw new Error("模型、Base URL 和 API Key 都要填。");
      return {
        providerId: providerIdFromBaseUrl(baseUrl), type: source.type, baseUrl, model, key,
        ...(source.type === "anthropic-messages" && source.authScheme ? { authScheme: source.authScheme } : {}),
      };
    }
    const connection = this.deps.settings.getV4().settings.models.connections[source.connectionId];
    const row = this.list().find((item) => item.connectionId === source.connectionId);
    if (!connection || connection.providerId !== source.providerId || !row) throw new Error("本机没有这个连接。");
    if (row.reason === "subscription") throw new Error("订阅登录的连接没有 API Key，不能复制。");
    if (!row.models.some((model) => model.id === source.model)) throw new Error("这个连接下没有这个模型。");
    const runtime = this.deps.settings.getConnectionRuntimeConfig(source.providerId, source.connectionId);
    if ("code" in runtime) throw new Error(runtime.message);
    if (!serverCanReach(runtime.baseUrl)) throw new Error("服务器连不到这个连接的地址。");
    const type = runtime.protocol ?? "openai-completions";
    const authScheme = type === "anthropic-messages" ? copyAuthScheme(connection) : undefined;
    return {
      providerId: serverProviderId({ templateId: row.templateId, baseUrl: runtime.baseUrl }), type, baseUrl: runtime.baseUrl, model: source.model, key: runtime.apiKey,
      ...(authScheme === undefined ? {} : { authScheme }),
    };
  }
}
