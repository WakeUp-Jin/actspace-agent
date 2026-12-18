import { connectionCodeEndpoint, isRecord, normalizePairCode, parseConnectionCode, type HostRole } from "@actspace/shared/host-protocol";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { HostLink, normalizeHostUrl, type ConnectionError, type HostConnection, type HostDescription, type HostLinkOptions } from "./host-link";
import { connectedHost, readSavedHosts, removeHost, renameHost, saveHost, setActiveHost, type SavedHost } from "./saved-hosts";

export type { HostConnection, HostDescription, HostModel, HostWorkspace } from "./host-link";
export { normalizeHostUrl, RECONNECT_DELAYS_MS } from "./host-link";
export type HostStatus = "connecting" | "ready" | "reconnecting" | "revoked" | "unauthenticated" | "failed";
export type HostView = {
  readonly hostId: string; readonly name: string; readonly address: string; readonly url: string;
  readonly deviceName: string; readonly pairedAt: string; readonly status: HostStatus;
  readonly maintenance: boolean; readonly retryAt: number | null; readonly lastConnectedAt: string | null;
  readonly error: string | null; readonly description: HostDescription | null; readonly role: HostRole | null;
  readonly running: ReadonlySet<string>; readonly approvals: ReadonlyMap<string, readonly ApprovalRequest[]>;
};
export type PendingApproval = { readonly hostId: string; readonly hostName: string; readonly sessionId: string; readonly request: ApprovalRequest };
export type HostsState = { readonly activeHostId: string | null; readonly hosts: readonly HostView[]; readonly pendingApprovals: readonly PendingApproval[] };
export type PairInput = { readonly connectionCode: string } | { readonly address: string; readonly code: string };
export type HostsStoreOptions = Omit<HostLinkOptions, "host">;
type Entry = { link: HostLink; view: HostView; connection: HostConnection | null; stop?: () => void };

/** Host 错误只在连接层翻译；不向界面暴露凭据或原始网络错误。 */
function connectionError(error: Pick<ConnectionError, "kind" | "closeCode"> | null, address: string, pairing = false): string | null {
  if (!error) return null;
  if (error.kind === "REVOKED" || error.closeCode === 4003) return "这台设备已在服务器上被移除，重新配对后才能用";
  if (error.kind === "UNAUTHENTICATED") return pairing ? "配对码无效或已过期，请在服务器上运行 actspace-agent pair 重新生成" : "登录已失效，请重新配对";
  if (pairing && error.kind === "LIMIT_EXCEEDED") return "尝试太频繁，请一分钟后再试";
  if (error.kind === "INCOMPATIBLE_PROTOCOL") return "服务器版本不兼容，请更新 Agent";
  if (error.kind === "FORBIDDEN") return "服务器身份不匹配，请确认地址后重新配对";
  return `连不上 ${address}：确认服务器上 Agent 在运行、端口已放行，并且这个网页是 http 打开的`;
}

function groupApprovals(requests: readonly ApprovalRequest[]): ReadonlyMap<string, readonly ApprovalRequest[]> {
  const grouped = new Map<string, ApprovalRequest[]>();
  for (const request of requests) {
    const list = grouped.get(request.sessionId) ?? [];
    list.push(request); grouped.set(request.sessionId, list);
  }
  return grouped;
}

/** 每台服务器独立拥有 socket、代次、重试计数和订阅；切换当前服务器不影响连接。 */
export class HostsStore {
  readonly #entries = new Map<string, Entry>();
  readonly #pairing = new Set<HostLink>();
  readonly #listeners = new Set<() => void>();
  readonly #storage: Storage;
  readonly #target: HostsStoreOptions["target"];
  readonly #options: HostsStoreOptions;
  #disposed = false;
  #started = false;
  #state: HostsState = { activeHostId: null, hosts: [], pendingApprovals: [] };

