import type { HostConnection, HostConnectionState } from "@actspace/shared/host-protocol";
import { SSH_ALIAS_PATTERN, connectionCodeEndpoint, formatConnectionCode, parseConnectionCode } from "@actspace/shared/host-protocol";
import { isPrivateHostAddress, isReplacementHostText, type AddHostByCodeInput, type RemoteHandToolStatus, type RemoteHandView, type SshHostEntry } from "@actspace/shared";

// 「Agent 服务器」页的文案与纯函数：连接码解析、连接方式、SSH 主机、地址、状态、工具数、模型概述。

export const HOST_STATE_NAMES: Record<HostConnectionState, string> = {
  connected: "已连接",
  connecting: "连接中",
  offline: "离线",
  revoked: "设备授权已撤销",
  incompatible: "连接不兼容",
};

export function connectionError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/System credential encryption|safeStorage\.(?:encryptString|decryptString)|errKCAuthFailed/i.test(text)) {
    const check = /^Win/i.test(navigator.platform) ? "本机存储空间和访问权限" : "系统钥匙串或密钥环的解锁状态与访问权限";
    return `本机凭据存储不可用，无法安全保存或读取服务器授权。请检查${check}后重试。若配对码已被使用，请重新生成。`;
  }
  if (/Invalid connection code/i.test(text)) return "连接码无效，请粘贴服务器上打印的以 actspace:// 或 actspace+ssh:// 开头的整行。";
  if (/Invalid URL|WSS URL|Invalid Host endpoint/.test(text)) return "请输入有效的服务器地址，例如 wss://agent.example.com/rpc。";
  if (/Pairing code.*invalid|expired/i.test(text)) return "配对码无效或已过期，请在服务器生成新的配对码后重试。";
  if (/already connected/.test(text)) return "这台服务器已经添加，请使用已有连接。";
  if (/rate|too many/i.test(text)) return "尝试次数过多，请稍后再试。";
  if (/certificate|CERT_|self.signed/i.test(text)) return "无法验证服务器证书，请检查证书配置。";
  if (/System OpenSSH client not found/i.test(text)) return "本机找不到 OpenSSH 客户端，请检查是否已安装。";
  if (/Host key verification|REMOTE HOST IDENTIFICATION/.test(text)) return "SSH 服务器指纹未验证或已改变，请先在终端核实。";
  if (/Permission denied|authentication failed/i.test(text)) return "SSH 登录失败，请检查系统 SSH 密钥和配置。";
  if (/revoked|credential unavailable/i.test(text)) return "设备授权已失效，请移除连接后重新配对。";
  if (/identity changed|protocol|incompatible/i.test(text)) return "服务器身份或协议不匹配，请核实服务器配置。";
  return "连接未成功，请检查服务器地址、网络和服务器运行状态后重试。";
}

/** 从粘贴的文本里取出连接码：整行、前后带空白，或夹在终端输出里都行。 */
export function extractConnectionCode(text: string): string {
  const match = /actspace(?:\+ssh)?:\/\/\S+/.exec(text);
  return (match ? match[0] : text).trim();
}

export const hostPort = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

/** 粘贴的连接码解析结果：直连码带地址（和是不是内网地址），SSH 码带别名和端口；格式不对返回 null。 */
export type ConnectionCodeInfo =
  | { readonly kind: "direct"; readonly address: string; readonly host: string; readonly port: number; readonly privateAddress: boolean }
  | { readonly kind: "ssh"; readonly alias: string; readonly port: number };

export function describeConnectionCode(text: string): ConnectionCodeInfo | null {
  const parsed = parseConnectionCode(extractConnectionCode(text));
  if (!parsed) return null;
  if (parsed.kind === "ssh") return { kind: "ssh", alias: parsed.alias, port: parsed.port };
  return { kind: "direct", address: hostPort(parsed.host, parsed.port), host: parsed.host, port: parsed.port, privateAddress: isPrivateHostAddress(parsed.host) };
}

/** 连接码里的地址（`主机:端口`，IPv6 带方括号）；SSH 码和格式不对的返回 null。 */
export function connectionCodeAddress(text: string): string | null {
  const info = describeConnectionCode(text);
  return info?.kind === "direct" ? info.address : null;
}

/** 「公网地址」填的内容能不能替换码里的主机：空表示不改；其余必须换进去后仍是合法的连接码。 */
export function addressOverrideValid(text: string, override: string): boolean {
  const value = override.trim();
  if (value === "") return true;
  const parsed = parseConnectionCode(extractConnectionCode(text));
  if (parsed?.kind !== "direct" || !isReplacementHostText(value)) return false;
  const replaced = parseConnectionCode(formatConnectionCode({ ...parsed, host: value }));
  return replaced?.kind === "direct" && replaced.host.toLowerCase() === value.replace(/^\[|\]$/g, "").toLowerCase();
}

/** 连接码对应的 WebSocket 地址；格式不对返回 null。 */
export function connectionCodeUrl(text: string): string | null {
  const parsed = parseConnectionCode(extractConnectionCode(text));
  return parsed?.kind === "direct" ? connectionCodeEndpoint(parsed) : null;
}

