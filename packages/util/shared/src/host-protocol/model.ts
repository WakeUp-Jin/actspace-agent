/**
 * `host.setModel`：在已配对的设备上给服务器配置、更换或移除它的模型（设计 agent-seed-deploy-and-remote-model.md 5.1）。
 * 服务器只有一个模型；`null` 移除它，服务器回到「手」。key 只在这条请求里出现一次，服务器把它写进自己的 env 文件，不回给任何调用方。
 */
export type HostProviderType = "openai-completions" | "openai-responses" | "anthropic-messages";
/** Anthropic 的认证方式：`x-api-key` 请求头，或 `Authorization: Bearer`。 */
export type HostProviderAuthScheme = "bearer" | "x-api-key";

export type HostSetModelInput = {
  readonly providerId: string;
  readonly type: HostProviderType;
  readonly baseUrl: string;
  /** 只对 `anthropic-messages` 有效；不给就沿用服务器的 `LLM_AUTH_SCHEME`，再没有就是 `x-api-key`。 */
  readonly authScheme?: HostProviderAuthScheme;
  readonly model: string;
  readonly key: string;
};
export type HostSetModelParams = { readonly model: HostSetModelInput | null };
/** `scheduled`：回复发出后服务器自己停机，由服务管理器拉起；`manual`：服务器不在 systemd 下，只写了配置，要手动重启。 */
export type HostSetModelResult = { readonly restart: "scheduled" | "manual" };

/** 服务器上还有活要干，`host.setModel` 什么都没改。这是 `HostError("CONFLICT")` 的消息：`HOST_BUSY: runs=1 subagents=0 background=0 tools=0`。 */
export type HostBusyCounts = { readonly runs: number; readonly subagents: number; readonly background: number; readonly tools: number };
export function formatHostBusyMessage(counts: HostBusyCounts): string {
  return `HOST_BUSY: runs=${counts.runs} subagents=${counts.subagents} background=${counts.background} tools=${counts.tools}`;
}
/** 认出 `formatHostBusyMessage` 写的消息，返回个数；不是就返回 null。 */
export function parseHostBusyMessage(message: string): HostBusyCounts | null {
  const match = /^HOST_BUSY: runs=(\d+) subagents=(\d+) background=(\d+) tools=(\d+)$/.exec(message);
  return match === null ? null : { runs: Number(match[1]), subagents: Number(match[2]), background: Number(match[3]), tools: Number(match[4]) };
}
