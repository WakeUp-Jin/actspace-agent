/** 配对码用的字母表：去掉容易看错的 `0 O 1 I L`。 */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789" as const;
export const PAIR_CODE_LENGTH = 8;
/** 同一个配对码输错这么多次就作废。 */
export const PAIR_CODE_MAX_WRONG_ATTEMPTS = 5;
export const PAIR_CODE_TTL_MS = 10 * 60_000;
export const CONNECTION_CODE_SCHEME = "actspace:" as const;
/** SSH 隧道连接码的前缀：`actspace+ssh://<SSH 配置别名>:<服务器上的端口>/<配对码>`。 */
export const SSH_CONNECTION_CODE_SCHEME = "actspace+ssh:" as const;
/** SSH 配置别名的写法，和桌面端 SSH 隧道表单的校验一致。 */
export const SSH_ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const PAIR_CODE_PATTERN = new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`);

/** 把用户输入的配对码整理成存储用的 8 位大写：去掉空格和横线，转大写。不合规返回 null。 */
export function normalizePairCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  return PAIR_CODE_PATTERN.test(code) ? code : null;
}
/** 显示用：`K7QD-M2XP`。 */
export function formatPairCode(code: string): string { return `${code.slice(0, 4)}-${code.slice(4)}`; }

export type DirectConnectionCode = { readonly kind: "direct"; readonly host: string; readonly port: number; readonly code: string };
export type SshConnectionCode = { readonly kind: "ssh"; readonly alias: string; readonly port: number; readonly code: string };
export type ConnectionCode = DirectConnectionCode | SshConnectionCode;

/** `actspace://192.168.1.20:4317/K7QD-M2XP`（IPv6 地址要带方括号），或 `actspace+ssh://EV:4317/K7QD-M2XP`。 */
export function formatConnectionCode(input: ConnectionCode): string {
  if (input.kind === "ssh") return `${SSH_CONNECTION_CODE_SCHEME}//${input.alias}:${input.port}/${formatPairCode(input.code)}`;
  const host = input.host.includes(":") && !input.host.startsWith("[") ? `[${input.host}]` : input.host;
  return `${CONNECTION_CODE_SCHEME}//${host}:${input.port}/${formatPairCode(input.code)}`;
}
function parsePortAndCode(portText: string, rawCode: string): { port: number; code: string } | null {
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let path: string;
  try { path = decodeURIComponent(rawCode); } catch { return null; }
  const code = normalizePairCode(path);
  return code === null ? null : { port, code };
}
/** 解析两种连接码，格式不对（含不合规的 SSH 别名）返回 null。配对码按 `normalizePairCode` 整理。 */
export function parseConnectionCode(input: string): ConnectionCode | null {
  const text = input.trim();
  const ssh = /^actspace\+ssh:\/\/([^\s/:?#@\[\]]+):(\d{1,5})\/([^\s/?#]+)$/.exec(text);
  if (ssh !== null) {
    if (!SSH_ALIAS_PATTERN.test(ssh[1]!)) return null;
    const rest = parsePortAndCode(ssh[2]!, ssh[3]!);
    return rest === null ? null : { kind: "ssh", alias: ssh[1]!, ...rest };
  }
  const match = /^actspace:\/\/(\[[0-9a-fA-F:.]+\]|[^\s/:?#@\[\]]+):(\d{1,5})\/([^\s/?#]+)$/.exec(text);
  if (match === null) return null;
  const rest = parsePortAndCode(match[2]!, match[3]!);
  return rest === null ? null : { kind: "direct", host: match[1]!.replace(/^\[|\]$/g, ""), ...rest };
}
/** 直连码对应的 WebSocket 地址（明文，V1 不加密）。SSH 码没有固定地址（隧道的本机端口由桌面端分配），所以不接受。 */
export function connectionCodeEndpoint(code: DirectConnectionCode): string {
  const host = code.host.includes(":") ? `[${code.host}]` : code.host;
  return `ws://${host}:${code.port}/rpc`;
}
