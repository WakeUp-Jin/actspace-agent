import { COMPUTER_USE_RENDERER_ID, isComputerUseToolPreview, DEFAULT_AGENT_ID } from "@actspace/shared";
import { memberCallsOf } from "./member-call.js";
import { GlobalSessionIndex, SessionProjectionCache, SessionSummaryStore, createHistoryIndex, indexHistoryEvent, indexHistoryEvents, type HistoryIndex, type ProjectionCacheRead } from "@actspace/session-projection-cache";
import type { RuntimeDesktopSessionProjection, RuntimeSessionProjectionInput, RuntimeSessionUpdate, RuntimeProjectionValues, RuntimeJsonValue, RuntimeSessionObservation, RuntimeReadModelWatermarks, RuntimeWindowSupportFact } from "@actspace/shared/runtime-v2";
import { randomUUID } from "node:crypto";
import { agentFormComposition } from "@actspace/agent";
import { MAIN_AGENT_FORM } from "../main-agent-form.js";
import type { RuntimeSessionListItem, RuntimeSessionSnapshot } from "@actspace/shared/runtime-v2";
import type { MainAgentForm } from "@actspace/shared/runtime-v2";
import { coreEvent, surfaceNode } from "@actspace/shared/runtime-v2";
import type { EventCodecRegistry, SessionJournal } from "@actspace/session-journal";
import type { SessionHandle } from "@actspace/session-persistence";
import { SessionHandle as RuntimeSessionHandle } from "@actspace/session-persistence";
import { createSessionHeader } from "@actspace/session-journal";
import type { SessionStore } from "@actspace/session-persistence";
import { applySessionRecovery, classifySessionRecoveryAccess, type SessionRecoveryAccess } from "@actspace/session-persistence";
import { SessionReadModel } from "../projection/durable-session.js";
import type { RendererAllowlist } from "../projection/tool-dto.js";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { SessionProjectionService } from "@actspace/session-projection";
import type { SessionPrefixRewrite } from "@actspace/session-storage";

export class RuntimeSessionController {
  readonly store: SessionStore;
  readonly #open = new Map<string, SessionHandle>();
  readonly #external = new Map<string, SessionHandle>();
  readonly #ephemeral = new Set<string>();
  readonly #models = new Map<string, SessionReadModel>();
  /** 打开中的会话的位置索引（见 `liveIndex`），按日志对象存：重写或重新打开后的会话是另一份日志，旧索引跟着旧日志一起回收。 */
  readonly #liveIndexes = new WeakMap<SessionJournal, { readonly index: HistoryIndex; through: number }>();
  readonly #changes = new Map<string, Map<number, RuntimeProjectionValues>>();
  readonly #projectionListeners = new Set<(update: RuntimeSessionUpdate) => void>();
  /** Recency of open Sessions, oldest first; a touch moves a Session to the end. */
  readonly #recent = new Map<string, true>();
  readonly #pins = new Set<(sessionId: string) => boolean>();
  readonly #gates = new Set<SessionReleaseGate>();
  /** Sessions leaving `#open`: a reopen must wait for the old handle to release its writer lease. */
  readonly #closing = new Map<string, Promise<void>>();
  /** Cold Sessions being opened: a second resume waits for this open instead of contending for the writer lease. */
  readonly #opening = new Map<string, Promise<void>>();
  #observed: ReadonlySet<string> = new Set();
  #sweeping: Promise<void> | undefined;
  #sweepAgain = false;
  #sweepQueued = false;
  #disposed = false;
  readonly #cache: SessionProjectionCache;
  /** The projection service for registries that only read history: they apply contributors without closing the set of ids. */
  readonly #readOnlyProjection: SessionProjectionService | undefined;
  readonly #coldModels = new WeakMap<ProjectionCacheRead, { readonly model: SessionReadModel; readonly snapshot: RuntimeSessionSnapshot }>();
  readonly #globalIndex: GlobalSessionIndex;
  #globalIndexBuild: Promise<void> | undefined;
  #globalIndexReady = false;
  /** Summaries kept across runs; absent when the storage cannot name Journal versions (then every start folds every Journal). */
  readonly #summaries: SessionSummaryStore | undefined;

