// 「手」服务器列表 IPC（`hosts.handList`、`hosts.setHandEnabled`、`hosts.addByCode`、`events.handChanged`）。
// 设计：agent-core-seed-and-hand.md 第 7、12 节。每个连接一项；main 维护，renderer 只读。

import type { HostRole } from "../host-protocol/index";

export type RemoteHandToolStatus =
  /** 交给模型的代理工具。 */
  | "ok"
  /** 代理工具的整个名字超过 64 个字符，不交给模型。 */
  | "too-long"
  /** 不是合法的工具名，不交给模型。 */
  | "invalid-name";

export type RemoteHandToolView = {
  /** 服务器上的原工具名。 */
  name: string;
  /** 本机会话里的代理工具名：`<前缀>__<工具名>`。 */
  proxyName: string;
  status: RemoteHandToolStatus;
};

export type RemoteHandToolsState = "none" | "loading" | "ready" | "error";

export type RemoteHandView = {
  connectionId: string;
  hostId: string;
  name: string;
  /** 还没取到 `host.describe`（刚连上、离线过、或旧服务器）时是 null。 */
  role: HostRole | null;
  /** 这台服务器会回应 `hand.*`。 */
  hand: boolean;
  /** 「给本机会话使用」（手）/「同时当作手」（Agent）。手默认开，完整 Agent 默认关。 */
  enabled: boolean;
  /** 配对时生成，之后不变。 */
  prefix: string;
  toolsState: RemoteHandToolsState;
  tools: RemoteHandToolView[];
  /** 服务器命令沙箱可用与否；没取到清单时是 null。 */
  sandbox: boolean | null;
  /** 服务器会回应 `host.setModel`（`capabilities.setModel`）；没有的旧服务器不显示「配置模型」。 */
  canSetModel: boolean;
  /** 完整 Agent 配好的模型：数量和第一个的名字。 */
  modelCount: number;
  firstModel: string | null;
};

export type RemoteHandSetEnabledInput = { connectionId: string; enabled: boolean };
/**
 * 连接码 `actspace://主机:端口/配对码` 或 `actspace+ssh://别名:端口/配对码`；名称取服务器的主机名（SSH 码取别名）。
 * `address` 是「改用的地址」，只替换直连码的主机部分，端口和配对码不变；SSH 码不用它。
 * `sshAlias` 指定隧道别名，覆盖连接码的连接方式和名称；指定时忽略 `address`。
 */
export type AddHostByCodeInput = { code: string; requestId?: string; address?: string; sshAlias?: string };

export type SshHostEntry = { readonly alias: string; readonly hostName: string | null };
