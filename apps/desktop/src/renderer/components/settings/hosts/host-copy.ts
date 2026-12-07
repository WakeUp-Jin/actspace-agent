import type { HostConnection, HostConnectionState } from "@actspace/shared/host-protocol";
import { connectionCodeEndpoint, formatConnectionCode, parseConnectionCode } from "@actspace/shared/host-protocol";
import { isPrivateHostAddress, isReplacementHostText, type RemoteHandToolStatus, type RemoteHandView } from "@actspace/shared";

// 「Agent 服务器」页的文案与纯函数：连接码解析、地址、状态、工具数、模型概述。

export const HOST_STATE_NAMES: Record<HostConnectionState, string> = {
  connected: "已连接",
  connecting: "连接中",
  offline: "离线",
  revoked: "设备授权已撤销",
  incompatible: "连接不兼容",
};

export function connectionError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/System credential encryption|safeStorage\.(?:encryptString|decryptString)|errKCAuthFailed/i.test(text)) return "本机凭据存储不可用，无法安全保存或读取服务器授权。请检查系统钥匙串或密钥环的解锁状态与访问权限后重试；若配对码已被使用，请重新生成。";
  if (/Invalid connection code/i.test(text)) return "连接码无效，请粘贴服务器上打印的以 actspace:// 或 actspace+ssh:// 开头的整行。";
  if (/Invalid URL|WSS URL|Invalid Host endpoint/.test(text)) return "请输入有效的服务器地址，例如 wss://agent.example.com/rpc。";
  if (/Pairing code.*invalid|expired/i.test(text)) return "配对码无效或已过期，请在服务器生成新的配对码后重试。";
  if (/already connected/.test(text)) return "这台服务器已经添加，请使用已有连接。";
  if (/rate|too many/i.test(text)) return "尝试次数过多，请稍后再试。";
  if (/certificate|CERT_|self.signed/i.test(text)) return "无法验证服务器证书，请检查证书配置。";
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

const hostPort = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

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

/** 列表行的地址：WebSocket 只显示 `主机:端口`，SSH 隧道显示 `SSH · 别名:端口`。 */
export function hostAddress(host: HostConnection): string {
  if (host.endpoint.kind !== "wss") return `SSH · ${host.endpoint.alias}:${host.endpoint.port}`;
  try { return new URL(host.endpoint.url).host || host.endpoint.url; } catch { return host.endpoint.url; }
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

/** 添加成功后的结果行：「已连接 ubuntu-dev · 手 · 14 个工具」；角色还没读到时只写「已连接 ubuntu-dev」。 */
export function connectedSummary(name: string, view: RemoteHandView | undefined): string {
  const parts = [`已连接 ${name}`];
  const role = roleLabel(view?.role ?? null);
  if (view && role) {
    parts.push(role);
    if (view.role === "hand") { if (view.toolsState === "ready") parts.push(toolCountLabel(view.tools.length)); }
    else { const models = modelSummary(view); if (models) parts.push(models); }
  }
  return parts.join(" · ");
}

export const TOOL_STATUS_MARKER: Record<Exclude<RemoteHandToolStatus, "ok">, { label: string; title: string }> = {
  "too-long": { label: "不可用", title: "代理工具名超过 64 个字符，不交给模型" },
  "invalid-name": { label: "不可用", title: "不是合法的工具名，不交给模型" },
};

export const TOOLS_FOOTNOTE = "工具清单由服务器决定。命令在服务器的沙箱里执行，是否允许在这台电脑上审批。";
