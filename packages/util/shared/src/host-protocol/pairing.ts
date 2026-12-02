/** 配对码用的字母表：去掉容易看错的 `0 O 1 I L`。 */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789" as const;
export const PAIR_CODE_LENGTH = 8;
/** 同一个配对码输错这么多次就作废。 */
export const PAIR_CODE_MAX_WRONG_ATTEMPTS = 5;
export const PAIR_CODE_TTL_MS = 10 * 60_000;
export const CONNECTION_CODE_SCHEME = "actspace:" as const;

const PAIR_CODE_PATTERN = new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`);

/** 把用户输入的配对码整理成存储用的 8 位大写：去掉空格和横线，转大写。不合规返回 null。 */
export function normalizePairCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  return PAIR_CODE_PATTERN.test(code) ? code : null;
}
/** 显示用：`K7QD-M2XP`。 */
export function formatPairCode(code: string): string { return `${code.slice(0, 4)}-${code.slice(4)}`; }

export type ConnectionCode = { readonly host: string; readonly port: number; readonly code: string };

/** `actspace://192.168.1.20:4317/K7QD-M2XP`；IPv6 地址要带方括号。 */
export function formatConnectionCode(input: ConnectionCode): string {
  const host = input.host.includes(":") && !input.host.startsWith("[") ? `[${input.host}]` : input.host;
  return `${CONNECTION_CODE_SCHEME}//${host}:${input.port}/${formatPairCode(input.code)}`;
}
/** 解析连接码，格式不对返回 null。配对码按 `normalizePairCode` 整理。 */
export function parseConnectionCode(input: string): ConnectionCode | null {
  const match = /^actspace:\/\/(\[[0-9a-fA-F:.]+\]|[^\s/:?#@\[\]]+):(\d{1,5})\/([^\s/?#]+)$/.exec(input.trim());
  if (match === null) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let path: string;
  try { path = decodeURIComponent(match[3]!); } catch { return null; }
  const code = normalizePairCode(path);
  if (code === null) return null;
  return { host: match[1]!.replace(/^\[|\]$/g, ""), port, code };
}
/** 连接码对应的 WebSocket 地址（明文，V1 不加密）。 */
export function connectionCodeEndpoint(code: ConnectionCode): string {
  const host = code.host.includes(":") ? `[${code.host}]` : code.host;
  return `ws://${host}:${code.port}/rpc`;
}
