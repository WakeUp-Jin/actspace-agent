// 已配对的服务器，按首次添加顺序保存。name 是本机显示名。
export type SavedHost = { readonly hostId: string; readonly deviceId: string; readonly url: string; readonly token: string; readonly name: string; readonly pairedAt: string; readonly deviceName?: string; readonly lastConnectedAt?: string };
export type SavedHosts = { readonly version: 1; readonly activeHostId: string; readonly hosts: readonly SavedHost[] };

const KEY = "actspace.web.hosts";

function isSavedHost(value: unknown): value is SavedHost {
  if (!value || typeof value !== "object") return false;
  const host = value as Record<string, unknown>;
  try {
    const url = new URL(String(host.url));
    if (!["ws:", "wss:", "http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !["/", "/rpc", "/rpc/"].includes(url.pathname)) return false;
  } catch { return false; }
  if (["deviceName", "lastConnectedAt"].some(key => host[key] !== undefined && typeof host[key] !== "string")) return false;
  return ["hostId", "deviceId", "url", "token", "name", "pairedAt"].every(key => typeof host[key] === "string" && (key === "token" || (host[key] as string).length > 0));
}

export function readSavedHosts(storage: Storage = localStorage): SavedHosts | null {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
    if (value?.version !== 1 || typeof value.activeHostId !== "string" || !Array.isArray(value.hosts) || !value.hosts.every(isSavedHost)) return null;
    return value as unknown as SavedHosts;
  } catch { return null; }
}

/** 当前使用的 Host；token 为空表示已失效，需要重新配对。 */
export function activeSavedHost(storage: Storage = localStorage): SavedHost | null {
  const saved = readSavedHosts(storage);
  return saved?.hosts.find(host => host.hostId === saved.activeHostId) ?? null;
}

function write(value: SavedHosts | null, storage: Storage): void {
  try {
    if (value) storage.setItem(KEY, JSON.stringify(value)); else storage.removeItem(KEY);
  } catch { /* 存储不可用时只在本次页面内有效 */ }
}

export function saveHost(host: SavedHost, storage: Storage = localStorage): void {
  const hosts = [...(readSavedHosts(storage)?.hosts ?? [])];
  const index = hosts.findIndex(item => item.hostId === host.hostId);
  if (index < 0) hosts.push(host); else hosts[index] = host;
  write({ version: 1, activeHostId: host.hostId, hosts }, storage);
}

export function setActiveHost(hostId: string, storage: Storage = localStorage): void {
  const saved = readSavedHosts(storage);
  if (saved?.hosts.some(host => host.hostId === hostId)) write({ ...saved, activeHostId: hostId }, storage);
}

export function renameHost(hostId: string, name: string, storage: Storage = localStorage): void {
  const saved = readSavedHosts(storage);
  if (saved) write({ ...saved, hosts: saved.hosts.map(host => host.hostId === hostId ? { ...host, name } : host) }, storage);
}

export function connectedHost(hostId: string, lastConnectedAt: string, storage: Storage = localStorage): void {
  const saved = readSavedHosts(storage);
  if (saved) write({ ...saved, hosts: saved.hosts.map(host => host.hostId === hostId ? { ...host, lastConnectedAt } : host) }, storage);
}

/** 吊销或凭据失效：保留地址和设备名，方便重新配对。 */
export function clearHostToken(hostId: string, storage: Storage = localStorage): void {
  const saved = readSavedHosts(storage);
  if (!saved) return;
  write({ ...saved, hosts: saved.hosts.map(host => (host.hostId === hostId ? { ...host, token: "" } : host)) }, storage);
}

export function removeHost(hostId: string, storage: Storage = localStorage): void {
  const saved = readSavedHosts(storage);
  if (!saved) return;
  const hosts = saved.hosts.filter(host => host.hostId !== hostId);
  write(hosts.length ? { version: 1, activeHostId: saved.activeHostId === hostId ? hosts[0].hostId : saved.activeHostId, hosts } : null, storage);
}

/** 「Safari · iPhone」这样的默认设备名。 */
export function defaultDeviceName(userAgent: string = navigator.userAgent): string {
  const browser = /Edg\//.test(userAgent) ? "Edge" : /CriOS|Chrome\//.test(userAgent) ? "Chrome" : /FxiOS|Firefox\//.test(userAgent) ? "Firefox" : /Safari\//.test(userAgent) ? "Safari" : "浏览器";
  const system = /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) ? "iPad" : /Android/.test(userAgent) ? "Android" : /Mac OS X/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /Linux/.test(userAgent) ? "Linux" : "设备";
  return `${browser} · ${system}`;
}
