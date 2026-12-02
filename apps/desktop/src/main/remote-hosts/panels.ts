import { createSubagentListState, projectSubagentTranscript, subagentListItems } from "@actspace/client/sessions";
import { CONTEXT_BUCKET_REGISTRY } from "@actspace/shared";
import type {
  ContextEntriesInput, ContextEntriesPage, ContextEntryInput, ContextEntryText, ContextEstimateView, ContextPanelBucketKey, ContextPanelResponse, ContextPathsInput, ContextPathsPage,
  DescribeContextPanelInput, ManagedContextProjection, SessionEvent, SubagentListItem,
} from "@actspace/shared";
import type { HostMethod, SessionPanelName, SessionPanelResult, SessionRef } from "@actspace/shared/host-protocol";
import type { BackgroundBashTaskView, RuntimeSessionObservation } from "@actspace/shared/runtime-v2";
import { ContextPanelService, type ContextPanelRuntime } from "../runtime-v2/context-panel-service";
import { parseRemoteSessionKey } from "./session-router";

/**
 * 远端会话（完整 Agent 模式）的三个右侧面板：子 Agent、后台任务、上下文（设计 agent-core-seed-and-hand.md §10）。
 * Host 的 `sessions.panel` 返回的数据在这里转成本机面板用的同一份视图类型，renderer 的面板组件不分本机或远端。
 */

type PanelHost = { call(hostId: string, method: HostMethod, params: Record<string, unknown>): Promise<unknown> };
type PanelOf<N extends SessionPanelName> = Extract<SessionPanelResult, { panel: N }>;

/** 运行中的面板内容在没有变化通知时，最多这么久重读一次（兜底，不低于 1 秒）。 */
export const RUNNING_REFRESH_MS = 5000;
/** 子 Agent 的过程只能整段重读；同一个子 Agent 至少隔这么久才再问 Host。 */
export const TRANSCRIPT_MIN_INTERVAL_MS = 1000;
const CACHE_LIMIT = 32;

/** 子 Agent 树 → 面板的行。树里只有折叠结果，没有实时动态、来信摘要和 token，这些行字段留空，界面不显示。 */
export function remoteSubagentItems(panel: PanelOf<"subagents">): SubagentListItem[] {
  return subagentListItems({ ...createSubagentListState(), tree: panel.tree });
}

export function remoteBackgroundTasks(panel: PanelOf<"background-tasks">): BackgroundBashTaskView[] {
  return [...panel.tasks];
}

/** 子 Agent 的会话页（`sessions.page` 读子会话 id）→ 面板里的对话记录。窗口只含最近的事件，运行中没有尚未落盘的文字。 */
export function remoteSubagentTranscript(observation: RuntimeSessionObservation): SessionEvent[] {
  return observation.window ? projectSubagentTranscript(observation.snapshot, observation.window.events) : [];
}

/**
 * 远端投影 → 上下文估算。本机的估算来自会话投影，远端没有这份投影，用引擎发布的清单：
 * 非对话明细进估算，对话明细由 describe 从清单的对话项取。没有清单（会话还没发过请求）时没有估算。
 */
export function remoteContextEstimate(projection: ManagedContextProjection | null): ContextEstimateView | null {
  const manifest = projection?.manifest;
  if (!projection || !manifest) return null;
  const buckets = Object.fromEntries(CONTEXT_BUCKET_REGISTRY.map(bucket => [bucket.key, manifest.buckets[bucket.key] ?? 0])) as Record<ContextPanelBucketKey, number>;
  const contextWindow = projection.model?.contextWindow ?? null;
  return {
    schemaVersion: 1, estimatorVersion: manifest.estimatorVersion, totalEstimatedTokens: manifest.totalEstimatedTokens, buckets, contextWindow,
    model: projection.model ?? null, percentUsed: contextWindow ? Math.min(100, manifest.totalEstimatedTokens / contextWindow * 100) : 0,
    entries: manifest.entries.filter(entry => entry.bucket !== "conversation" && entry.bucket !== "summarizedConversation").map(({ fullTextAvailable: _text, ...entry }) => entry),
    summaries: [], requestId: projection.request?.requestId ?? null, throughJournalSeq: projection.throughJournalSeq, updatedAt: null,
  };
}

/** 全文只在 Host 的引擎里，桌面端读不到：去掉「可看全文」，界面就不给入口。 */
export function remoteContextProjection(projection: ManagedContextProjection | null): ManagedContextProjection | null {
  const manifest = projection?.manifest;
  if (!projection || !manifest) return projection;
  return { ...projection, manifest: { ...manifest, entries: manifest.entries.map(({ fullTextAvailable: _text, ...entry }) => entry) } };
}

type Held = { value: SessionPanelResult; at: number; dirty: boolean };

/**
 * 按会话缓存三个面板的内容。Host 有变化时（`projection`、`tasks`、`session-changed` 事件）`invalidate`，
 * 下一次读才去问 Host；没变化就直接返回缓存，renderer 面板的定时读取不会变成对 Host 的轮询。
 */