/** 列表行的地址：直连显示 `主机:端口`，SSH 隧道显示 `别名:端口`（连接方式另由 `connectionMethodLabel` 标出）。 */
export function hostAddress(host: HostConnection): string {
  if (host.endpoint.kind !== "wss") return `${host.endpoint.alias}:${host.endpoint.port}`;
  try { return new URL(host.endpoint.url).host || host.endpoint.url; } catch { return host.endpoint.url; }
}

/** 行上的连接方式标签：直连 / SSH。 */
export function connectionMethodLabel(kind: HostConnection["endpoint"]["kind"]): "直连" | "SSH" {
  return kind === "ssh" ? "SSH" : "直连";
}

export function roleLabel(role: RemoteHandView["role"]): string | null {
  return role === "hand" ? "手" : role === "agent" ? "Agent" : null;
}

/** 「deepseek-chat」或「deepseek-chat 等 2 个模型」；没配模型返回 null。 */
export function modelSummary(view: Pick<RemoteHandView, "modelCount" | "firstModel">): string | null {
  if (view.modelCount <= 0) return null;
  const first = view.firstModel ?? "模型";
  return view.modelCount === 1 ? first : `${first} 等 ${view.modelCount} 个模型`;
}

export function toolCountLabel(count: number): string {
  return `${count} 个工具`;
}

export const TOOL_STATUS_MARKER: Record<Exclude<RemoteHandToolStatus, "ok">, { label: string; title: string }> = {
  "too-long": { label: "不可用", title: "代理工具名超过 64 个字符，不交给模型" },
  "invalid-name": { label: "不可用", title: "不是合法的工具名，不交给模型" },
};

/* ------------------------------------------------------------ 添加服务器：① 在本机仓库目录运行 */

export function deployCommand(alias: string): string {
  return `pnpm deploy:dev:agent ${alias}`;
}

/** 「服务器」下拉的候选：别名里带 `.` 的部署命令不接受，不列出。 */
export function deployHostOptions(hosts: readonly SshHostEntry[]): readonly SshHostEntry[] {
  return hosts.filter((entry) => !entry.alias.includes("."));
}

/* ------------------------------------------------------------ 添加服务器：② 粘贴连接码、连接方式 */

export type ConnectRoute = "direct" | "ssh";

/** 粘贴后按码的类型定默认连接方式：SSH 码默认走 SSH，直连码默认直连。 */
export function defaultRoute(info: ConnectionCodeInfo): ConnectRoute {
  return info.kind === "ssh" ? "ssh" : "direct";
}

/** 直连码手动切到「走 SSH」时预选的主机：地址和码里主机相同的那台，没有就第一台；本机没有 SSH 主机时是空串。 */
export function matchSshHost(hosts: readonly SshHostEntry[], host: string): string {
  if (hosts.length === 0) return "";
  const hit = hosts.find((entry) => entry.hostName !== null && entry.hostName.toLowerCase() === host.toLowerCase());
  return (hit ?? hosts[0]!).alias;
}

/** 「SSH 主机」下拉的候选：当前选中值即使不在本机 SSH 配置里也要显示（SSH 码的别名、`matchSshHost` 的兜底）。 */
export function sshHostSelectOptions(hosts: readonly SshHostEntry[], selected: string): readonly SshHostEntry[] {
  if (selected === "" || hosts.some((entry) => entry.alias === selected)) return hosts;
  return [...hosts, { alias: selected, hostName: null }];
}

export function sshHostOptionLabel(entry: SshHostEntry): string {
  return entry.hostName ? `${entry.alias} — ${entry.hostName}` : entry.alias;
}

export function sshAliasValid(value: string): boolean {
  return SSH_ALIAS_PATTERN.test(value);
}

/** 连接方式分段旁的说明文字：直连写需要放行的端口，走 SSH 选中后写用的别名、没选中写不需要开端口。 */
export const routePortLabel = (port: number): string => `需开 ${port} 端口`;
export const routeSshLabel = (selected: boolean, alias: string): string => (selected ? `经 ${alias}` : "无需开端口");

/** 直连尝试显示的地址（公网地址覆盖了主机时用覆盖后的）：配「连不上 …」的失败文案。 */
export function directAttemptAddress(info: Extract<ConnectionCodeInfo, { kind: "direct" }>, override: string): string {
  const host = override.trim() || info.host;
  return hostPort(host, info.port);
}

export const portFailMessage = (address: string): string => `连不上 ${address}，端口可能没放行`;

export const EXPIRED_OR_USED_CODE_MESSAGE = "这个连接码已经用掉了，请在服务器上重新生成。";
export const PAIR_AGAIN_COMMAND = "actspace-agent pair";

/** 粘贴框「连接」提交时交给 `hosts.addByCode` 的参数：SSH 码可以换别名；直连码可能改走 SSH 或改地址。 */
export function buildAddByCodeInput(input: {
  readonly code: string;
  readonly requestId: string;
  readonly info: ConnectionCodeInfo;
  readonly route: ConnectRoute;
  readonly sshAlias: string;
  readonly override: string;
}): AddHostByCodeInput {
  const { code, requestId, info, route, sshAlias, override } = input;
  if (info.kind === "ssh" || route === "ssh") return { code, requestId, sshAlias };
  const address = override.trim();
  return { code, requestId, ...(address ? { address } : {}) };
}
