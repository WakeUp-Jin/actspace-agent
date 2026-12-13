import { PROTOCOL_LABELS, isLoopbackHostAddress, isPrivateHostAddress, type LlmProviderId } from "@actspace/shared";
import type { HostResult } from "@actspace/shared/host-protocol";
type HostModelSourceView = HostResult<"hosts.modelSources">[number];
type HostModelSourceReason = NonNullable<HostModelSourceView["reason"]>;
type ModelConnectionsView = HostResult<"modelConnections.list">;
type ConnectionView = ModelConnectionsView["connections"][number];
/** 服务器（在公网上）连得到这个地址吗：只认 https，回环和内网地址都不行。 */
export function serverCanReach(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !isLoopbackHostAddress(url.hostname) && !isPrivateHostAddress(url.hostname);
}

/** 本机连接不能复制的原因；能复制返回 null。订阅登录没有 API key；地址服务器连不到。 */
export function modelSourceReason(
  connection: Pick<ConnectionView, "hasApiKey" | "baseUrl">,
): HostModelSourceReason | null {
  if (!connection.hasApiKey) return "subscription";
  return serverCanReach(connection.baseUrl) ? null : "unreachable";
}

/** 「用本机的」列表：停用的连接不列出，其余每个连接一行。 */
export function buildHostModelSources(
  view: ModelConnectionsView,
  providerOf: (connectionId: string) => LlmProviderId | undefined,
): HostModelSourceView[] {
  return view.connections.flatMap((connection): HostModelSourceView[] => {
    const providerId = providerOf(connection.connectionId);
    if (!connection.enabled || providerId === undefined) return [];
    const reason = modelSourceReason(connection);
    return [
      {
        connectionId: connection.connectionId,
        providerId,
        templateId: connection.templateId,
        label: connection.label,
        protocolLabel: PROTOCOL_LABELS[connection.protocol],
        models: connection.models.map((model) => ({ id: model.apiModel, label: model.effective.label })),
        defaultModel: connection.models.find((model) => model.usedBy.includes("chat"))?.apiModel ?? null,
        selectable: reason === null && connection.models.length > 0,
        reason,
      },
    ];
  });
}

export function settingsSources(settings: import("./plugin.js").ConnectionOptions["settings"]): HostModelSourceView[] {
  const models = settings.current.models;
  return Object.values(models.connections).flatMap((connection): HostModelSourceView[] => {
    if (!connection.enabled) return [];
    const { connectionId, providerId } = connection;
    const installed = Object.values(models.definitions)
      .filter((d) => d !== undefined)
      .filter((d) => models.installed[d.key]?.enabled && models.installed[d.key]?.connectionId === connectionId);
    const reason = modelSourceReason({
      baseUrl: connection.baseUrl ?? "",
      hasApiKey: !!settings.read("connection", connectionId),
    });
    return [
      {
        connectionId,
        providerId,
        templateId: connection.catalogId ?? providerId,
        label: connection.displayName ?? connectionId,
        protocolLabel: PROTOCOL_LABELS[connection.protocol ?? "openai-completions"],
        models: installed.map((d) => ({ id: d.apiModel, label: d.label })),
        defaultModel: installed.find((d) => d.key === models.taskBindings.defaultChat)?.apiModel ?? null,
        reason,
        selectable: !reason && installed.length > 0,
      },
    ];
  });
}

type Request = import("@actspace/shared/host-protocol").HostParams<"modelConnections.applyRemote">;
type Progress = HostResult<"modelConnections.applyRemote">;
import { HostError, isRecord } from "@actspace/shared/host-protocol";

function resolveSource(
  settings: import("./plugin.js").ConnectionOptions["settings"],
  source: Request["source"],
): Request["source"] {
  if (!source || source.kind === "manual") return source;
  const row = settingsSources(settings).find((item) => item.connectionId === source.connectionId);
  const connection = settings.current.models.connections[source.connectionId];
  if (
    !row?.selectable ||
    row.providerId !== source.providerId ||
    !row.models.some((item) => item.id === source.model) ||
    !connection?.baseUrl ||
    !serverCanReach(connection.baseUrl)
  )
    throw new HostError("FORBIDDEN", "无法复制这个模型连接。");
  const key = settings.read("connection", source.connectionId);
  if (!key) throw new HostError("FORBIDDEN", "模型连接不可用。");
  const type = connection.protocol ?? "openai-completions";
  const authScheme = connection.authMode === "auto" ? connection.resolvedAuth : (connection.authMode ?? "x-api-key");
  return {
    kind: "manual",
    type,
    baseUrl: connection.baseUrl,
    key,
    model: source.model,
    ...(type === "anthropic-messages" && authScheme ? { authScheme } : {}),
  };
}

/** expectedRevision belongs to the selected target. Do not refresh it behind the caller's back. */
export async function applyModel(
  remote: Pick<import("./forward.js").Upstream, "call">,
  settings: import("./plugin.js").ConnectionOptions["settings"],
  input: Request,
  publish: (event: Progress) => void,
): Promise<Progress> {
  const start = Date.now();
  const progress = (state: Progress["state"]): Progress => ({
    requestId: input.requestId,
    stage: "write",
    state,
    elapsedMs: [Date.now() - start],
  });
  publish(progress("running"));
  try {
    const source = resolveSource(settings, input.source);
    const result = await remote.call(input.hostId, "modelConnections.applyRemote", { ...input, source });
    if (
      !isRecord(result) ||
      result.requestId !== input.requestId ||
      result.stage !== "write" ||
      (result.state !== "completed" && result.state !== "failed")
    )
      throw new Error("Invalid model response");
    const final = progress(result.state);
    if (result.state === "failed") final.failure = { code: "rejected", message: "目标服务拒绝写入模型配置。" };
    publish(final);
    return final;
  } catch (error) {
    const final: Progress = { ...progress("failed"), failure: { code: "error", message: "写入模型配置失败。" } };
    publish(final);
    if (error instanceof HostError && error.kind === "CONFLICT")
      throw new HostError("CONFLICT", "目标配置已更新，请刷新后重试。", true);
    return final;
  }
}
