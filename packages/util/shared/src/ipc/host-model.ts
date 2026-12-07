// 服务器的模型 IPC（`hosts.modelSources`、`hosts.setModel`、`events.hostModelProgress`）。
// 设计：agent-seed-deploy-and-remote-model.md 第 5.3、5.5、6 节。Key 只在 main 里：renderer 拿到的是「能不能选、不能选的原因」。

import type { HostProviderAuthScheme, HostProviderType } from "../host-protocol/model";
import type { ProviderId as LlmProviderId } from "../provider-config";

/** 本机连接不能复制到服务器的原因：订阅登录（没有 API key）、服务器连不到（http 或回环 / 内网地址）。 */
export type HostModelSourceReason = "subscription" | "unreachable";

/** 「用本机的」列表里的一行。 */
export type HostModelSourceView = {
  connectionId: string;
  providerId: LlmProviderId;
  /** 服务商模板 id，renderer 用它找图标。 */
  templateId: string;
  label: string;
  /** 接口类型的显示名，如「OpenAI Chat」。 */
  protocolLabel: string;
  /** 连接下的模型，`id` 是接口上的模型名。 */
  models: { id: string; label: string }[];
  /** 本机默认聊天模型在这个连接里时是那个模型的 `id`。 */
  defaultModel: string | null;
  selectable: boolean;
  /** `selectable` 为 false 时的原因。 */
  reason: HostModelSourceReason | null;
};

/** 配置给服务器的模型来自哪里：本机的连接（key 由 main 取），或手动填。 */
export type HostModelSource =
  | { kind: "local"; providerId: LlmProviderId; connectionId: string; model: string }
  | { kind: "manual"; type: HostProviderType; baseUrl: string; authScheme?: HostProviderAuthScheme; model: string; key: string };

/** `source` 为 null 是移除模型，服务器回到「手」。 */
export type HostSetModelRequest = { hostId: string; requestId: string; source: HostModelSource | null };

/** 三步：写入配置 → 重启服务 → 重新连接。 */
export type HostModelStage = "write" | "restart" | "reconnect";

/**
 * 停在哪一步为什么停：`busy` 服务器上有任务在运行；`rejected` 服务器拒绝了配置（`message` 是原因）；
 * `not-reconnected` 60 秒内没重新连上；`error` 其他失败（`message` 已脱敏）。
 */
export type HostModelFailure = { code: "busy" | "rejected" | "not-reconnected" | "error"; message?: string };

/**
 * `running` 进行中；`completed` 三步都完成；`failed` 停在 `stage`；
 * `manual` 配置已写入，但服务器不在 systemd 下，停在「重启服务」，要在服务器上手动重启。
 */
export type HostModelProgress = {
  requestId: string;
  stage: HostModelStage;
  state: "running" | "completed" | "failed" | "manual";
  /** 三步各自的耗时（毫秒）；renderer 只给进行中的那一步继续计时。 */
  elapsedMs: number[];
  failure?: HostModelFailure;
};
