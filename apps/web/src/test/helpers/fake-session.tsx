import { createElement, type ReactNode } from "react";
import type { HostsState, HostsStore, HostConnection, HostDescription, HostView } from "../../connection/hosts-store";
import { HostEventRouter } from "../../connection/host-events";
import { HostsContext } from "../../connection/use-hosts";

export type Call = { method: string; params: Record<string, unknown> };
export type FakeClient = { calls: Call[]; call: (method: string, params?: Record<string, unknown>) => Promise<unknown> };

/** 按 method 返回结果的假 HostClient；handler 可抛错来模拟失败。 */
export function fakeClient(handler: (method: string, params: Record<string, unknown>, calls: Call[]) => unknown): FakeClient {
  const calls: Call[] = [];
  return { calls, call: async (method, params = {}) => { calls.push({ method, params }); return handler(method, params, calls); } };
}

type FakeConnection = HostConnection & { readonly description: HostDescription };
let nextId = 1;
export function fakeConnection(client: FakeClient, options: { hostId?: string; epoch?: string; models?: { id: string; provider: string; name: string }[] } = {}): FakeConnection {
  return {
    id: nextId++, client: client as unknown as HostConnection["client"], events: new HostEventRouter(), hostId: options.hostId ?? "h1", epoch: options.epoch ?? "e1",
    description: { role: "agent", hostName: options.hostId ?? "h1", platform: { os: "linux", arch: "arm64" }, state: "ready", workspaces: [{ id: "main", name: "Main", path: "/work/main" }], models: options.models ?? [{ id: "mock/mock", provider: "mock", name: "mock" }], defaultModel: options.models?.[0]?.id ?? "mock/mock", capabilities: { terminal: false, gitReview: false, browser: false } },
    hostSubscriptionId: "sub-host", hostSnapshot: { approvals: [], state: "ready", running: [] },
  } as FakeConnection;
}

/** 支持多个独立连接；每次 set 只替换指定的服务器。 */
export class FakeHostsStore {
  readonly errors: { hostId: string; error: unknown }[] = [];
  readonly #connections = new Map<string, HostConnection | null>();
  #state: HostsState = { activeHostId: null, hosts: [], pendingApprovals: [] };
  readonly #listeners = new Set<() => void>();
  constructor(connections: FakeConnection | readonly FakeConnection[] | null) {
    for (const connection of connections === null ? [] : Array.isArray(connections) ? connections : [connections as FakeConnection]) this.set(connection, false, connection.hostId);
  }
  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  getState = () => this.#state;
  connectionOf = (hostId: string) => this.#connections.get(hostId) ?? null;
  reportError = (hostId: string, error: unknown) => { this.errors.push({ hostId, error }); };
  approvalDecided = (_hostId: string, _sessionId: string, _requestId: string) => undefined;
  set(connection: FakeConnection | null, maintenance = false, hostId = connection?.hostId ?? "h1") {
    this.#connections.set(hostId, connection);
    const old = this.#state.hosts.find(host => host.hostId === hostId);
    const view: HostView = { hostId, name: hostId, address: `${hostId}:4317`, url: `ws://${hostId}:4317/rpc`, deviceName: "browser", pairedAt: "now",
      status: connection ? "ready" : "reconnecting", description: connection?.description ?? old?.description ?? null, role: connection?.description.role ?? null,
      maintenance, retryAt: null, lastConnectedAt: null, error: null, approvals: new Map(), running: new Set(connection?.hostSnapshot.running) };
    const hosts = old ? this.#state.hosts.map(host => host.hostId === hostId ? view : host) : [...this.#state.hosts, view];
    this.#state = { ...this.#state, activeHostId: this.#state.activeHostId ?? hostId, hosts };
    for (const listener of [...this.#listeners]) listener();
  }
}

export function hostsWrapper(store: FakeHostsStore) {
  return ({ children }: { children: ReactNode }) => createElement(HostsContext.Provider, { value: store as unknown as HostsStore }, children);
}

const at = "2026-10-17T00:00:00.000Z";
export const taskSnapshot = (overrides: Record<string, unknown> = {}) => ({ sessionId: "s1", revision: 1, paused: false, tasks: [], queue: [], runs: [], ...overrides });

/** 最小的 sessions.observe / sessions.page 回包。 */
export function observationFixture(sessionId: string, options: { title?: string | null; seq?: number } = {}) {
  const seq = options.seq ?? 5;
  const metadata = { title: options.title ?? "测试会话", pinned: false, archived: false };
  const snapshot = {
    kind: "session-snapshot", schemaVersion: 1, sessionId, createdAt: at, updatedAt: at, workspaceRoot: "/work/main", agentForm: "agent", agentMode: "agent", agentModeRevision: 3, throughJournalSeq: seq, permissionMode: "default", sessionGrants: [], accessState: "read-write",
    metadata, messages: [], tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    activity: { turnCount: 0, completedTurnCount: 0, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  };
  const contextEstimate = { schemaVersion: 1, estimatorVersion: "t", totalEstimatedTokens: 0, buckets: { systemPrompt: 0, tools: 0, rules: 0, skills: 0, summarizedConversation: 0, conversation: 0 }, contextWindow: 1000, model: null, percentUsed: 0, entries: [], summaries: [], requestId: null, throughJournalSeq: seq, updatedAt: at };
  return {
    kind: "session-observation", schemaVersion: 1, sessionId, snapshot,
    projection: { kind: "session-projection-snapshot", schemaVersion: 1, sessionId, throughJournalSeq: seq, values: { metadata, contextEstimate } },
    window: { events: [], fromSeq: seq + 1, throughJournalSeq: seq, beforeSeq: null, turnOffset: 0, requestOffset: 0 }, activeMessageIds: [], deferredToolCalls: [], watermarks: {},
  };
}

export const observeResult = (sessionId: string, options: { subscriptionId?: string; title?: string | null; tasks?: unknown; approvals?: unknown[]; output?: unknown } = {}) => ({
  subscriptionId: options.subscriptionId ?? "sub-1", epoch: "e1", generation: 1, sourceHostId: "h1", sourceEpoch: "e1", cursor: 1,
  snapshot: { observation: observationFixture(sessionId, options.title === undefined ? {} : { title: options.title }), tasks: options.tasks ?? taskSnapshot({ sessionId }), approvals: options.approvals ?? [], output: options.output ?? null },
});
