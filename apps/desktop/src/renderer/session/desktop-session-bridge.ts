import type { DesktopBridge } from "@actspace/shared/desktop-bridge";
import { ClientSessionStore } from "@actspace/client/sessions";
import type { RuntimeDesktopSessionProjection, RuntimeLiveEvent, RuntimeSessionSnapshot, RuntimeSessionProjectionInput, RuntimeSessionObservation } from "@actspace/shared/runtime-v2";

export type DesktopSessionTransport = {
  readonly inspectSession: (input: RuntimeSessionProjectionInput) => Promise<RuntimeDesktopSessionProjection>;
  readonly observeSession?: (input: RuntimeSessionProjectionInput) => Promise<RuntimeSessionObservation>;
  readonly subscribeLive: (listener: (event: RuntimeLiveEvent) => void) => () => void;
  readonly reportObserved?: DesktopBridge["sessions"]["setObserved"];
};
export type DesktopSessionApi = {
  readonly getSessionProjectionSnapshot: DesktopSessionTransport["inspectSession"];
  readonly onSessionLiveEvent: (listener: (envelope: { readonly event: RuntimeLiveEvent }) => void) => () => void;
  readonly getSessionObservation?: (input: RuntimeSessionProjectionInput) => Promise<RuntimeSessionObservation>;
  /**
   * 状态保留所有选中、运行和订阅的会话，正文只推送正在查看的会话。
   * 不传则不上报，主进程只按 LRU 回收。
   */
  readonly setObservedSessions?: DesktopBridge["sessions"]["setObserved"];
};
export type DesktopSessionBridgeOptions = {
  /** refresh 失败后的重试间隔；用完仍失败就停下，错误留在 cell 的 `status/error` 上。 */
  readonly retryDelaysMs?: readonly number[];
};
const REFRESH_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

export function createDesktopSessionBridge(api: DesktopSessionApi, store = new ClientSessionStore(), options: DesktopSessionBridgeOptions = {}): DesktopSessionBridge {
  return new DesktopSessionBridge({ ...(api.setObservedSessions ? { reportObserved: api.setObservedSessions } : {}), inspectSession: async input => {
    if (!api.getSessionObservation) return api.getSessionProjectionSnapshot(input);
    const observation = await api.getSessionObservation(input);
    return { kind: "session-projection", schemaVersion: 1, sessionId: observation.sessionId, throughJournalSeq: observation.projection.throughJournalSeq, snapshot: observation.snapshot, values: observation.projection.values, window: observation.window ?? { events: [], fromSeq: observation.projection.throughJournalSeq + 1, throughJournalSeq: observation.projection.throughJournalSeq, beforeSeq: null, turnOffset: 0, requestOffset: 0 }, activeMessageIds: observation.activeMessageIds, deferredToolCalls: observation.deferredToolCalls, watermarks: observation.watermarks };
  }, ...(api.getSessionObservation ? { observeSession: api.getSessionObservation } : {}), subscribeLive: listener => api.onSessionLiveEvent(({ event }) => listener(event)) }, store, options);
}

