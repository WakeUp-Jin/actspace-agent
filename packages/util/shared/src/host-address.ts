/**
 * 服务器地址的判断，桌面端的 main 和 renderer 共用：
 * 粘贴连接码时提示「内网」（设计 agent-seed-deploy-and-remote-model.md 第 4 节），
 * 本机模型复制到服务器时判断「服务器连不到」（第 5.5 节）。纯字符串判断，不解析域名。
 */

function ipv4Octets(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (match === null) return null;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])] as [number, number, number, number];
  return octets.every((value) => value <= 255) ? octets : null;
}

/** 方括号和 IPv6 区域号（`%eth0`）去掉，转小写。 */
function bareHost(host: string): string {
  return host.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
}

/** IPv6 地址的第一组（16 位）；不是 IPv6 返回 null。 */
function firstHextet(host: string): number | null {
  if (!host.includes(":") || !/^[0-9a-f:.]+$/.test(host)) return null;
  const first = host.startsWith("::") ? "0" : host.split(":")[0]!;
  return /^[0-9a-f]{1,4}$/.test(first) ? Number.parseInt(first, 16) : null;
}

/** 回环：`localhost`、`127.0.0.0/8`、`::1`。 */
export function isLoopbackHostAddress(host: string): boolean {
  const value = bareHost(host);
  if (value === "localhost" || value === "::1") return true;
  return ipv4Octets(value)?.[0] === 127;
}

/**
 * 内网地址：IPv4 的 `10/8`、`172.16/12`、`192.168/16`、`100.64/10`、`169.254/16`，IPv6 的 `fc00::/7`、`fe80::/10`。
 * 回环不算（本机测试用连接码会写 127.0.0.1）。
 */
export function isPrivateHostAddress(host: string): boolean {
  const value = bareHost(host);
  const octets = ipv4Octets(value);
  if (octets !== null) {
    const [a, b] = octets;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  const hextet = firstHextet(value);
  if (hextet === null) return false;
  return (hextet >= 0xfc00 && hextet <= 0xfdff) || (hextet >= 0xfe80 && hextet <= 0xfebf);
}

/**
 * 「改用的地址」只替换连接码里的主机：不带端口、不带路径。带冒号的必须是 IPv6（至少两个冒号），
 * 否则 `1.2.3.4:4317` 会被当成一个 IPv6 样子的主机混进连接码。
 */
export function isReplacementHostText(text: string): boolean {
  const value = text.trim();
  if (value === "") return false;
  if (value.startsWith("[") !== value.endsWith("]")) return false;
  const bare = value.replace(/^\[|\]$/g, "");
  if (bare.includes(":")) return /^[0-9a-fA-F:.]+$/.test(bare) && bare.split(":").length >= 3;
  return /^[^\s/:?#@\[\]]+$/.test(bare);
}