export class RemotePanels {
  readonly #held = new Map<string, Held>();
  readonly #inflight = new Map<string, Promise<SessionPanelResult>>();
  readonly #versions = new Map<string, number>();
  readonly #transcripts = new Map<string, { events: SessionEvent[]; at: number }>();
  readonly #context: ContextPanelService;
  constructor(private readonly hosts: PanelHost, private readonly now: () => number = Date.now) {
    const runtime: ContextPanelRuntime = {
      readContextProjection: async key => remoteContextProjection(await this.#projection(key)),
      readSessionProjectionValue: async (key, name) => name === "contextEstimate" ? remoteContextEstimate(await this.#projection(key)) ?? undefined : undefined,
      readContextEntryText: async () => null,
      // 没有本机的历史索引：统计、趋势、事件为空，历史状态显示为不可用。
      sessionQuerySource: async () => null,
    };
    this.#context = new ContextPanelService(runtime, { contextHistory: () => { throw new Error("Remote Sessions have no local history index."); }, releaseContext: () => undefined });
  }

  /** Host 报告这个会话有变化。 */
  invalidate(ref: SessionRef): void {
    const prefix = `${ref.hostId}\0${ref.sessionId}\0`;
    for (const key of this.#held.keys()) if (key.startsWith(prefix)) this.#held.get(key)!.dirty = true;
    this.#versions.set(prefix, (this.#versions.get(prefix) ?? 0) + 1);
  }
  /** Host 断开或移除后，里面的内容不再可信。 */
  forgetHost(hostId: string): void {
    for (const key of [...this.#held.keys()]) if (key.startsWith(`${hostId}\0`)) this.#held.delete(key);
    for (const key of [...this.#transcripts.keys()]) if (key.startsWith(`${hostId}\0`)) this.#transcripts.delete(key);
  }

  async subagents(ref: SessionRef): Promise<SubagentListItem[]> { return remoteSubagentItems(await this.#panel(ref, "subagents") as PanelOf<"subagents">); }
  async backgroundTasks(ref: SessionRef): Promise<BackgroundBashTaskView[]> { return remoteBackgroundTasks(await this.#panel(ref, "background-tasks") as PanelOf<"background-tasks">); }

  async transcript(hostId: string, childSessionId: string): Promise<SessionEvent[]> {
    const key = `${hostId}\0${childSessionId}`, held = this.#transcripts.get(key);
    if (held && this.now() - held.at < TRANSCRIPT_MIN_INTERVAL_MS) return held.events;
    const observation = await this.hosts.call(hostId, "sessions.page", { sessionId: childSessionId }) as RuntimeSessionObservation;
    const events = remoteSubagentTranscript(observation);
    this.#transcripts.delete(key);
    if (this.#transcripts.size >= CACHE_LIMIT) this.#transcripts.delete(this.#transcripts.keys().next().value!);
    this.#transcripts.set(key, { events, at: this.now() });
    return events;
  }

  describeContext(input: DescribeContextPanelInput): Promise<ContextPanelResponse | null> { return this.#context.describe(input); }
  listContextPaths(input: ContextPathsInput): Promise<ContextPathsPage> { return this.#context.listPaths(input); }
  listContextEntries(input: ContextEntriesInput): Promise<ContextEntriesPage> { return this.#context.listEntries(input); }
  readContextEntry(input: ContextEntryInput): Promise<ContextEntryText> { return this.#context.readEntry(input); }

  async #projection(sessionKey: string): Promise<ManagedContextProjection | null> {
    const ref = parseRemoteSessionKey(sessionKey);
    if (!ref) return null;
    return (await this.#panel(ref, "context") as PanelOf<"context">).projection;
  }

  #panel(ref: SessionRef, panel: SessionPanelName): Promise<SessionPanelResult> {
    const base = `${ref.hostId}\0${ref.sessionId}\0`, key = base + panel, held = this.#held.get(key);
    if (held && !held.dirty && !(this.#running(held.value) && this.now() - held.at >= RUNNING_REFRESH_MS)) return Promise.resolve(held.value);
    const pending = this.#inflight.get(key);
    if (pending) return pending;
    const version = this.#versions.get(base) ?? 0;
    const operation = (async () => {
      const value = await this.hosts.call(ref.hostId, "sessions.panel", { sessionId: ref.sessionId, panel }) as SessionPanelResult;
      if (value.panel !== panel) throw new Error("Host answered another panel");
      this.#held.delete(key);
      if (this.#held.size >= CACHE_LIMIT) this.#held.delete(this.#held.keys().next().value!);
      // 读取期间 Host 又报告了变化：这份内容下次读取时重读。
      this.#held.set(key, { value, at: this.now(), dirty: (this.#versions.get(base) ?? 0) !== version });
      return value;
    })().finally(() => { this.#inflight.delete(key); });
    this.#inflight.set(key, operation);
    return operation;
  }

  #running(value: SessionPanelResult): boolean {
    if (value.panel === "subagents") return value.runningCount > 0;
    if (value.panel === "background-tasks") return value.tasks.some(task => task.status === "running");
    return false;
  }
}