/** One event window for every target, with independent Host values and live overlays. */
export class DesktopSessionBridge {
  #unsubscribeLive: (() => void) | undefined;
  #disposed = false;
  readonly #refreshes = new Map<string, Promise<void>>();
  readonly #pendingRefresh = new Set<string>();
  readonly #watched = new Map<string, number>();
  #running: readonly string[] = [];
  readonly #historyLoads = new Map<string, Promise<void>>();
  readonly #retryTimers = new Map<ReturnType<typeof setTimeout>, () => void>();
  readonly #retryDelaysMs: readonly number[];
  #unsubscribeStore: (() => void) | undefined;
  #panesVisible = true;
  #chatVisible = true;
  #reportedObserved: string | null = null;
  constructor(private readonly transport: DesktopSessionTransport, readonly store = new ClientSessionStore(), options: DesktopSessionBridgeOptions = {}) {
    this.#retryDelaysMs = options.retryDelaysMs ?? REFRESH_RETRY_DELAYS_MS;
  }
  /** 保留后台运行的结束事件，不为此打开或重读它们的消息页。 */
  setRunningSessions(ids: readonly string[]): void {
    this.#running = ids;
    this.#reportObserved();
  }
  setVisibility(panesVisible: boolean, chatVisible: boolean): void {
    this.#panesVisible = panesVisible;
    this.#chatVisible = chatVisible;
    this.#reportObserved();
  }
  /** 选中、运行和订阅的会话合并上报。dispose 不上报，避免重建 bridge 时短暂清空。 */
  #reportObserved(): void {
    const report = this.transport.reportObserved;
    if (report === undefined || this.#disposed) return;
    const visible = new Set(this.#watched.keys());
    const ids = new Set(visible);
    for (const id of this.#running) ids.add(id);
    if (this.store.selectedSessionId !== null) ids.add(this.store.selectedSessionId);
    if (this.#chatVisible && this.store.selectedSessionId !== null) visible.add(this.store.selectedSessionId);
    const next = { observed: [...ids].sort(), streaming: this.#panesVisible ? [...visible].sort() : [] };
    const key = JSON.stringify(next);
    if (key === this.#reportedObserved) return;
    this.#reportedObserved = key;
    try { report(next); } catch (error) { console.error("Reporting observed Sessions failed", error); }
  }
  start(): void {
    this.#disposed = false;
    this.#reportedObserved = null;
    let selected = this.store.selectedSessionId;
    this.#unsubscribeStore ??= this.store.subscribe(() => {
      if (this.store.selectedSessionId === selected) return;
      selected = this.store.selectedSessionId;
      this.#reportObserved();
    });
    this.#reportObserved();
    this.#unsubscribeLive ??= this.transport.subscribeLive(event => this.#applyLive(event));
  }
  #applyLive(event: RuntimeLiveEvent): void {
    // List changes and service reconnects carry no Session id and are the sidebar's to handle; each observed Session gets its own resync-required.
    if (!event.sessionId) return;
    const type = event.update?.event.type;
    // A rewound Journal restarts its seqs below the cell's; nothing merges until a full reload replaces it.
    // Retained cells of Sessions nobody watches reset too, so reopening one replaces it instead of merging.
    if (type === "session/rewound" && !this.store.isResetting(event.sessionId)) this.store.reset(event.sessionId);
    const applied = this.store.applyLiveEvent(event);
    if (this.store.selectedSessionId !== event.sessionId && !this.#watched.has(event.sessionId)) return;
    if (!applied || event.kind === "resync-required" || type === "compaction/end" || type === "recovery/end" || type === "surface/replaced" || type === "session/rewound") {
      this.#pendingRefresh.add(event.sessionId); this.#refresh(event.sessionId);
    }
  }
  async open(sessionId: string): Promise<RuntimeSessionSnapshot> {
    if (this.#disposed) throw new Error("Session bridge disposed.");
    this.store.select(sessionId);
    const generation = this.store.beginRequest(sessionId);
    return this.#load({ sessionId }, generation);
  }
  /** Observe a related Session without changing the selected conversation. */
  watch(sessionId: string): () => void {
    this.#watched.set(sessionId, (this.#watched.get(sessionId) ?? 0) + 1);
    if (this.#watched.get(sessionId) === 1) {
      this.#reportObserved();
      this.#pendingRefresh.add(sessionId);
      this.#refresh(sessionId);
    }
    return () => {
      const count = (this.#watched.get(sessionId) ?? 1) - 1;
      if (count > 0) this.#watched.set(sessionId, count);
      else { this.#watched.delete(sessionId); this.#pendingRefresh.delete(sessionId); this.#reportObserved(); }
    };
  }
  /** Reload a Session whose Journal was rewound; the window that asked for the rewind calls this once it is accepted. */
  reset(sessionId: string): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    this.store.reset(sessionId);
    this.#pendingRefresh.add(sessionId); this.#refresh(sessionId);
    return this.#refreshes.get(sessionId) ?? Promise.resolve();
  }
  refreshRelated(sessionId: string): Promise<void> {
    if (!this.#watched.has(sessionId)) return Promise.resolve();
    this.#pendingRefresh.add(sessionId); this.#refresh(sessionId);
    return this.#refreshes.get(sessionId) ?? Promise.resolve();
  }
  loadEarlierHistory(sessionId: string): Promise<void> {
    const pending = this.#historyLoads.get(sessionId);
    if (pending) return pending;
    const beforeSeq = this.store.get(sessionId).window?.beforeSeq;
    if (beforeSeq == null || this.#disposed) return Promise.resolve();
    const generation = this.store.get(sessionId).requestGeneration;
    const job = this.#load({ sessionId, beforeSeq }, generation).then(() => undefined).finally(() => this.#historyLoads.delete(sessionId));
    this.#historyLoads.set(sessionId, job); return job;
  }
  #refresh(sessionId: string): void {
    if (this.#refreshes.has(sessionId)) return;
    const current = () => !this.#disposed && (this.store.selectedSessionId === sessionId || this.#watched.has(sessionId));
    const job = (async () => {
      while (this.#pendingRefresh.delete(sessionId) && current()) {
        // 失败时 #load 已经把错误写进 cell；按退避重试，成功的 applyEnvelope 会清掉错误。
        for (let attempt = 0; ; attempt++) {
          try { await this.#load({ sessionId }, this.store.get(sessionId).requestGeneration); break; }
          catch (error) {
            const delay = this.#retryDelaysMs[attempt];
            if (delay === undefined) { console.error("Session refresh failed after retries", error); return; }
            await this.#wait(delay);
            if (!current()) return;
          }
        }
      }
    })().finally(() => { this.#refreshes.delete(sessionId); if (this.#pendingRefresh.has(sessionId)) this.#refresh(sessionId); });
    this.#refreshes.set(sessionId, job);
  }
  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#retryTimers.delete(timer); resolve(); }, ms);
      this.#retryTimers.set(timer, resolve);
    });
  }
  async #load(input: RuntimeSessionProjectionInput, generation: number): Promise<RuntimeSessionSnapshot> {
    try {
      const envelope = await this.transport.inspectSession(input);
      if (envelope.sessionId !== input.sessionId) throw new Error("Session projection identity mismatch.");
      if (!this.#disposed) this.store.applyEnvelope(envelope, generation);
      return envelope.snapshot;
    } catch (error) { this.store.markError(input.sessionId, error, generation); throw error; }
  }
  dispose(): void {
    this.#watched.clear();
    this.#running = [];
    this.#disposed = true; this.#unsubscribeLive?.(); this.#unsubscribeLive = undefined; this.#unsubscribeStore?.(); this.#unsubscribeStore = undefined; this.#pendingRefresh.clear();
    // 等待中的重试立即结束，循环看到 disposed 后退出。
    for (const [timer, resolve] of this.#retryTimers) { clearTimeout(timer); resolve(); }
    this.#retryTimers.clear();
  }
}