  constructor(options: HostsStoreOptions = {}) {
    this.#storage = options.storage ?? localStorage;
    this.#target = options.target ?? (typeof window === "undefined" ? undefined : window);
    this.#options = { ...options, storage: this.#storage, target: undefined };
    const saved = readSavedHosts(this.#storage);
    for (const host of saved?.hosts ?? []) {
      const link = this.#link(host);
      this.#entries.set(host.hostId, { link, view: this.#view(host), connection: null });
    }
    this.#state = { ...this.#state, activeHostId: saved?.hosts.some(host => host.hostId === saved.activeHostId) ? saved.activeHostId : saved?.hosts[0]?.hostId ?? null };
    this.#publish();
    this.#target?.addEventListener("online", this.#wake);
    this.#target?.addEventListener("visibilitychange", this.#wake);
  }

  getState = (): HostsState => this.#state;
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  start(): void {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    for (const entry of this.#entries.values()) entry.link.start();
  }

  async pair(input: PairInput, deviceName: string): Promise<string> {
    if (this.#disposed) throw new Error("连接管理器已关闭");
    let url: string, code: string;
    if ("connectionCode" in input) {
      const parsed = parseConnectionCode(input.connectionCode);
      if (!parsed) throw new Error("这不是连接码，应该像 actspace://1.2.3.4:4317/K7QD-M2XP");
      if (parsed.kind !== "direct") throw new Error("手机端不能用 SSH 隧道连接码");
      url = connectionCodeEndpoint(parsed); code = parsed.code;
    } else {
      url = normalizeHostUrl(input.address);
      const normalized = normalizePairCode(input.code);
      if (!normalized) throw new Error("配对码无效或已过期，请在服务器上运行 actspace-agent pair 重新生成");
      code = normalized;
    }
    const link = this.#link();
    this.#pairing.add(link);
    try {
      await link.pair(url, code, deviceName);
      if (this.#disposed) throw new Error("连接管理器已关闭");
      const host = link.getState().host!;
      const previous = this.#entries.get(host.hostId);
      previous?.stop?.(); previous?.link.dispose();
      saveHost(host, this.#storage);
      this.#entries.set(host.hostId, { link, view: this.#view(host), connection: null });
      this.#state = { ...this.#state, activeHostId: host.hostId };
      this.#sync(link);
      return host.hostId;
    } catch (error) {
      const failure = link.getState().error;
      link.dispose();
      throw new Error(connectionError(failure, new URL(url).host, true) ?? (error instanceof Error ? error.message : "配对失败"));
    } finally { this.#pairing.delete(link); }
  }

  setActive(hostId: string): void {
    if (!this.#entries.has(hostId)) return;
    setActiveHost(hostId, this.#storage);
    this.#state = { ...this.#state, activeHostId: hostId }; this.#publish();
  }
  rename(hostId: string, name: string): void {
    const entry = this.#entries.get(hostId), trimmed = name.trim();
    if (!entry || !trimmed) return;
    renameHost(hostId, trimmed, this.#storage); entry.link.rename(trimmed);
  }
  remove(hostId: string): void {
    const entry = this.#entries.get(hostId);
    if (!entry) return;
    this.#entries.delete(hostId); entry.stop?.(); entry.link.dispose(); removeHost(hostId, this.#storage);
    if (this.#state.activeHostId === hostId) this.#state = { ...this.#state, activeHostId: this.#entries.keys().next().value ?? null };
    this.#publish();
  }
  reconnect(hostId: string): void { const entry = this.#entries.get(hostId); if (entry?.link.getState().host?.token) void entry.link.resume(); }
  connectionOf(hostId: string): HostConnection | null { return this.#entries.get(hostId)?.connection ?? null; }
  reportError(hostId: string, error: unknown): void { this.#entries.get(hostId)?.link.reportError(error); }

  /** 审批响应后立即移除本机待办；Host 事件和重连快照仍是事实来源。 */
  approvalDecided(hostId: string, sessionId: string, requestId: string): void {
    const entry = this.#entries.get(hostId);
    if (!entry) return;
    const requests = entry.view.approvals.get(sessionId);
    if (!requests?.some(request => request.requestId === requestId)) return;
    this.#approvals(entry, sessionId, requests.filter(request => request.requestId !== requestId));
    this.#publish();
  }
  dispose(): void {
    this.#disposed = true;
    this.#target?.removeEventListener("online", this.#wake); this.#target?.removeEventListener("visibilitychange", this.#wake);
    for (const link of this.#pairing) link.dispose();
    for (const entry of this.#entries.values()) { entry.stop?.(); entry.link.dispose(); entry.connection = null; }
    this.#listeners.clear();
  }

  #link(host?: SavedHost): HostLink {
    const link = new HostLink({ ...this.#options, ...(host ? { host } : {}) });
    link.subscribe(() => this.#sync(link));
    return link;
  }
  #view(host: SavedHost): HostView {
    return { hostId: host.hostId, name: host.name, address: new URL(host.url).host, url: normalizeHostUrl(host.url), deviceName: host.deviceName ?? "", pairedAt: host.pairedAt,
      status: host.token ? "connecting" : "unauthenticated", maintenance: false, retryAt: null, lastConnectedAt: host.lastConnectedAt ?? null,
      error: host.token ? null : "登录已失效，请重新配对", description: null, role: null, running: new Set(), approvals: new Map() };
  }
  #sync(link: HostLink): void {
    if (this.#disposed) return;
    const state = link.getState(), host = state.host;
    const entry = host ? this.#entries.get(host.hostId) : undefined;
    if (!entry || entry.link !== link) return;
    const status = state.status === "idle" ? host!.token ? "connecting" : "unauthenticated" : state.status;
    const fresh = state.connection && entry.connection !== state.connection;
    entry.view = { ...entry.view, name: host!.name, status, description: state.description, role: state.description?.role ?? null,
      maintenance: state.maintenance, retryAt: state.retryAt, error: connectionError(state.error ?? (status === "revoked" ? { kind: "REVOKED" } : status === "unauthenticated" ? { kind: "UNAUTHENTICATED" } : null), entry.view.address) };
    if (entry.connection !== state.connection) {
      entry.stop?.(); entry.stop = undefined; entry.connection = state.connection;
      if (fresh) {
        const connection = state.connection!;
        const lastConnectedAt = new Date().toISOString();
        entry.view = { ...entry.view, approvals: groupApprovals(connection.hostSnapshot.approvals), running: new Set(connection.hostSnapshot.running), lastConnectedAt };
        connectedHost(host!.hostId, lastConnectedAt, this.#storage);
        entry.stop = connection.events.on(connection.hostSubscriptionId, value => {
          if (entry.connection !== connection || !isRecord(value)) return;
          if (value.kind === "settingsChanged") {
            const payload = value.payload;
            if (isRecord(payload) && Array.isArray(payload.changedNamespaces) && payload.changedNamespaces.includes("models")) {
              void link.refreshDescription();
            }
            return;
          }
          if (value.kind === "approvals" && typeof value.sessionId === "string" && Array.isArray(value.requests)) this.#approvals(entry, value.sessionId, value.requests as ApprovalRequest[]);
          else if (value.kind === "activity" && typeof value.sessionId === "string" && typeof value.running === "boolean") {
            if (entry.view.running.has(value.sessionId) === value.running) return;
            const running = new Set(entry.view.running);
            if (value.running) running.add(value.sessionId); else running.delete(value.sessionId);
            entry.view = { ...entry.view, running };
          } else if (value.kind === "state" && typeof value.state === "string") { link.setMaintenance(value.state !== "ready"); return; }
          else return;
          this.#publish();
        });
      }
    }
    if (status === "revoked" || status === "unauthenticated") entry.view = { ...entry.view, approvals: new Map(), running: new Set() };
    this.#publish();
  }
  #approvals(entry: Entry, sessionId: string, requests: readonly ApprovalRequest[]): void {
    const approvals = new Map(entry.view.approvals);
    if (requests.length) approvals.set(sessionId, requests); else approvals.delete(sessionId);
    entry.view = { ...entry.view, approvals };
  }
  #publish(): void {
    const hosts = [...this.#entries.values()].map(entry => entry.view);
    // 只扫描当前待审批集合，不读取会话历史；同一时间按服务器添加顺序和快照顺序稳定排序。
    const pendingApprovals = hosts.flatMap(host => [...host.approvals].flatMap(([sessionId, requests]) => requests.map(request => ({ hostId: host.hostId, hostName: host.name, sessionId, request }))));
    pendingApprovals.sort((a, b) => Date.parse(a.request.requestedAt) - Date.parse(b.request.requestedAt));
    this.#state = { ...this.#state, hosts, pendingApprovals };
    for (const listener of [...this.#listeners]) listener();
  }
  #wake = (): void => { for (const entry of this.#entries.values()) entry.link.wake(); };
}