  subscribeProjection(listener: (update: RuntimeSessionUpdate) => void): () => void { this.#projectionListeners.add(listener); return () => { this.#projectionListeners.delete(listener); }; }

  /**
   * 内存里正在写的会话：主会话（`#open`）或外部登记的子 Agent 会话（`#external`）。
   * 读它们直接用内存里的日志和读模型，不整份重读文件；不刷新空闲计时（与 `getOpen` 不同）。
   */
  private liveSession(sessionId: string): SessionHandle | undefined { return this.#open.get(sessionId) ?? this.#external.get(sessionId); }

  private liveModel(session: SessionHandle): SessionReadModel {
    let model = this.#models.get(session.header.sessionId);
    if (!model) {
      const events = session.journal.readEvents();
      model = new SessionReadModel(session.header, this.options.registry, this.options.rendererAllowlist, this.options.projectionService).replay(events);
      this.#models.set(session.header.sessionId, model);
      // 位置索引用同一份事件建好，不为它再读一遍日志。
      if (!this.#liveIndexes.has(session.journal)) {
        const index = createHistoryIndex();
        indexHistoryEvents(events, index);
        this.#liveIndexes.set(session.journal, { index, through: events.at(-1)?.seq ?? -1 });
      }
      return model;
    }
    const seq = model.projections.throughSeq(session.header.sessionId);
    // `#changes` 留给 onEvent 推送时取用；子 Agent 会话的事件不经过这里的 onEvent，记下来只会越攒越多。
    const pushes = this.#open.get(session.header.sessionId) === session;
    for (const event of session.journal.eventsAfter(seq)) {
      const values = model.apply(event)?.values ?? {};
      if (!pushes) continue;
      const changes = this.#changes.get(session.header.sessionId) ?? new Map();
      changes.set(event.seq, values); this.#changes.set(session.header.sessionId, changes);
    }
    return model;
  }

  /**
   * 打开中的会话的位置索引：轮次、请求、提示词与工具记录、每次工具调用各在日志的哪些 seq。
   * 就地追加，每次只折叠上次之后新写入的事件；进度逐条记，中途读失败后重来不会重复折叠。
   */
  private liveIndex(session: SessionHandle): HistoryIndex {
    let entry = this.#liveIndexes.get(session.journal);
    if (!entry) { entry = { index: createHistoryIndex(), through: -1 }; this.#liveIndexes.set(session.journal, entry); }
    for (const event of session.journal.iterateEvents(entry.through + 1)) { indexHistoryEvent(entry.index, event); entry.through = event.seq; }
    return entry.index;
  }

  hasWork?: (id: string) => boolean;
  activeMemberCall(sessionId: string) {
    const session = this.getOpen(sessionId);
    return session && memberCallsOf(session)?.running?.route;
  }
  memberCall(sessionId: string, runId: string) {
    const session = this.getOpen(sessionId);
    const running = session && memberCallsOf(session)?.running;
    return running?.runId === runId ? running.route : undefined;
  }
  /** Resolve at use time. Neither an old task nor a Harness retains a peer connection. */
  memberPolicy?: () => {
    admit(binding: import("@actspace/shared/host-protocol").MemberBinding, sessionId: string, callId?: string): boolean;
    ceiling(binding: import("@actspace/shared/host-protocol").MemberBinding): import("@actspace/shared/runtime-v2").PermissionMode;
  } | undefined;
  readonly #parentOwners = new Map<string, string>();
  private owned<T extends { readonly lineage: unknown; readonly ownerAgentId?: string }>(snapshot: T): T {
    const parent = attachedParent(snapshot);
    const live = parent && this.liveSession(parent);
    const owner = live ? this.liveModel(live).snapshot(live.journal.validation.accessState).ownerAgentId
      : parent ? this.#parentOwners.get(parent) : snapshot.ownerAgentId;
    return owner === snapshot.ownerAgentId && owner ? snapshot : { ...snapshot, ownerAgentId: owner ?? DEFAULT_AGENT_ID };
  }
  private async resolveParent(snapshot: { readonly sessionId: string; readonly lineage: unknown }): Promise<void> {
    const parent = attachedParent(snapshot);
    if (!parent || parent === snapshot.sessionId) return;
    const live = this.liveSession(parent);
    if (live) return;
    // A kept summary carries the parent's own owner; reading the whole parent Journal for one field is the fallback.
    const kept = await this.#summaries?.current(parent);
    if (kept !== undefined) { this.#parentOwners.set(parent, kept.ownerAgentId ?? DEFAULT_AGENT_ID); return; }
    const read = await this.#cache.read(parent).catch(() => undefined);
    if (!read) return;
    const model = new SessionReadModel(read.header, this.options.registry, this.options.rendererAllowlist, this.#readOnlyProjection);
    model.projections.restore(parent, read.checkpoint);
    this.#parentOwners.set(parent, model.snapshot(read.accessState).ownerAgentId ?? DEFAULT_AGENT_ID);
  }
  // Keep the event source paired with its snapshot across a concurrent release or rewind.
  private async readModel(sessionId: string): Promise<{ model: SessionReadModel; snapshot: RuntimeSessionSnapshot } & (
    { live: SessionHandle; read?: never } | { read: ProjectionCacheRead; live?: never }
  )> {
    const live = this.liveSession(sessionId);
    if (live) { const model = this.liveModel(live); return { model, snapshot: this.snapshot(live), live }; }
    const read = await this.#cache.read(sessionId);
    // The cache returns the same read object until the journal grows, so an unchanged Session keeps its restored model.
    const built = this.#coldModels.get(read);
    if (built !== undefined) { await this.resolveParent(built.snapshot); return { ...built, snapshot: this.owned(built.snapshot), read }; }
    const model = new SessionReadModel(read.header, this.options.registry, this.options.rendererAllowlist, this.#readOnlyProjection);
    model.projections.restore(sessionId, read.checkpoint);
    const raw = model.snapshot(read.accessState);
    // Kept with the Session's own owner: a child's shown owner is its parent's and can change without this Journal changing.
    if (read.fingerprint !== undefined) this.#summaries?.record(read.fingerprint, this.summary(raw, model.header.createdWith.profileId));
    await this.resolveParent(raw);
    const snapshot = this.owned(raw);
    await this.repairGlobalIndex(snapshot, model.header.createdWith.profileId);
    this.#coldModels.set(read, { model, snapshot });
    return { model, snapshot, read };
  }

  /** Summaries are disposable; each controller rebuilds them from its selected storage. */
  private async repairGlobalIndex(snapshot: RuntimeSessionSnapshot, profileId: string): Promise<void> {
    if (!this.#globalIndexReady) return;
    const indexed = this.#globalIndex.get(snapshot.sessionId);
    if (indexed !== undefined && indexed.throughJournalSeq >= snapshot.throughJournalSeq) return;
    this.#globalIndex.replace(this.summary(snapshot, profileId));
  }

  private summary(snapshot: RuntimeSessionSnapshot, profileId: string): import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary {
    return { sessionId: snapshot.sessionId, throughJournalSeq: snapshot.throughJournalSeq, summaryVersion: SUMMARY_VERSION, createdAt: snapshot.createdAt, updatedAt: snapshot.updatedAt, workspaceRoot: snapshot.workspaceRoot, ...(snapshot.worktree ? { worktree: snapshot.worktree } : {}), profileId, agentForm: snapshot.agentForm, agentFormId: snapshot.agentFormId, agentMode: snapshot.agentMode, agentModeRevision: snapshot.agentModeRevision, title: snapshot.metadata.title, pinned: snapshot.metadata.pinned, archived: snapshot.metadata.archived, completedTurnCount: snapshot.activity.completedTurnCount, usage: snapshot.usage, accessState: snapshot.accessState, lineage: snapshot.lineage, ...(snapshot.harnessEngineer ? { harnessEngineer: snapshot.harnessEngineer } : {}), ...(snapshot.ownerAgentId ? { ownerAgentId: snapshot.ownerAgentId } : {}), ...(snapshot.space ? { space: snapshot.space } : {}) };
  }

  private async ensureGlobalIndex(): Promise<void> {
    if (this.#globalIndexReady) return;
    if (this.#globalIndexBuild) return this.#globalIndexBuild;
    this.#globalIndexBuild = (async () => {
      const ids = await this.store.listSessionIds();
      const summaries = [] as import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary[];
      // Each Session's own owner, and where the kept summaries sit: a child shows its parent's owner, known once every Session is in.
      const owners = new Map<string, string | undefined>();
      const kept: number[] = [];
      for (const sessionId of ids) {
        // A Journal that did not change since its summary was kept is not read again.
        const summary = this.liveSession(sessionId) ? undefined : await this.#summaries?.current(sessionId);
        if (summary !== undefined) { owners.set(sessionId, summary.ownerAgentId); kept.push(summaries.push(summary) - 1); continue; }
        try {
          const { snapshot, model } = await this.readModel(sessionId);
          const owner = model.projections.value(sessionId, "ownerAgentId");
          owners.set(sessionId, typeof owner === "string" ? owner : undefined);
          summaries.push(this.summary(snapshot, model.header.createdWith.profileId));
        }
        catch { /* corrupt sessions remain visible through the failed count */ }
      }
      for (const at of kept) {
        const parent = attachedParent(summaries[at]);
        // What resolveParent learns from the parent's Journal, taken from the parent's summary in this build.
        if (parent && parent !== summaries[at].sessionId && !this.liveSession(parent) && owners.has(parent)) this.#parentOwners.set(parent, owners.get(parent) ?? DEFAULT_AGENT_ID);
        summaries[at] = this.owned(summaries[at]);
      }
      this.#globalIndex.replaceAll(summaries);
      this.#globalIndexReady = true;
      this.#summaries?.retain(ids);
      await this.#summaries?.save();
    })().finally(() => { this.#globalIndexBuild = undefined; });
    return this.#globalIndexBuild;
  }

  /** Everything besides a Journal that decides its summary: the summary's shape, which events are understood, how they are folded. */
  private summaryKey(): string {
    // Built without the projection service: only the core projections feed a summary, and the set a Harness contributes changes between runs.
    const probe = new SessionReadModel(createSessionHeader({ sessionId: randomUUID(), createdAt: new Date(0).toISOString(), lineage: null, createdWith: this.creationProvenance() }), this.options.registry);
    return JSON.stringify([SUMMARY_VERSION, this.options.registry.digest, Object.entries(probe.projections.stateVersions).sort(([left], [right]) => left < right ? -1 : 1)]);
  }

  /**
   * A Session this process is about to close has its summary in memory. Keep it under the Journal version the writer
   * leaves, and the next start lists the Session without reading its Journal. Call after the last flush, before close.
   */
  private async keepSummary(session: SessionHandle): Promise<void> {
    const seq = session.lastSeq;
    // Only when the file holds exactly what the model folded: everything written, nothing appended since.
    const written = () => session.durabilityState === "healthy" && session.durableSeq === seq && session.lastSeq === seq;
    if (this.#summaries === undefined || !written()) return;
    try {
      await this.#summaries.recordWritten(session.header.sessionId, () => {
        const raw = this.liveModel(session).snapshot(session.journal.validation.accessState);
        return written() && raw.throughJournalSeq === seq ? this.summary(raw, session.header.createdWith.profileId) : undefined;
      });
    } catch { /* summaries are a rebuildable cache */ }
  }

  async readProjection(input: RuntimeSessionProjectionInput): Promise<RuntimeDesktopSessionProjection> {
    const { model, snapshot, read, live } = await this.readModel(input.sessionId);
    // 轮次、请求、提示词与工具记录各在哪些 seq：冷会话用缓存建好的索引，打开中的会话用就地维护的那份。
    const { starts, requests, prompts, toolSets } = live ? this.liveIndex(live) : read;
    const end = snapshot.throughJournalSeq + 1;
    const before = input.beforeSeq ?? end;
    if (!Number.isSafeInteger(before) || before < 0 || before > end || (input.afterSeq !== undefined && (!Number.isSafeInteger(input.afterSeq) || input.afterSeq < -1 || input.afterSeq >= end))) throw new Error("Invalid history cursor.");
    const turnsBefore = countBelow(starts, before);
    const from = input.afterSeq !== undefined ? input.afterSeq + 1 : turnsBefore <= HISTORY_PAGE_TURNS ? 0 : starts[turnsBefore - HISTORY_PAGE_TURNS];
    const until = input.afterSeq !== undefined ? end : before;
    let journal = live ? live.journal.readEvents(from, until) : await this.#cache.events(read, from, until);
    if (input.afterSeq === undefined && !input.includeToolDetails) journal = slimHistoryWindow(journal);
    const maxEvents = Math.max(1, Math.min(input.maxWindowEvents ?? 2_000, 2_000));
    const maxBytes = Math.max(4_096, Math.min(input.maxWindowBytes ?? 2_000_000, 2_000_000));
    // 每条事件最多序列化一次，大小记下来，后面判断工具详情要不要延后时接着用。
    const sizes = new Map<SessionEventEnvelopeV1, number>();
    const sizeOf = (event: SessionEventEnvelopeV1): number => {
      let size = sizes.get(event);
      if (size === undefined) { size = JSON.stringify(event).length; sizes.set(event, size); }
      return size;
    };
    // 窗口超出预算时裁掉头部。从尾部往前量，量到装不下为止，裁掉的那些不用序列化；至少留一条。
    // `bytes` 与 JSON.stringify(留下的事件).length 等价（元素长度 + 逗号 + 方括号）。
    let bytes = 1;
    let trimmed = journal.length;
    while (trimmed > 0 && journal.length - trimmed < maxEvents) {
      const next = bytes + sizeOf(journal[trimmed - 1]) + 1;
      if (next > maxBytes && trimmed < journal.length) break;
      bytes = next;
      trimmed -= 1;
    }
    if (trimmed > 0 && input.afterSeq === undefined) {
      // Start a history page at the next whole turn when one fits the budget.
      // The cursor retains the omitted fragment for the preceding page. A single
      // oversized turn still makes bounded progress instead of returning empty.
      const nextStart = starts[countBelow(starts, journal[trimmed].seq)];
      if (nextStart !== undefined && nextStart < until) {
        let aligned = trimmed;
        while (aligned < journal.length && journal[aligned].seq < nextStart) aligned += 1;
        if (aligned < journal.length) trimmed = aligned;
      }
    }
    if (trimmed > 0) journal = journal.slice(trimmed);
    const windowFrom = journal[0]?.seq ?? until;
    // 打开中的会话的索引会就地增长，下面还有 await：两个偏移现在就算好，不让中途写入的新一轮挪动它们。
    const turnOffset = countBelow(starts, windowFrom);
    const requestOffset = countBelow(requests, windowFrom);
    // 提示词与工具定义只在变化时记一次（agent-spec-request-record.md §4.3）。窗口不从头开始时，补上起点之前最近的一条，
    // 让窗口内每次请求都能找到自己生效的提示词与工具；它们不计入窗口的事件数/字节预算。
    const carried = [latestBefore(prompts, windowFrom), latestBefore(toolSets, windowFrom)].filter((seq): seq is number => seq !== null).sort((a, b) => a - b);
    if (carried.length > 0) {
      const records = (await Promise.all(carried.map(seq => live ? live.journal.readEvents(seq, seq + 1) : this.#cache.events(read, seq, seq + 1)))).flat();
      journal = [...records, ...journal];
    }
    // 窗口只扫一遍：对话里出现的消息、每次工具调用的事件 seq、哪些调用带着超过延后阈值的事件。
    const messageIds = new Set<string>();
    const calls = new Map<string, { readonly eventSeqs: number[]; oversized: boolean }>();
    for (const event of journal) {
      const node = surfaceNode(event);
      if (node) messageIds.add(node.messageId);
      const callId = eventData(event)?.callId;
      if (typeof callId !== "string") continue;
      let call = calls.get(callId);
      if (!call) { call = { eventSeqs: [], oversized: false }; calls.set(callId, call); }
      call.eventSeqs.push(event.seq);
      if (!input.includeToolDetails && !call.oversized && sizeOf(event) > DEFERRED_DETAIL_BYTES) call.oversized = true;
    }
    const deferredToolCalls = [...calls].flatMap(([callId, call]) => call.oversized ? [callId] : []);
    const deferred = new Set(deferredToolCalls);
    const boundedJournal = journal.map(event => {
      const data = eventData(event);
      return data && typeof data.callId === "string" && deferred.has(data.callId) ? boundToolEvent(event) : event;
    });
    const windowSnapshot = { ...snapshot,
      messages: snapshot.messages.filter(message => messageIds.has(message.messageId)).map(message => message.kind === "tool-result" && message.callId && deferred.has(message.callId) ? { ...message, content: "" } : message),
      tools: snapshot.tools.filter(tool => calls.has(tool.callId)).map(tool => deferred.has(tool.callId) ? { ...tool, modelOutput: null, detail: [] } : tool),
    };
    const projectionValues = model.projections.snapshot(input.sessionId).values;
    const values = publicValues(projectionValues);
    const support: RuntimeWindowSupportFact[] = [];
    const surface = projectionValues.surface;
    if (surface && typeof surface === "object" && !Array.isArray(surface) && typeof (surface as Record<string, unknown>).replaceGeneration === "number") support.push({ kind: "surface", replaceGeneration: (surface as Record<string, number>).replaceGeneration });
    for (const [callId, call] of calls) support.push({ kind: "tool-call", callId, eventSeqs: call.eventSeqs });
    return { kind: "session-projection", schemaVersion: 1, sessionId: input.sessionId, throughJournalSeq: snapshot.throughJournalSeq,
      snapshot: windowSnapshot, values, activeMessageIds: snapshot.messages.map(message => message.messageId), deferredToolCalls,
      watermarks: watermarksFor(live, snapshot.throughJournalSeq, until - 1),
      window: { events: boundedJournal, fromSeq: windowFrom, throughJournalSeq: until - 1, beforeSeq: windowFrom > 0 ? windowFrom : null, turnOffset, requestOffset, support, deferredDetails: deferredToolCalls.map(callId => ({ sessionId: input.sessionId, callId, kind: "tool" as const })) } };
  }

  async readObservation(input: RuntimeSessionProjectionInput): Promise<RuntimeSessionObservation> {
    const envelope = await this.readProjection(input);
    const projection = Object.freeze({ kind: "session-projection" as const, schemaVersion: 1 as const, sessionId: envelope.sessionId, throughJournalSeq: envelope.throughJournalSeq, values: envelope.values });
    return Object.freeze({ kind: "session-observation" as const, schemaVersion: 1 as const, sessionId: envelope.sessionId, projection, snapshot: envelope.snapshot, window: envelope.window, activeMessageIds: envelope.activeMessageIds, deferredToolCalls: envelope.deferredToolCalls, watermarks: envelope.watermarks ?? watermarksFor(this.#open.get(input.sessionId), envelope.throughJournalSeq, envelope.window.throughJournalSeq) });
  }

  async browseToolDetail(sessionId: string, callId: string) {
    const source = await this.readModel(sessionId);
    const tool = source.snapshot.tools.find(item => item.callId === callId);
    if (!tool) throw new Error("Tool detail is unavailable.");
    const { live, read } = source;
    // 打开中的会话按索引只读这次调用自己的事件，不把整份日志读出来再按 callId 过滤。
    const journal = live
      ? eventsAt(live.journal, this.liveIndex(live).calls[callId] ?? [])
      : (await Promise.all((read.calls[callId] ?? []).map(seq => this.#cache.events(read, seq, seq + 1)))).flat();
    return { snapshot: { ...source.snapshot, tools: [tool] }, journal, history: { before: null, throughJournalSeq: source.snapshot.throughJournalSeq } };
  }

  async browseSessions() {
    await this.ensureGlobalIndex();
    const ids = await this.store.listSessionIds();
    const indexed = new Set(this.#globalIndex.values().map(item => item.sessionId));
    for (const id of ids) {
      if (!indexed.has(id)) {
        try { await this.readModel(id); } catch { /* Keep unreadable sessions in the failed count; retry on the next browse. */ }
      }
    }
    const items: RuntimeSessionListItem[] = resolvedSummaries(this.#globalIndex.values()).map(summary => ({ sessionId: summary.sessionId, createdAt: summary.createdAt, updatedAt: summary.updatedAt, workspaceRoot: summary.workspaceRoot, ...(summary.worktree ? { worktree: summary.worktree } : {}), profileId: summary.profileId, agentForm: summary.agentForm ?? "agent", agentFormId: summary.agentFormId, agentMode: summary.agentMode, agentModeRevision: summary.agentModeRevision, accessState: summary.accessState, metadata: { title: summary.title, pinned: summary.pinned, archived: summary.archived }, lineage: summary.lineage, ...(summary.harnessEngineer ? { harnessEngineer: summary.harnessEngineer } : {}), ...(summary.ownerAgentId ? { ownerAgentId: summary.ownerAgentId } : {}), ...(summary.space ? { space: summary.space } : {}), completedTurnCount: summary.completedTurnCount }));
    const known = new Set(items.map(item => item.sessionId));
    const failed = ids.filter(sessionId => !known.has(sessionId)).length;
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId));
    return { items, indexing: false, failed };
  }
  listByAgent(agentId: string, input?: { readonly after?: string; readonly limit?: number }) {
    return this.ownershipPage(item => item.ownerAgentId === agentId, input);
  }
  listBySpace(spaceId: string, input?: { readonly after?: string; readonly limit?: number }) {
    return this.ownershipPage(item => item.space?.spaceId === spaceId, input);
  }
  /** Explicit inventory queries reuse the disposable summary index; no open/recovery of matched Sessions. */
  private async ownershipPage(matches: (item: RuntimeSessionListItem) => boolean, input: { readonly after?: string; readonly limit?: number } = {}): Promise<{ items: readonly RuntimeSessionListItem[]; nextCursor?: string }> {
    const limit = input.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Session page limit must be between 1 and 500.");
    const all = (await this.browseSessions()).items.filter(matches);
    const cursor = input.after === undefined ? -1 : all.findIndex(item => item.sessionId === input.after);
    if (input.after !== undefined && cursor === -1) throw new Error("Session cursor invalid; restart the query.");
    const items = all.slice(cursor + 1, cursor + 1 + limit);
    return { items, ...(cursor + 1 + limit < all.length ? { nextCursor: items.at(-1)!.sessionId } : {}) };
  }
  async querySources(): Promise<import("@actspace/session-storage").SessionQueryCatalog | null> {
    const read = this.store.storage.querySource?.bind(this.store.storage);
    if (!read || !this.store.storage.readEventBatch) return null;
    const result: import("@actspace/session-storage").SessionQuerySource[] = [];
    const ids = await this.store.listSessionIds();
    const failedSessionIds: string[] = [];
    for (let offset = 0; offset < ids.length; offset += 128) {
      const batch = ids.slice(offset, offset + 128);
      let sources: readonly import("@actspace/session-storage").SessionQuerySource[];
      try { sources = this.store.storage.querySources ? await this.store.storage.querySources(batch) : await Promise.all(batch.map(read)); }
      catch {
        // Batch acceleration must retain the original per-Session fault isolation.
        const settled = await Promise.allSettled(batch.map(read));
        sources = settled.flatMap((item, index) => {
          if (item.status === "fulfilled") return [item.value];
          failedSessionIds.push(batch[index]); return [];
        });
      }
      for (const source of sources) result.push(this.queryBoundary(source));
    }
    return { sources: result, failedSessionIds };
  }
  async querySource(sessionId: string): Promise<import("@actspace/session-storage").SessionQuerySource | null> {
    if (!this.store.storage.querySource || !this.store.storage.readEventBatch) return null;
    return this.queryBoundary(await this.store.storage.querySource(sessionId));
  }
  private queryBoundary(source: import("@actspace/session-storage").SessionQuerySource) {
    const live = this.#open.get(source.header.sessionId) ?? this.#external.get(source.header.sessionId);
    const throughSeq = live ? Math.min(source.throughSeq, live.durableSeq ?? -1) : source.throughSeq;
    const digest = this.options.registry.digest;
    // Only the owning provider can attest to append-only growth. A raw stamp
    // change from an external or modified file retains conservative invalidation.
    const physical = live?.durabilityState === "healthy" && source.appendOnlyToken ? `owned:${source.appendOnlyToken}` : source.stamp;
    return { ...source, throughSeq, codecSetDigest: digest, stamp: `${physical}:${throughSeq}:${digest}` };
  }
  async globalSessionSummaries(): Promise<readonly import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary[]> { await this.ensureGlobalIndex(); return resolvedSummaries(this.#globalIndex.values()); }
  constructor(readonly options: { dataRoot: string; runtimeId: string; registry: EventCodecRegistry; profileId: string; manifestDigest: string; plugins: readonly { id: string; version: string }[]; agentForm?: import("@actspace/agent").AgentForm; rendererAllowlist?: RendererAllowlist; projectionService?: SessionProjectionService; beforeRecovery?: (session: SessionHandle, store: SessionStore) => Promise<void>; onEvent?: (sessionId: string, event: SessionEventEnvelopeV1) => void | Promise<void>; onFlush?: (sessionId: string, throughSeq: number) => void | Promise<void>; onCreated?: (sessionId: string) => void | Promise<void>; onDisposed?: (sessionId: string, outcome: { readonly ok: boolean; readonly error?: unknown }) => void | Promise<void>; maxIdleSessions?: number }, store: SessionStore) { this.store = store; const projection = options.projectionService; this.#readOnlyProjection = projection === undefined ? undefined : Object.freeze({ ...projection, applyContributors: (registry, redact) => projection.applyContributors(registry, redact, { seal: false }) }); this.#cache = new SessionProjectionCache({ storage: store.storage, codecs: options.registry, createRegistry: header => new SessionReadModel(header, options.registry, options.rendererAllowlist, this.#readOnlyProjection).projections }); this.#globalIndex = new GlobalSessionIndex(); this.#summaries = SessionSummaryStore.for(store.storage, () => this.summaryKey()); }
  private onEvent(sessionId: string): (event: SessionEventEnvelopeV1) => void | Promise<void> {
    return event => {
      const model = this.#models.get(sessionId);
      if (model) {
        const current = model.projections.throughSeq(sessionId);
        const change = event.seq > current ? model.apply(event) : null;
        const values = this.#changes.get(sessionId)?.get(event.seq) ?? change?.values ?? {};
        this.#changes.get(sessionId)?.delete(event.seq);
        const callId = event.data && typeof event.data === "object" && !Array.isArray(event.data) ? (event.data as Record<string, unknown>).callId : undefined;
        const tool = (values.tools as RuntimeSessionSnapshot["tools"] | undefined)?.find(item => item.callId === callId);
        const update = { sessionId, throughJournalSeq: event.seq, event, values: publicValues(values), ...(tool ? { tool } : {}) };
        for (const listener of this.#projectionListeners) { try { listener(update); } catch { /* observers cannot block accepted facts */ } }
      }
      return this.options.onEvent?.(sessionId, event);
    };
  }
  private onFlush(sessionId: string): (throughSeq: number) => void | Promise<void> { return async throughSeq => {
    // Durability is independent of browse caches. Cold reads rebuild on demand.
    await this.options.onFlush?.(sessionId, throughSeq);
    if (!this.#ephemeral.has(sessionId)) {
      // Global summaries are a lazy read cache. A flush must not initialize
      // every historical Session merely to refresh an unused cache.
      if (!this.#globalIndexReady) return;
      const live = this.#open.get(sessionId);
      const model = live ? this.liveModel(live) : undefined;
      if (live && model) this.#globalIndex.replace(this.summary(model.snapshot(live.journal.validation.accessState), this.options.profileId));
      }
  }; }
  /** New headers describe this runtime; inherited events retain their original provenance. */
  creationProvenance(mode: import("@actspace/shared/runtime-v2").RuntimeAgentMode = "agent"): import("@actspace/session-journal").SessionCreatedWithV1 {
    const form = this.options.agentForm ?? MAIN_AGENT_FORM;
    const composition = agentFormComposition(form, this.options.plugins);
    return {
      profileId: this.options.profileId,
      presetId: "actspace.main",
      agentFormId: form.id,
      agentFormVersion: form.version,
      agentCompositionDigest: composition.digest,
      agentMembers: composition.members,
      initialAgentMode: mode,
      runtimeContractVersion: "actspace.runtime.v2",
      manifestDigest: this.options.manifestDigest,
      plugins: this.options.plugins,
      codecSetDigest: this.options.registry.digest,
    };
  }
  async create(sessionId: string = randomUUID(), cwd?: string, agentForm: MainAgentForm = "agent", worktree?: import("@actspace/shared").SessionWorktreeContext, harnessEngineer?: import("@actspace/shared").HarnessEngineerSessionMarker, ownership?: import("@actspace/shared").SessionOwnershipInput): Promise<SessionHandle> {
    // Validate before allocating storage so a rejected owner cannot leave an empty Session behind.
    const owner = ownership?.agentId === undefined ? undefined : coreEvent("session/agent-set", { ownerAgentId: ownership.agentId });
    if (owner) this.options.registry.get("session/agent-set")!.validate(owner.data);
    const session = await this.store.create({ sessionId, createdAt: new Date().toISOString(), ...(cwd === undefined ? {} : { cwd }), ...(worktree ? { worktree } : {}), lineage: null, ...(harnessEngineer ? { harnessEngineer } : {}), ...(ownership?.space === undefined ? {} : { space: ownership.space }), createdWith: this.creationProvenance(agentForm) }, { onEvent: this.onEvent(sessionId), onFlush: this.onFlush(sessionId) });
    this.#open.set(sessionId, session);
    this.touch(sessionId);
    if (owner) { await session.append(owner); await session.flush(); }
    const model = this.liveModel(session);
    if (this.#globalIndexReady) this.#globalIndex.replace(this.summary(model.snapshot(session.journal.validation.accessState), this.options.profileId));
    await this.options.onCreated?.(sessionId);
    this.requestSweep();
    return session;
  }

  async createEphemeral(sessionId: string = randomUUID(), cwd?: string, agentForm: MainAgentForm = "agent"): Promise<SessionHandle> { const header = createSessionHeader({ sessionId, createdAt: new Date().toISOString(), ...(cwd === undefined ? {} : { cwd }), lineage: null, createdWith: this.creationProvenance(agentForm) }); const session = RuntimeSessionHandle.createEphemeral({ header, registry: this.options.registry, onEvent: this.onEvent(sessionId), onFlush: this.onFlush(sessionId) }); this.#open.set(sessionId, session); this.touch(sessionId); this.liveModel(session); this.#ephemeral.add(sessionId); await this.options.onCreated?.(sessionId); return session; }
  async resume(sessionId: string, beforeRecovery?: (session: SessionHandle) => Promise<void>): Promise<SessionHandle> { const existing = this.#open.get(sessionId); if (existing !== undefined) { this.touch(sessionId); if (beforeRecovery) await beforeRecovery(existing); return existing; } const closing = this.#closing.get(sessionId); if (closing !== undefined) { await closing; return this.resume(sessionId, beforeRecovery); }
    const opening = this.#opening.get(sessionId);
    if (opening !== undefined) { await opening; return this.resume(sessionId, beforeRecovery); }
    const opened = this.#openCold(sessionId, beforeRecovery);
    const tracked = opened.then(() => undefined, () => undefined).finally(() => { if (this.#opening.get(sessionId) === tracked) this.#opening.delete(sessionId); });
    this.#opening.set(sessionId, tracked);
    return opened;
  }
  async #openCold(sessionId: string, beforeRecovery?: (session: SessionHandle) => Promise<void>): Promise<SessionHandle> { const session = await this.store.open(sessionId, { onEvent: this.onEvent(sessionId), onFlush: this.onFlush(sessionId) }); try { await this.resolveParent(this.liveModel(session).snapshot(session.journal.validation.accessState)); await this.options.beforeRecovery?.(session, this.store); if (beforeRecovery) await beforeRecovery(session); await applySessionRecovery(session); if (this.#open.has(sessionId)) { await session.close().catch(() => undefined); return this.#open.get(sessionId)!; } this.#open.set(sessionId, session); this.touch(sessionId); this.liveModel(session); await this.options.onCreated?.(sessionId); this.requestSweep(); return session; } catch (error) { await session.close().catch(() => undefined); throw error; } }
  /** Provider-owned sessions participate in checkpoints without transferring close ownership. */
  registerExternal(session: SessionHandle): () => void {
    const id = session.header.sessionId;
    if (this.getOpen(id) !== undefined) throw new Error(`Session ${id} is already live.`);
    this.#external.set(id, session);
    // 子 Agent 会话结束后，它在内存里的读模型一起释放，之后再读走冷缓存。
    return () => { if (this.#external.get(id) !== session) return; this.#external.delete(id); if (!this.#open.has(id)) { this.#models.delete(id); this.#changes.delete(id); } };
  }
  /** Maintenance must not refresh the idle timer through getOpen(). */
  isSessionActive(sessionId: string): boolean { return !!this.liveSession(sessionId) || this.#closing.has(sessionId) || this.hasWork?.(sessionId) === true; }
  isEphemeral(sessionId: string): boolean { return this.#ephemeral.has(sessionId); }
  getOpen(sessionId: string): SessionHandle | undefined { const open = this.#open.get(sessionId); if (open !== undefined) { this.touch(sessionId); return open; } return this.#external.get(sessionId); }
  /** Mark a Session as recently used, so the idle limit evicts others first. */
  touch(sessionId: string): void {
    if (!this.#open.has(sessionId)) return;
    this.#recent.delete(sessionId);
    this.#recent.set(sessionId, true);
  }
  /** A pin keeps a Session open while it answers true (running work, a viewer, a pending approval). Returns the unregister function. */
  addPin(pin: (sessionId: string) => boolean): () => void { this.#pins.add(pin); return () => { this.#pins.delete(pin); }; }
  /** A gate owns per-Session state that holds the handle. `release` must drop that state in the same tick as a true `canRelease`. */
  addReleaseGate(gate: SessionReleaseGate): () => void { this.#gates.add(gate); return () => { this.#gates.delete(gate); }; }
  /** Sessions a renderer shows or subscribes to; replaces the previous set. */
  setObserved(sessionIds: readonly string[]): void {
    this.#observed = new Set(sessionIds);
    for (const id of sessionIds) this.touch(id);
    this.requestSweep();
  }
  /** Idle Sessions that stay resident: the LRU keeps the newest ones and releases the rest. */
  get maxIdleSessions(): number { const configured = this.options.maxIdleSessions; return configured !== undefined && Number.isInteger(configured) && configured >= 0 ? configured : DEFAULT_MAX_IDLE_SESSIONS; }
  /** True when nothing needs this Session resident: not ephemeral, no pin, no holder, no open child. */
  isReleasable(sessionId: string): boolean {
    if (!this.#open.has(sessionId) || this.#ephemeral.has(sessionId) || this.#observed.has(sessionId)) return false;
    for (const pin of this.#pins) { try { if (pin(sessionId)) return false; } catch { return false; } }
    for (const gate of this.#gates) { try { if (!gate.canRelease(sessionId)) return false; } catch { return false; } }
    // A side chat reads its parent while it is open.
    for (const [id, open] of this.#open) if (id !== sessionId && open.header.lineage?.parentSessionId === sessionId) return false;
    return true;
  }
  /** Close one idle Session and drop everything derived from it. Returns false, changing nothing, when it is pinned. */
  async release(sessionId: string): Promise<boolean> {
    if (this.#closing.has(sessionId) || !this.isReleasable(sessionId)) return false;
    const session = this.#open.get(sessionId)!;
    // Check and removal are one synchronous step: nothing can acquire the handle in between.
    this.#open.delete(sessionId);
    this.#recent.delete(sessionId);
    const holders = [...this.#gates].map(gate => gate.release(sessionId));
    const closing = (async () => {
      let error: unknown;
      const note = (caught: unknown) => { error = error === undefined ? caught : new AggregateError([error, caught], "Session release failed."); };
      for (const result of await Promise.allSettled(holders)) if (result.status === "rejected") note(result.reason);
      try { await session.flush(); } catch (caught) { note(caught); }
      await this.keepSummary(session);
      try { await session.close(); } catch (caught) { note(caught); }
      try { if (this.#globalIndexReady) this.#globalIndex.replace(this.summary(this.snapshot(session), this.options.profileId)); } catch { /* summaries are a rebuildable cache */ }
      this.#models.delete(sessionId);
      this.#changes.delete(sessionId);
      try { await this.options.onDisposed?.(sessionId, error === undefined ? { ok: true } : { ok: false, error }); } catch (caught) { note(caught); }
      if (error !== undefined) throw error;
    })();
    const tracked = closing.catch(() => undefined).finally(() => { if (this.#closing.get(sessionId) === tracked) this.#closing.delete(sessionId); });
    this.#closing.set(sessionId, tracked);
    await closing;
    return true;
  }
  /**
   * Rewind an open Session to a prefix (agent-edit-resend-rewind.md §3.4): close it, let storage keep `events[0..cutSeq)`
   * plus `closing` (archiving the old Journal), move the dropped subagent Sessions into its recovery area, and reopen it.
   * Release gates must agree (nothing running or queued); pins and viewers do not block, the caller stopped the work.
   * A reopen elsewhere waits for the whole rewrite. A storage failure reopens the unchanged Session and rethrows.
   */
  async rewrite(sessionId: string, input: { readonly expectedLastSeq: number; readonly cutSeq: number; readonly closing: SessionPrefixRewrite["closing"]; readonly label: string; readonly retire: readonly string[] }): Promise<{ readonly session: SessionHandle; readonly archive: string; readonly retireFailures: readonly { readonly sessionId: string; readonly error: unknown }[] }> {
    const storage = this.store.storage;
    if (this.#ephemeral.has(sessionId) || !storage.rewritePrefix || !storage.retireInto) throw new SessionRewriteError("REWIND_UNAVAILABLE", "This Session cannot be rewound.");
    const session = this.#open.get(sessionId);
    if (session === undefined || this.#closing.has(sessionId)) throw new SessionRewriteError("SESSION_BUSY", `Session ${sessionId} is not open.`);
    for (const gate of this.#gates) { let ok = false; try { ok = gate.canRelease(sessionId); } catch { /* treated as busy */ } if (!ok) throw new SessionRewriteError("SESSION_BUSY", `Session ${sessionId} has running or queued work.`); }
    this.#open.delete(sessionId);
    this.#recent.delete(sessionId);
    const holders = [...this.#gates].map(gate => gate.release(sessionId));
    const retireFailures: { sessionId: string; error: unknown }[] = [];
    let archive: string | undefined;
    const work = (async () => {
      let closeError: unknown;
      for (const result of await Promise.allSettled(holders)) if (result.status === "rejected") closeError ??= result.reason;
      try { await session.flush(); } catch (caught) { closeError ??= caught; }
      try { await session.close(); } catch (caught) { closeError ??= caught; }
      this.#models.delete(sessionId);
      this.#changes.delete(sessionId);
      try { await this.options.onDisposed?.(sessionId, closeError === undefined ? { ok: true } : { ok: false, error: closeError }); } catch { /* observers cannot block the rewrite */ }
      if (closeError !== undefined) throw closeError;
      ({ archive } = await storage.rewritePrefix!(sessionId, { expectedLastSeq: input.expectedLastSeq, cutSeq: input.cutSeq, closing: input.closing, label: input.label }));
      // The rewrite already happened; a child that cannot move stays as an unlisted directory, which affects nothing.
      for (const childId of input.retire) {
        try {
          if (this.#external.has(childId)) throw new SessionRewriteError("SESSION_BUSY", `Subagent Session ${childId} is in use.`);
          const open = this.#open.get(childId);
          if (open !== undefined) { this.#open.delete(childId); this.#recent.delete(childId); await open.close(); this.#models.delete(childId); this.#changes.delete(childId); }
          await storage.retireInto!(childId, sessionId, input.label);
          this.#globalIndex.remove(childId);
        } catch (error) { retireFailures.push({ sessionId: childId, error }); }
      }
      // Summaries only accept a growing seq; the rewritten Journal is shorter.
      this.#globalIndex.remove(sessionId);
    })();
    const tracked = work.catch(() => undefined);
    this.#closing.set(sessionId, tracked);
    try { await work; }
    catch (error) {
      if (this.#closing.get(sessionId) === tracked) this.#closing.delete(sessionId);
      // Storage left the old Journal in place; reopen it so the Session stays usable.
      await this.resume(sessionId).catch(() => undefined);
      throw error;
    }
    if (this.#closing.get(sessionId) === tracked) this.#closing.delete(sessionId);
    const reopened = await this.resume(sessionId);
    if (this.#globalIndexReady) this.#globalIndex.replace(this.summary(this.snapshot(reopened), this.options.profileId));
    return { session: reopened, archive: archive!, retireFailures };
  }
  /** Release the oldest idle Sessions beyond the limit. Concurrent calls share one pass and a pass that overlaps a change runs again. */
  sweep(): Promise<void> {
    if (this.#sweeping) { this.#sweepAgain = true; return this.#sweeping; }
    const pass = (async () => {
      // Let the assignment below happen first, so the pass can clear itself in the same step it decides to stop.
      await undefined;
      try {
        do {
          this.#sweepAgain = false;
          if (this.#disposed) break;
          const idle = [...this.#recent.keys()].filter(id => this.isReleasable(id));
          for (const id of idle.slice(0, Math.max(0, idle.length - this.maxIdleSessions))) {
            try { await this.release(id); } catch { /* the Session left #open; its failure is reported by onDisposed */ }
          }
        } while (this.#sweepAgain);
      } finally { this.#sweeping = undefined; }
    })();
    this.#sweeping = pass;
    return pass;
  }
  /** Coalesce triggers (a Run settling, a viewer change) into one pass after the current tick. */
  requestSweep(): void {
    if (this.#sweepQueued || this.#disposed) return;
    this.#sweepQueued = true;
    queueMicrotask(() => { this.#sweepQueued = false; void this.sweep(); });
  }
  snapshot(session: SessionHandle): RuntimeSessionSnapshot { return this.owned(this.liveModel(session).snapshot(session.journal.validation.accessState)); }
  async inspect(sessionId: string): Promise<RuntimeSessionSnapshot> { return (await this.readModel(sessionId)).snapshot; }
  /**
   * What the Session list holds about one Session (owner, lineage, Space, workspace, ...), each field as `inspect` answers it.
   * For questions asked before a Session is opened, such as which Harness serves it and whether the caller may write to it:
   * opening reads the whole Journal anyway, so these must not read it once more. A kept summary that still describes the
   * Journal answers with one bounded backend check; a Session that is open here, or has no such summary, is read as `inspect` reads it.
   */
  async summaryOf(sessionId: string): Promise<import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary> {
    // Memory is newer than any kept summary while the Session is open here.
    const kept = this.liveSession(sessionId) ? undefined : await this.#summaries?.current(sessionId);
    if (kept !== undefined) { await this.resolveParent(kept); return this.owned(kept); }
    const { snapshot, model } = await this.readModel(sessionId);
    return this.summary(snapshot, model.header.createdWith.profileId);
  }
  /** 只读一个投影值（例如 `contextEstimate`），不读日志窗口。 */
  async projectionValue(sessionId: string, key: string): Promise<import("@actspace/shared/runtime-v2").RuntimeJsonValue | undefined> { return (await this.readModel(sessionId)).model.projections.value(sessionId, key); }
  async recoveryAccess(sessionId: string): Promise<SessionRecoveryAccess> { const open = this.#open.get(sessionId); if (open !== undefined) return open.durabilityState === "blocked" ? "read-only" : "read-write"; return classifySessionRecoveryAccess(await this.store.inspect(sessionId)); }
  async readEventBatch(sessionId: string, input: import("@actspace/session-storage").SessionEventBatchInput) {
    if (!this.store.storage.readEventBatch) throw new Error("Session provider does not support bounded query reads.");
    const batch = await this.store.storage.readEventBatch(sessionId, input);
    const events = batch.events.flatMap(event => {
      if (input.eventTypes && !input.eventTypes.includes(event.type)) return [];
      const resolved = this.options.registry.resolve(event);
      if (resolved.kind === "unknown-required" || resolved.kind === "unsupported-required") throw new Error("Session requires an unavailable codec; query index cannot interpret its facts.");
      return resolved.kind === "known" ? [{ ...event, data: resolved.data }] : [];
    });
    return { ...batch, events };
  }
  async inspectEvents(sessionId: string): Promise<readonly SessionEventEnvelopeV1[]> { const open = this.liveSession(sessionId); if (open !== undefined) return open.journal.readEvents(); const inspection = await this.store.inspect(sessionId); if (inspection.header === null || inspection.validation === null) throw new Error(`Session ${sessionId} is corrupt.`); return inspection.events; }
  /** `afterSeq` 之后的事件和当前 lastSeq，给按会话常驻的增量折叠用。内存里的会话只碰尾部窗口；冷会话才整份读取。 */
  async inspectEventsAfter(sessionId: string, afterSeq: number, scope?: "subagents"): Promise<{ readonly lastSeq: number; readonly events: readonly SessionEventEnvelopeV1[] }> {
    const live = this.liveSession(sessionId);
    if (scope === "subagents") {
      // Reuse positions built with the snapshot. Only fetch new tree events, even on the first poll.
      const read = live ? undefined : await this.#cache.read(sessionId);
      const positions = live ? this.liveIndex(live).subagents : read!.subagents;
      const lastSeq = live ? live.journal.lastSeq : read!.checkpoint.throughJournalSeq;
      let start = positions.length;
      while (start > 0 && positions[start - 1] > afterSeq) start--;
      const added = positions.slice(start);
      return { lastSeq, events: live ? eventsAt(live.journal, added) : added.map(seq => read!.events[seq]) };
    }
    if (live !== undefined) { const lastSeq = live.journal.lastSeq; return { lastSeq, events: afterSeq >= lastSeq ? [] : live.journal.eventsAfter(afterSeq) }; }
    const events = await this.inspectEvents(sessionId);
    const lastSeq = events.at(-1)?.seq ?? -1;
    return { lastSeq, events: afterSeq < 0 ? events : events.filter(event => event.seq > afterSeq) };
  }
  /** 某类事件的最新一条。内存里的会话查日志自带的类型索引，不读历史；冷会话才整份读取。 */
  async latestEvent(sessionId: string, type: string): Promise<SessionEventEnvelopeV1 | undefined> {
    const live = this.liveSession(sessionId);
    if (live !== undefined) return live.journal.latestEvent(type);
    if (type === "request/header") {
      const read = await this.#cache.read(sessionId);
      return read.lastHeader === undefined ? undefined : read.events[read.lastHeader];
    }
    const events = await this.inspectEvents(sessionId);
    for (let index = events.length - 1; index >= 0; index -= 1) if (events[index].type === type) return events[index];
    return undefined;
  }
  async list(): Promise<readonly RuntimeSessionListItem[]> { return (await this.browseSessions()).items; }
  async export(sessionId: string): Promise<string> { const open = this.#open.get(sessionId); if (open !== undefined && this.#ephemeral.has(sessionId)) return [open.header, ...open.journal.readEvents()].map((record) => JSON.stringify(record)).join("\n") + "\n"; const inspection = await this.store.inspect(sessionId); if (inspection.header === null) throw new Error(`Session ${sessionId} has no header.`); return [inspection.header, ...inspection.events].map((record) => JSON.stringify(record)).join("\n") + "\n"; }
  openSessions(): readonly SessionHandle[] { return Object.freeze([...this.#open.values()]); }
  async flushAll(): Promise<void> { for (const session of this.#open.values()) await session.flush(); }
  async closeAll(): Promise<void> {
    this.#disposed = true;
    await this.#sweeping?.catch(() => undefined);
    await Promise.allSettled([...this.#closing.values()]);
    await this.#cache.idle();
    const entries = [...this.#open];
    this.#open.clear();
    this.#recent.clear();
    const closed = await Promise.allSettled(entries.map(async ([sessionId, session]) => {
      let error: unknown;
      try {
        if (session.journal.eventsAfter(Math.max(-1, session.lastSeq - 1)).at(-1)?.type !== "session/end-seed") await session.append(coreEvent("session/end-seed", { sessionId: session.header.sessionId, lastSeq: session.lastSeq }));
        await session.flush();
        // The Session already left #open, so onFlush cannot see the end-seed; record it here.
        if (!this.#ephemeral.has(sessionId) && this.#globalIndexReady) this.#globalIndex.replace(this.summary(this.snapshot(session), this.options.profileId));
      } catch (caught) { error = caught; }
      await this.keepSummary(session);
      try { await session.close(); } catch (caught) { error = error === undefined ? caught : new AggregateError([error, caught], "Session flush and close failed."); }
      this.#models.delete(session.header.sessionId);
      this.#changes.delete(session.header.sessionId);
      this.#ephemeral.delete(sessionId);
      try { await this.options.onDisposed?.(session.header.sessionId, error === undefined ? { ok: true } : { ok: false, error }); }
      catch (caught) { error = error === undefined ? caught : new AggregateError([error, caught], "Session disposal notification failed."); }
      if (error !== undefined) throw error;
    }));
    await this.#summaries?.save();
    this.#ephemeral.clear();
    const failed = closed.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed.length) throw new AggregateError(failed.map(result => result.reason), "Session shutdown failed.");
  }
}

const DEFAULT_MAX_IDLE_SESSIONS = 3;
/** Bump when `summary()` derives a different summary from the same snapshot: summaries kept by earlier versions are then folded again. */
const SUMMARY_VERSION = 2;

export class SessionRewriteError extends Error {
  constructor(readonly code: "SESSION_BUSY" | "REWIND_UNAVAILABLE", message: string) { super(message); this.name = "SessionRewriteError"; }
}

/** Holder of per-Session state that keeps a handle alive (the run scheduler, for one). */
export type SessionReleaseGate = {
  canRelease(sessionId: string): boolean;
  release(sessionId: string): Promise<unknown>;
};

// 一页历史按 turn 计：20 轮覆盖绝大多数会话，只有长会话上滑时才需要继续分页。
const HISTORY_PAGE_TURNS = 20;
const DEFERRED_DETAIL_BYTES = 24_000;

/**
 * 历史窗口只服务展示，先剔除体积大但展示用不到的事件，再按事件数/字节上限裁剪：
 * 已有 assistant/message 定稿的消息，其 assistant/chunk 流式增量客户端会直接跳过（约占 journal 事件的 97%）。
 * `request/context` 已经只有小字段，提示词与工具定义各自只在变化时记一次，都原样保留。
 */
export function slimHistoryWindow(journal: readonly SessionEventEnvelopeV1[]): SessionEventEnvelopeV1[] {
  const completedMessages = new Set<string>();
  const tokenTimes = new Map<string, { first: string; nonEmpty?: string }>();
  for (const event of journal) {
    const data = eventData(event);
    if (event.type === "assistant/message" && typeof data?.messageId === "string") completedMessages.add(data.messageId);
    if (event.type === "assistant/chunk" && typeof data?.messageId === "string") {
      const timing = tokenTimes.get(data.messageId) ?? { first: event.time };
      if (!timing.nonEmpty && hasChunkText(data.delta ?? data.content)) timing.nonEmpty = event.time;
      tokenTimes.set(data.messageId, timing);
    }
  }
  return journal.flatMap(event => {
    const data = eventData(event);
    if (event.type === "assistant/chunk" && typeof data?.messageId === "string" && completedMessages.has(data.messageId)) return [];
    if (event.type === "assistant/message" && typeof data?.messageId === "string" && data.firstTokenAt == null && data.firstTokenTime == null) {
      const timing = tokenTimes.get(data.messageId);
      if (timing) return [{ ...event, data: { ...data, firstTokenAt: timing.nonEmpty ?? timing.first } }];
    }
    return [event];
  });
}

// Match display text extraction without retaining bulky completed stream payloads.
function hasChunkText(value: RuntimeJsonValue | undefined): boolean {
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.some(hasChunkText);
  const record = jsonRecord(value);
  return record ? hasChunkText(record.text ?? record.content ?? record.value) : false;
}

function publicValues(values: RuntimeProjectionValues): RuntimeProjectionValues {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !["surface", "tools", "updatedAt"].includes(key)));
}

function boundToolEvent(event: SessionEventEnvelopeV1): SessionEventEnvelopeV1 {
  // Auxiliary facts share the parent callId but carry no deferred tool body.
  if (event.type === "llm/auxiliary-start" || event.type === "llm/auxiliary-end") return event;
  const data = eventData(event);
  if (!data) return event;
  const bounded: Record<string, RuntimeJsonValue> = { deferredDetail: true };
  for (const key of ["agentRunId", "turnId", "stepId", "requestId", "callId", "toolCallId", "pluginId", "name", "status", "phase"] as const) {
    const value = data[key];
    if (value !== undefined) bounded[key] = value;
  }
  const renderer = jsonRecord(data.renderer);
  if (data.name === "computer_use" && renderer?.id === COMPUTER_USE_RENDERER_ID &&
      renderer.schemaVersion === 1 && isComputerUseToolPreview(renderer.props)) bounded.renderer = renderer;
  if (typeof data.summary === "string") bounded.summary = data.summary.slice(0, 1_000);
  if (data.failure !== undefined) bounded.failure = data.failure;
  // surface 只是标记，节点内容来自 data；裁掉 data 后窗口里这条事件推不出节点。client 的对话消息只来自 snapshot.messages
  // （这里同样清空了被延后的工具结果），窗口事件只用来定位，不拼节点（agent-spec-surface-derived.md §6）。
  return { ...event, data: bounded };
}
function jsonRecord(value: RuntimeJsonValue | undefined): Readonly<Record<string, RuntimeJsonValue>> | null {
  return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, RuntimeJsonValue>> : null;
}
function eventData(event: SessionEventEnvelopeV1): Readonly<Record<string, RuntimeJsonValue>> | null {
  return event.data !== null && typeof event.data === "object" && !Array.isArray(event.data) ? event.data as Readonly<Record<string, RuntimeJsonValue>> : null;
}
/** 有序 seq 列表里小于 `seq` 的有几个（也就是第一个不小于 `seq` 的下标）。 */
function countBelow(seqs: readonly number[], seq: number): number {
  let low = 0, high = seqs.length;
  while (low < high) { const mid = (low + high) >> 1; if (seqs[mid] < seq) low = mid + 1; else high = mid; }
  return low;
}
/** 有序 seq 列表里小于 `seq` 的最后一个。 */
function latestBefore(seqs: readonly number[], seq: number): number | null {
  const count = countBelow(seqs, seq);
  return count > 0 ? seqs[count - 1] : null;
}
/** 日志里这些 seq（升序）上的事件；连着的 seq 合成一段读一次。 */
function eventsAt(journal: SessionJournal, seqs: readonly number[]): SessionEventEnvelopeV1[] {
  const events: SessionEventEnvelopeV1[] = [];
  for (let first = 0; first < seqs.length;) {
    let last = first;
    while (last + 1 < seqs.length && seqs[last + 1] === seqs[last] + 1) last += 1;
    for (const event of journal.readEvents(seqs[first], seqs[last] + 1)) events.push(event);
    first = last + 1;
  }
  return events;
}
function watermarksFor(session: SessionHandle | undefined, projectionThroughSeq: number, windowThroughSeq: number): RuntimeReadModelWatermarks {
  return { acceptedThroughSeq: session?.acceptedSeq ?? projectionThroughSeq, durableThroughSeq: session?.durableSeq ?? projectionThroughSeq, projectionThroughSeq, windowThroughSeq, indexGeneration: null };
}

function attachedParent(value: { readonly lineage: unknown }): string | undefined {
  const data = value.lineage;
  if (data && typeof data === "object" && "origin" in data && data.origin !== "fork"
      && "parentSessionId" in data && typeof data.parentSessionId === "string") return data.parentSessionId;
}
function resolvedSummaries(items: readonly import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary[]) {
  const owners = new Map(items.map(item => [item.sessionId, item.ownerAgentId ?? DEFAULT_AGENT_ID]));
  return items.map(item => ({ ...item, ownerAgentId: owners.get(attachedParent(item) ?? item.sessionId) ?? DEFAULT_AGENT_ID }));
}
