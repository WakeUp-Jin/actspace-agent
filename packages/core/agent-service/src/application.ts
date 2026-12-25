import { isDeepStrictEqual } from "node:util";
import { coreEvent, isBackgroundWake, taskOperation, type BackgroundBashTaskView } from "@actspace/shared/runtime-v2";

import { SessionModeWriter } from "./session-commands.js";
import { ACTSPACE_SERVICE_IDS, emitNotification, requireService, serviceView, type CordisContext, type ServiceKey } from "@actspace/cordis-adapter";
import { SESSION_JOURNAL_SERVICE, type SessionEventCandidateV1, type SessionEventEnvelopeV1 } from "@actspace/session-journal";
import { resolveSideChatBoundary, resolveTurnBoundary } from "@actspace/side-chat";
import { projectTasks } from "./task-projection.js";
import { TaskError } from "./contracts.js";
import { RewindError, resolveRewindCut } from "./rewind-cut.js";
import type { SessionHandle } from "@actspace/session-persistence";
import * as nodePath from "node:path";
import type {
  SessionModelSelection,
  MainAgentForm,
  RuntimeAgentMode,
  RuntimeJsonValue,
  RuntimeRunTurnRequest,
  RuntimeRunTurnResponse,
  RuntimeSessionListItem,
  RuntimeSessionSnapshot,
  TaskRewind,
} from "@actspace/shared/runtime-v2";
import { BUILTIN_ENGINE_AGENT_IDS, isLexicallyInside, type ManagedContextProjection } from "@actspace/shared";

/** `afterSeq` 之后的事件和读取时的 lastSeq；lastSeq 小于调用方记住的序号说明日志被换掉了，要从头折叠。 */
export type SessionEventsAfter = { readonly lastSeq: number; readonly events: readonly SessionEventEnvelopeV1[] };

export type ApplicationSessionService = {
  creationProvenance(mode?: RuntimeAgentMode): SessionHandle["header"]["createdWith"];
  readProjection(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput): Promise<import("@actspace/shared/runtime-v2").RuntimeDesktopSessionProjection>;
  readObservation(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput): Promise<import("@actspace/shared/runtime-v2").RuntimeSessionObservation>;
  subscribeProjection(listener: (update: import("@actspace/shared/runtime-v2").RuntimeSessionUpdate) => void): () => void;
  readonly store: {
    inspect(sessionId: string): Promise<{ readonly header: SessionHandle["header"] | null; readonly events: readonly SessionEventEnvelopeV1[] }>;
    fork(options: {
      readonly parentSessionId: string;
      readonly boundarySeq: number;
      readonly newSessionId: string;
      readonly createdAt: string;
      readonly createdWith: SessionHandle["header"]["createdWith"];
      readonly origin?: "fork" | "side-chat";
    }): Promise<SessionHandle>;
  };
  create(sessionId?: string, workspaceRoot?: string, agentForm?: MainAgentForm, worktree?: import("@actspace/shared").SessionWorktreeContext, harnessEngineer?: import("@actspace/shared").HarnessEngineerSessionMarker, ownership?: import("@actspace/shared").SessionOwnershipInput): Promise<SessionHandle>;
  resume(sessionId: string, beforeRecovery?: (session: SessionHandle) => Promise<void>): Promise<SessionHandle>;
  snapshot(session: SessionHandle): RuntimeSessionSnapshot;
  inspect(sessionId: string): Promise<RuntimeSessionSnapshot>;
  summaryOf(sessionId: string): Promise<import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary>;
  projectionValue(sessionId: string, key: string): Promise<RuntimeJsonValue | undefined>;
  inspectEvents(sessionId: string): Promise<readonly SessionEventEnvelopeV1[]>;
  inspectEventsAfter(sessionId: string, afterSeq: number, scope?: "subagents"): Promise<SessionEventsAfter>;
  latestEvent(sessionId: string, type: string): Promise<SessionEventEnvelopeV1 | undefined>;
  list(): Promise<readonly RuntimeSessionListItem[]>;
  browseSessions(): Promise<import("@actspace/shared/runtime-v2").RuntimeBrowseList>;
  listByAgent(agentId: string, input?: { readonly after?: string; readonly limit?: number }): Promise<{ readonly items: readonly RuntimeSessionListItem[]; readonly nextCursor?: string }>;
  listBySpace(spaceId: string, input?: { readonly after?: string; readonly limit?: number }): Promise<{ readonly items: readonly RuntimeSessionListItem[]; readonly nextCursor?: string }>;
  querySource?(sessionId: string): Promise<import("@actspace/session-storage").SessionQuerySource | null>;
  querySources?(): Promise<import("@actspace/session-storage").SessionQueryCatalog | null>;
  readEventBatch?(sessionId: string, input: import("@actspace/session-storage").SessionEventBatchInput): Promise<import("@actspace/session-storage").SessionEventBatch>;
  globalSessionSummaries(): Promise<readonly import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary[]>;
  browseToolDetail(sessionId: string, callId: string): Promise<DesktopBrowsePage>;
  export(sessionId: string): Promise<string>;
  getOpen(sessionId: string): SessionHandle | undefined;
  /** Replace the Journal with a prefix plus closing events and reopen it (agent-edit-resend-rewind.md §3.4). */
  rewrite?(sessionId: string, input: { readonly expectedLastSeq: number; readonly cutSeq: number; readonly closing: readonly SessionEventCandidateV1[]; readonly label: string; readonly retire: readonly string[] }): Promise<{ readonly session: SessionHandle; readonly archive: string; readonly retireFailures: readonly { readonly sessionId: string; readonly error: unknown }[] }>;
};

export type ApplicationRunService = {
  readonly service: import("./service.js").AgentService;
  /** 在一次 Harness 租约内读一个服务；`key` 决定 `inspect` 拿到的类型。 */
  inspectCapability<T, R>(key: ServiceKey<T>, inspect: (service: T | undefined) => R, sessionId?: string): R | Promise<R>;
  resolveRewindModel(configuration: NonNullable<TaskRewind["configuration"]>): SessionModelSelection;
  configuration(sessionId: string): import("@actspace/shared/runtime-v2").TaskConfiguration;
  configure(sessionId: string, configuration: import("@actspace/shared/runtime-v2").TaskConfiguration): void | Promise<void>;
  initialize(sessionId: string): Promise<void>;
  run(sessionId: string, input: Omit<RuntimeRunTurnRequest, "sessionId">): Promise<RuntimeRunTurnResponse>;
  isActive(sessionId: string): boolean;
  abort(sessionId: string, taskId?: string): Promise<boolean>;
  isIdle?: () => boolean;
  /** Start `submissionId`'s task as Run `runId`; the returned function withdraws the request. */
  requestRunId?(sessionId: string, submissionId: string, runId: string): () => void;
};

/** The parts of `@actspace/background-tasks`' registry the application reads; kept structural like the other runtime services. */
type BackgroundTaskRecordLike = Omit<BackgroundBashTaskView, "command" | "cwd" | "sandboxed"> & { readonly kind: string; readonly pwsh?: Pick<BackgroundBashTaskView, "command" | "cwd" | "sandboxed">; readonly bash?: Pick<BackgroundBashTaskView, "command" | "cwd" | "sandboxed"> };
type BackgroundTaskRegistryLike = {
  hasRunning(sessionId?: string): boolean;
  list(sessionId: string): readonly BackgroundTaskRecordLike[];
  output(sessionId: string, taskId: string): Promise<{ readonly task: BackgroundTaskRecordLike; readonly output: { readonly text: string } }>;
  stopByUser(sessionId: string, taskId: string): Promise<BackgroundTaskRecordLike>;
  stop?(sessionId: string, taskId: string, reason: string): Promise<BackgroundTaskRecordLike>;
  forget?(sessionId: string, taskIds: readonly string[]): void;
};
/** The parts of the subagent manager (`subagent.manager`) the application reads. */
type SubagentManagerLike = {
  readonly activeCount: number;
  runningCount(sessionId: string): number;
  stopByUser(sessionId: string, agentId: string): Promise<{ readonly ok: boolean; readonly message: string }>;
  stopAll?(rootId: string): Promise<void>;
};
type AgentRuntimeService = { readonly runs: ApplicationRunService; readonly subagents?: SubagentManagerLike; readonly backgroundTasks?: BackgroundTaskRegistryLike };

/** Application 用到的服务，各取自己读的那一面。提供方的类型在上层包里，由 `@actspace/runtime` 的 service-views 核对。 */
export const APPLICATION_SESSIONS_VIEW = serviceView<ApplicationSessionService>(ACTSPACE_SERVICE_IDS.sessionRuntime);
export const APPLICATION_AGENT_RUNTIME_VIEW = serviceView<AgentRuntimeService>(ACTSPACE_SERVICE_IDS.agentRuntime);
export const APPLICATION_BROWSER_TOOLS_VIEW = serviceView<{ readonly available?: boolean; readonly registrations?: readonly unknown[]; readonly definitions?: readonly unknown[] }>(ACTSPACE_SERVICE_IDS.browserTools);
export const APPLICATION_CONTEXT_ENGINE_VIEW = serviceView<{
  readonly instances?: { evict(sessionId: string, scope?: string): boolean };
  readonly getProjection?: (id: string, scope?: string, basis?: "current-context" | "request") => ManagedContextProjection | undefined;
  readonly readEntry?: (id: string, scope: string, key: string, revision: number, generation: string) => string | null;
}>(ACTSPACE_SERVICE_IDS.contextEngine);

export interface MemberApprovalJournal {
  receipt: import("@actspace/shared/host-protocol").ApprovalReceipt;
  decision: import("@actspace/shared/runtime-v2").ApprovalDecision;
  grant?: import("@actspace/shared/runtime-v2").SessionGrant;
  afterSeq: number;
}

export type AgentApplicationContract = {
  readonly applyMemberApproval: (record: MemberApprovalJournal) => Promise<void>;
  readonly browserAvailable: () => Promise<boolean>;
  readonly taskCommand: (input: import("@actspace/shared/runtime-v2").TaskCommand) => Promise<import("@actspace/shared/runtime-v2").TaskCommandResult>;
  readonly submitTask: (sessionId: string, submissionId: string, content: RuntimeJsonValue, agentRunId?: string, onAccepted?: (taskId: string) => void) => Promise<import("@actspace/shared/runtime-v2").TaskReceipt>;
  /** Drop the edited Turn and everything after it, then accept `content` in its place (agent-edit-resend-rewind.md §3.2). */
  readonly rewindAndSubmit: (sessionId: string, rewind: RewindRequest, submissionId: string, content: RuntimeJsonValue, agentRunId?: string, onAccepted?: (taskId: string) => void) => Promise<import("@actspace/shared/runtime-v2").TaskReceipt>;
  readonly listBackgroundTasks: (sessionId: string) => readonly BackgroundBashTaskView[];
  readonly readBackgroundTaskOutput: (sessionId: string, taskId: string) => Promise<import("@actspace/shared/runtime-v2").BackgroundTaskOutputView>;
  readonly stopBackgroundTask: (sessionId: string, taskId: string) => Promise<BackgroundBashTaskView>;
  /** The 子 Agent panel's 停止 (front-子Agent与后台任务规范.md §2): a background subagent stops like `task_stop` and the model is told the user stopped it; a synchronous one returns that to its waiting call. */
  readonly interruptSubagent: (sessionId: string, agentId: string) => Promise<{ readonly ok: boolean; readonly message: string }>;
  readonly isIdleForReconfigure: () => Promise<boolean>;
  readonly readSessionProjection: ApplicationSessionService["readProjection"];
  readonly readSessionObservation: ApplicationSessionService["readObservation"];
  readonly subscribeSessionProjection: ApplicationSessionService["subscribeProjection"];
  readonly listSessions: () => Promise<readonly RuntimeSessionListItem[]>;
  readonly browseSessions: () => Promise<import("@actspace/shared/runtime-v2").RuntimeBrowseList>;
  readonly sessionQuerySource: (sessionId: string) => Promise<import("@actspace/session-storage").SessionQuerySource | null>;
  readonly sessionQuerySources: () => Promise<import("@actspace/session-storage").SessionQueryCatalog | null>;
  readonly globalSessionSummaries: () => Promise<readonly import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary[]>;
  readonly browseToolDetail: (sessionId: string, callId: string) => Promise<DesktopBrowsePage>;
  readonly inspectSession: (sessionId: string) => Promise<RuntimeSessionSnapshot>;
  /**
   * What the Session list holds about one Session (owner, lineage, Space, workspace, ...), each field as `inspectSession` answers it.
   * A check made before a Session is opened asks here: a Session whose summary was kept is answered without reading its Journal.
   */
  readonly sessionSummary: (sessionId: string) => Promise<import("@actspace/shared/runtime-v2").RuntimeGlobalSessionSummary>;
  readonly readSessionEventBatch: (sessionId: string, input: import("@actspace/session-storage").SessionEventBatchInput) => Promise<import("@actspace/session-storage").SessionEventBatch>;
  readonly inspectSessionEvents: (sessionId: string) => Promise<readonly SessionEventEnvelopeV1[]>;
  readonly inspectSessionEventsAfter: (sessionId: string, afterSeq: number, scope?: "subagents") => Promise<SessionEventsAfter>;
  readonly latestSessionEvent: (sessionId: string, type: string) => Promise<SessionEventEnvelopeV1 | undefined>;
  readonly readSessionProjectionValue: (sessionId: string, key: string) => Promise<RuntimeJsonValue | undefined>;
  readonly readContextEntryText: (sessionId: string, scope: string, key: string, revision: number, generation: string) => Promise<string | null>;
  readonly readContextProjection: (sessionId: string, logicalAgentScopeId?: string) => Promise<ManagedContextProjection | null>;
  readonly exportSession: (sessionId: string) => Promise<string>;
  readonly createMainSession: (sessionId?: string, workspaceRoot?: string, agentForm?: MainAgentForm, worktree?: import("@actspace/shared").SessionWorktreeContext, harnessEngineer?: import("@actspace/shared").HarnessEngineerSessionMarker, ownership?: import("@actspace/shared").SessionOwnershipInput) => Promise<RuntimeSessionSnapshot>;
  readonly listSessionsByAgent: ApplicationSessionService["listByAgent"];
  readonly listSessionsBySpace: ApplicationSessionService["listBySpace"];
  readonly resumeMainSession: (sessionId: string) => Promise<RuntimeSessionSnapshot>;
  readonly forkMainSession: (parentSessionId: string, boundary: number | ForkBoundary, newSessionId: string) => Promise<RuntimeSessionSnapshot>;
  readonly openSideChat: (parentSessionId: string, newSessionId: string) => Promise<SideChatOpened>;
  readonly abortRun: (sessionId: string, reason?: string, taskId?: string) => Promise<boolean>;
  readonly isRunActive: (sessionId: string) => boolean;
  readonly flushSession: (sessionId: string) => Promise<void>;
  readonly updateSessionMetadata: (sessionId: string, patch: { readonly title?: string | null; readonly pinned?: boolean; readonly archived?: boolean }) => Promise<RuntimeSessionSnapshot>;
  readonly updateSessionWorkspace: (sessionId: string, workspaceRoot: string) => Promise<RuntimeSessionSnapshot>;
  readonly updateSessionOwner: (sessionId: string, ownerAgentId: string | null) => Promise<RuntimeSessionSnapshot>;
  readonly updateSessionPermissionMode: (sessionId: string, mode: import("@actspace/shared/runtime-v2").PermissionMode) => Promise<RuntimeSessionSnapshot>;
  readonly updateSessionAgentMode: (sessionId: string, mode: RuntimeAgentMode, expectedRevision?: number) => Promise<RuntimeSessionSnapshot>;
  readonly revokeSessionGrant: (sessionId: string, grantId: string) => Promise<RuntimeSessionSnapshot>;
};

/** The edited Turn's Run, and the Journal position the client saw when it decided to edit. */
export type RewindRequest = TaskRewind;

/** Fork at a Journal position, or at the end of one finished Turn (a fork from an assistant reply). */
export type ForkBoundary = { readonly turnId: string };
const FORK_TITLE_SUFFIX = "（分叉）";

/** A side chat forked from the parent's last completed Turn. */
export type SideChatOpened = {
  readonly snapshot: RuntimeSessionSnapshot;
  readonly inheritedTurnCount: number;
  readonly runningTurnExcluded: boolean;
};

export class AgentApplication implements AgentApplicationContract {
  readonly #sessions: ApplicationSessionService;
  readonly #runs: ApplicationRunService;
  readonly #subagents: SubagentManagerLike | undefined;
  readonly #backgroundTasks: AgentRuntimeService["backgroundTasks"];
  readonly #modeWriter = new SessionModeWriter();

  constructor(private readonly ctx: CordisContext, private readonly source = "application") {
    this.#sessions = requireService(ctx, APPLICATION_SESSIONS_VIEW, "Agent application");
    const agentRuntime = requireService(ctx, APPLICATION_AGENT_RUNTIME_VIEW, "Agent application");
    this.#runs = agentRuntime.runs;
    this.#subagents = agentRuntime.subagents;
    this.#backgroundTasks = agentRuntime.backgroundTasks;
  }

  async browserAvailable(): Promise<boolean> {
    // No sessionId on purpose: browser availability is a Host-level fact, read through the base Harness (`main`), not one Agent's.
    return this.#runs.inspectCapability(APPLICATION_BROWSER_TOOLS_VIEW, browser => browser?.available === true && (browser.registrations?.length ?? 0) > 0 && browser.registrations?.length === browser.definitions?.length);
  }
  async submitTask(sessionId: string, submissionId: string, content: RuntimeJsonValue, agentRunId?: string, onAccepted?: (taskId: string) => void) {
    this.#modeWriter.assertAvailable(sessionId);
    const session = await this.#sessions.resume(sessionId);
    // Admission first: a read-only Session (archived Space, removed member) is held too, and the user should read why.
    await this.#runs.service.admit(sessionId);
    this.#assertNotHeld(sessionId);
    const model = this.#runs.configuration(sessionId).model;
    const receipt = await this.#submit(sessionId, submissionId, content, agentRunId, onAccepted);
    if (!taskOperation(content)) emitNotification(this.ctx, "application/run-preparing", { session, input: { sessionId, content, model }, snapshot: this.#sessions.snapshot(session) });
    return receipt;
  }

  /** A client that shows the prompt before the Run exists asks for the Run id it already rendered. */
  async #submit(sessionId: string, submissionId: string, content: RuntimeJsonValue, agentRunId: string | undefined, onAccepted?: (taskId: string) => void, rewindModel?: SessionModelSelection) {
    const withdraw = agentRunId && this.#runs.requestRunId ? this.#runs.requestRunId(sessionId, submissionId, agentRunId) : undefined;
    try { return await this.#runs.service.submit(sessionId, submissionId, content, null, onAccepted, rewindModel); }
    catch (error) { withdraw?.(); throw error; }
  }

  #assertNotHeld(sessionId: string): void {
    if (this.#runs.service?.isHeld?.(sessionId)) throw new TaskError("SESSION_BUSY");
  }

  async rewindAndSubmit(sessionId: string, rewind: RewindRequest, submissionId: string, content: RuntimeJsonValue, agentRunId?: string, onAccepted?: (taskId: string) => void) {
    this.#modeWriter.assertAvailable(sessionId);
    const service = this.#runs.service;
    let session = await this.#sessions.resume(sessionId);
    await service.admit(sessionId);
    // A retry whose first attempt rewound but lost its receipt must not rewind again.
    if ((await service.snapshot(sessionId)).tasks.some(task => task.submissionId === submissionId)) return service.submit(sessionId, submissionId, content);
    if (session.header.lineage?.origin === "delegation" || !this.#sessions.rewrite) throw new RewindError("REWIND_UNAVAILABLE", "这个会话不能编辑提问。");
    // 外部引擎自己保存上下文，ActSpace 这边回退日志改不动它（规范第 14 节）。
    const owner = this.#sessions.snapshot(session).ownerAgentId;
    if (owner !== undefined && (Object.values(BUILTIN_ENGINE_AGENT_IDS) as string[]).includes(owner)) throw new RewindError("REWIND_UNAVAILABLE", "Claude Code 和 Codex 的会话不能编辑重发：它们的上下文由引擎自己保存。");
    const release = service.hold(sessionId);
    let rewound: { readonly cutSeq: number; readonly retireFailures: readonly string[] } | undefined;
    let receipt: import("@actspace/shared/runtime-v2").TaskReceipt;
    try {
      const tasks = await service.snapshot(sessionId);
      if (tasks.runs.some(run => run.state === "running") || tasks.tasks.some(task => task.state === "claimed")) throw new TaskError("SESSION_BUSY");
      const queued = tasks.queue.map(id => tasks.tasks.find(task => task.taskId === id)!);
      if (queued.some(task => !isBackgroundWake(task.content))) throw new TaskError("SESSION_BUSY");
      // A rewrite can reuse both the old seq and the first Run id. Check the current writer
      // under the hold, before cancelling any pending wake or stopping background work.
      session = await this.#sessions.resume(sessionId);
      await session.flush();
      const { journal, header } = session;
      if (header.historyGeneration !== (rewind.expectedHistoryGeneration ?? 0) ||
          rewind.expectedThroughSeq > journal.lastSeq ||
          (journal.latestEvent("turn/start")?.seq ?? -1) > rewind.expectedThroughSeq ||
          (journal.latestEvent("user/message")?.seq ?? -1) > rewind.expectedThroughSeq) {
        throw new RewindError("REWIND_CONFLICT", "这段对话有了新内容。");
      }
      const rewindModel = rewind.configuration ? this.#runs.resolveRewindModel(rewind.configuration) : undefined;
      // Only background wakes are waiting; they would read notifications the rewind is about to re-home.
      let revision = tasks.revision;
      for (const task of queued) revision = (await service.cancel(sessionId, task.taskId, revision)).revision;
      // Running work is stopped without notifying anyone; each stop writes its settle before returning.
      await this.#subagents?.stopAll?.(sessionId);
      const backgroundTasks = this.#backgroundTasks;
      if (backgroundTasks?.stop) await Promise.all(backgroundTasks.list(sessionId).filter(task => task.status === "running").map(task => backgroundTasks.stop!(sessionId, task.taskId, "rewind")));
      // An idle Session may have been swept while the stops ran; the rewrite needs the open handle.
      session = await this.#sessions.resume(sessionId);
      await session.flush();
      // perf-allow: 只在用户点「编辑重发」时走一次，要在整份日志里找被编辑的那一轮
      const events = session.journal.readEvents();
      const registry = requireService(this.ctx, SESSION_JOURNAL_SERVICE, "Agent application").registry;
      const lineage = session.header.lineage;
      const cut = resolveRewindCut(sessionId, events, registry, rewind.runId, lineage && lineage.origin !== "delegation" ? lineage.parentBoundarySeq : -1, !!rewindModel);
      const label = `rewind-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      const result = await this.#sessions.rewrite(sessionId, { expectedLastSeq: events.at(-1)?.seq ?? -1, cutSeq: cut.cutSeq, closing: cut.closing, label, retire: cut.droppedChildIds });
      session = result.session;
      rewound = { cutSeq: cut.cutSeq, retireFailures: result.retireFailures.map(item => item.sessionId) };
      try {
        // Context instances cache "through seq"; a shorter Journal would otherwise reuse the dropped conversation.
        await this.#runs.inspectCapability(APPLICATION_CONTEXT_ENGINE_VIEW, engine => {
          engine?.instances?.evict(sessionId, `main:${sessionId}`);
          engine?.instances?.evict(sessionId);
        }, sessionId);
        this.#backgroundTasks?.forget?.(sessionId, cut.droppedBackgroundTaskIds);
        await this.#runs.initialize(sessionId);
      } finally {
        // Clients, transcript and other observers learn of the rewind from this ordinary Journal fact.
        await session.append(coreEvent("session/rewound", { cutSeq: cut.cutSeq, droppedThroughSeq: cut.droppedThroughSeq, runId: rewind.runId, archive: result.archive, rewoundAt: new Date().toISOString() }));
        await session.flush();
      }
      receipt = await this.#submit(sessionId, submissionId, content, agentRunId, onAccepted, rewindModel);
    } finally { release(); }
    const model = this.#runs.configuration(sessionId).model;
    if (!taskOperation(content)) emitNotification(this.ctx, "application/run-preparing", { session, input: { sessionId, content, model }, snapshot: this.#sessions.snapshot(session) });
    emitNotification(this.ctx, "application/session-rewound", { sessionId, ...rewound });
    return receipt;
  }
  async taskCommand(input: import("@actspace/shared/runtime-v2").TaskCommand): Promise<import("@actspace/shared/runtime-v2").TaskCommandResult> {
    const service = this.#runs.service;
    try {
      // Stop and snapshot stay open on a read-only Session; every other command is a user write.
      if (input.op !== "snapshot" && input.op !== "stop") await service.admit(input.sessionId);
      switch (input.op) {
        case "snapshot": break;
        case "configure": await this.#runs.configure(input.sessionId, input.configuration); break;
        case "designate": await service.designate(input.sessionId, input.taskId, input.runId, input.revision); break;
        case "cancel": await service.cancel(input.sessionId, input.taskId, input.revision); break;
        case "move": await service.move(input.sessionId, input.taskId, input.beforeTaskId, input.revision); break;
        case "resume": await service.resume(input.sessionId, input.revision); break;
        case "stop":
          if (!await service.stop(input.sessionId, input.runId))
            return { snapshot: await service.snapshot(input.sessionId), error: "RUN_NOT_ACTIVE" };
          break;
      }
      return { snapshot: await service.snapshot(input.sessionId) };
    } catch (error) {
      if (error && typeof error === "object" && "snapshot" in error && error.snapshot) return { snapshot: error.snapshot as import("@actspace/shared/runtime-v2").TaskSnapshot, error: error instanceof Error ? error.message : String(error) };
      throw error;
    }
  }
  /** Background shell commands of a Session, newest first; background Agents are listed by the 子 Agent panel. */
  listBackgroundTasks(sessionId: string): readonly BackgroundBashTaskView[] {
    return (this.#backgroundTasks?.list(sessionId) ?? []).flatMap(task => { const view = bashTaskView(task); return view ? [view] : []; });
  }
  async readBackgroundTaskOutput(sessionId: string, taskId: string) {
    const { task, output } = await this.#requireBackgroundTasks().output(sessionId, taskId);
    return { task: requireBashTaskView(task), text: output.text };
  }
  async stopBackgroundTask(sessionId: string, taskId: string): Promise<BackgroundBashTaskView> {
    return requireBashTaskView(await this.#requireBackgroundTasks().stopByUser(sessionId, taskId));
  }
  async interruptSubagent(sessionId: string, agentId: string): Promise<{ readonly ok: boolean; readonly message: string }> {
    if (!this.#subagents) throw new Error("Subagents are unavailable in this runtime.");
    return this.#subagents.stopByUser(sessionId, agentId);
  }
  #requireBackgroundTasks(): BackgroundTaskRegistryLike {
    if (!this.#backgroundTasks) throw new Error("Background tasks are unavailable in this runtime.");
    return this.#backgroundTasks;
  }
  listSessions() { return this.#sessions.list(); }
  async isIdleForReconfigure(): Promise<boolean> {
    if (this.#runs.isIdle?.() !== true) return false;
    if (this.#subagents?.activeCount || this.#backgroundTasks?.hasRunning()) return false;
    for (const item of await this.#sessions.list()) {
      const snapshot = await this.#sessions.inspect(item.sessionId);
      // An unread background notification waits for the next Run; it does not hold a reconfigure.
      if (snapshot.pendingInbox.some(entry => entry.source !== "task_notification" && entry.source !== "subagent_notification")) return false;
    }
    return this.#runs.isIdle?.() === true;
  }
  readSessionProjection(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput) { return this.#sessions.readProjection(input); }
  readSessionObservation(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput) { return this.#sessions.readObservation(input); }
  subscribeSessionProjection(listener: (update: import("@actspace/shared/runtime-v2").RuntimeSessionUpdate) => void) { return this.#sessions.subscribeProjection(listener); }
  browseSessions() { return this.#sessions.browseSessions(); }
  async sessionQuerySource(sessionId: string) { return this.#sessions.querySource?.(sessionId) ?? null; }
  async sessionQuerySources() {
    if (!this.#sessions.querySources) return null;
    return this.#sessions.querySources();
  }
  globalSessionSummaries() { return this.#sessions.globalSessionSummaries(); }
  browseToolDetail(sessionId: string, callId: string) { return this.#sessions.browseToolDetail(sessionId, callId); }
  inspectSession(sessionId: string) { return this.#sessions.inspect(sessionId); }
  sessionSummary(sessionId: string) { return this.#sessions.summaryOf(sessionId); }
  async readSessionEventBatch(sessionId: string, input: import("@actspace/session-storage").SessionEventBatchInput) {
    if (!this.#sessions.readEventBatch) throw new Error("Session provider does not support bounded query reads.");
    return this.#sessions.readEventBatch(sessionId, input);
  }
  inspectSessionEvents(sessionId: string) { return this.#sessions.inspectEvents(sessionId); }
  inspectSessionEventsAfter(sessionId: string, afterSeq: number, scope?: "subagents") { return this.#sessions.inspectEventsAfter(sessionId, afterSeq, scope); }
  latestSessionEvent(sessionId: string, type: string) { return this.#sessions.latestEvent(sessionId, type); }
  readSessionProjectionValue(sessionId: string, key: string) { return this.#sessions.projectionValue(sessionId, key); }
  async readContextProjection(sessionId: string, logicalAgentScopeId = `main:${sessionId}`): Promise<ManagedContextProjection | null> {
    const projection = await this.#runs.inspectCapability(APPLICATION_CONTEXT_ENGINE_VIEW, service => service?.getProjection?.(sessionId, logicalAgentScopeId, "current-context"), sessionId);
    return projection ?? null;
  }
  async readContextEntryText(sessionId: string, scope: string, key: string, revision: number, generation: string): Promise<string | null> {
    return await this.#runs.inspectCapability(APPLICATION_CONTEXT_ENGINE_VIEW, service => service?.readEntry?.(sessionId, scope, key, revision, generation) ?? null, sessionId);
  }
  exportSession(sessionId: string) { return this.#sessions.export(sessionId); }

  listSessionsByAgent(agentId: string, input?: { readonly after?: string; readonly limit?: number }) { return this.#sessions.listByAgent(agentId, input); }
  listSessionsBySpace(spaceId: string, input?: { readonly after?: string; readonly limit?: number }) { return this.#sessions.listBySpace(spaceId, input); }

  async createMainSession(sessionId?: string, workspaceRoot?: string, agentForm: MainAgentForm = "agent", worktree?: import("@actspace/shared").SessionWorktreeContext, harnessEngineer?: import("@actspace/shared").HarnessEngineerSessionMarker, ownership?: import("@actspace/shared").SessionOwnershipInput): Promise<RuntimeSessionSnapshot> {
    const session = await this.#sessions.create(sessionId, workspaceRoot, agentForm, worktree, harnessEngineer, ownership);
    await this.#runs.initialize(session.header.sessionId);
    return this.#sessions.snapshot(session);
  }

  async resumeMainSession(sessionId: string): Promise<RuntimeSessionSnapshot> {
    const session = await this.#sessions.resume(sessionId);
    if (session.header.lineage?.origin === "delegation") throw new Error("Child Sessions cannot be resumed through the main application entry.");
    await this.#runs.initialize(session.header.sessionId);
    return this.#sessions.snapshot(session);
  }

  async forkMainSession(parentSessionId: string, boundary: number | ForkBoundary, newSessionId: string): Promise<RuntimeSessionSnapshot> {
    await this.#sessions.getOpen(parentSessionId)?.flush();
    const parent = await this.#sessions.store.inspect(parentSessionId);
    if (parent.header === null) throw new Error(`Parent Session ${parentSessionId} has no header.`);
    // A reply's fork ends with its Turn plus the Host's run-finish fact, so the copy holds no unfinished Run.
    const boundarySeq = typeof boundary === "number" ? boundary : resolveTurnBoundary(
      parent.events,
      requireService(this.ctx, SESSION_JOURNAL_SERVICE, "Agent application").registry,
      boundary.turnId,
      prefix => { const tasks = projectTasks(parentSessionId, prefix); return tasks.runs.every(run => run.state !== "running") && tasks.tasks.every(task => task.state !== "claimed"); },
    );
    const forked = this.#sessions.snapshot(await this.#fork(parent.header, boundarySeq, newSessionId, "fork"));
    const title = forked.metadata.title;
    if (title === null || title.endsWith(FORK_TITLE_SUFFIX)) return forked;
    return this.updateSessionMetadata(newSessionId, { title: `${title}${FORK_TITLE_SUFFIX}` });
  }

  /**
   * Fork a side chat at the parent's last completed Turn, so a running Turn
   * stays with the parent. Side chats start in Plan mode when the parent has
   * tools and a workspace; Chat-form parents stay Chat.
   */
  async openSideChat(parentSessionId: string, newSessionId: string): Promise<SideChatOpened> {
    await this.#sessions.getOpen(parentSessionId)?.flush();
    const parent = await this.#sessions.store.inspect(parentSessionId);
    if (parent.header === null) throw new Error(`Parent Session ${parentSessionId} has no header.`);
    if (parent.header.lineage?.origin === "side-chat" || parent.header.lineage?.origin === "delegation") throw new Error("SIDE_CHAT_PARENT_NOT_MAIN");
    const { boundarySeq, inheritedTurnCount, runningTurnExcluded } = resolveSideChatBoundary(parent.events, requireService(this.ctx, SESSION_JOURNAL_SERVICE, "Agent application").registry);
    const session = await this.#fork(parent.header, boundarySeq, newSessionId, "side-chat");
    const forked = this.#sessions.snapshot(session);
    const snapshot = forked.agentMode !== "chat" && forked.workspaceRoot !== null ? await this.#changeAgentMode(session, "plan") : forked;
    return { snapshot, inheritedTurnCount, runningTurnExcluded };
  }

  async #fork(parentHeader: SessionHandle["header"], boundarySeq: number, newSessionId: string, origin: "fork" | "side-chat"): Promise<SessionHandle> {
    const fork = await this.#sessions.store.fork({
      parentSessionId: parentHeader.sessionId,
      boundarySeq,
      newSessionId,
      createdAt: new Date().toISOString(),
      createdWith: this.#sessions.creationProvenance(parentHeader.createdWith.initialAgentMode),
      origin,
    });
    // Store.fork owns a temporary writer. Reopen through the controller so the
    // run, projection callbacks and shutdown all share one managed handle.
    await fork.close();
    const session = await this.#sessions.resume(newSessionId);
    await session.flush();
    await this.#runs.initialize(session.header.sessionId);
    return session;
  }

  async updateSessionAgentMode(sessionId: string, mode: RuntimeAgentMode, expectedRevision?: number): Promise<RuntimeSessionSnapshot> {
    this.#modeWriter.assertAvailable(sessionId);
    return this.#runs.service.exclusive(sessionId, async () => {
      // A running subagent took this Session's mode when it started; switching under it is refused as before.
      if (this.#backgroundTasks?.hasRunning(sessionId) || this.#subagents?.runningCount(sessionId)) throw new Error("SESSION_BUSY");
      const session = await this.#sessions.resume(sessionId);
      const snapshot = this.#sessions.snapshot(session);
      if (expectedRevision !== undefined && expectedRevision !== (snapshot.agentModeRevision ?? 0)) throw new Error("AGENT_MODE_CONFLICT");
      if (snapshot.activity.activeTurnId !== null || snapshot.delegations.some(item => item.state !== "completed")) throw new Error("SESSION_BUSY");
      return this.#changeAgentMode(session, mode);
    });
  }

  async #changeAgentMode(session: SessionHandle, mode: RuntimeAgentMode): Promise<RuntimeSessionSnapshot> {
    return this.#modeWriter.change(session, mode, value => this.#sessions.snapshot(value), this.source);
  }

  abortRun(sessionId: string, _reason?: string, taskId?: string) { return this.#runs.abort(sessionId, taskId); }
  isRunActive(sessionId: string) { return this.#runs.isActive(sessionId); }

  async flushSession(sessionId: string): Promise<void> {
    const session = this.#sessions.getOpen(sessionId);
    if (session === undefined) throw new Error(`Session ${sessionId} is not open.`);
    await session.flush();
  }

  async updateSessionMetadata(sessionId: string, patch: { readonly title?: string | null; readonly pinned?: boolean; readonly archived?: boolean }) {
    this.#assertNotHeld(sessionId);
    if (patch.title !== undefined) emitNotification(this.ctx, "application/title-changing", { sessionId });
    const session = await this.#sessions.resume(sessionId);
    const events: SessionEventCandidateV1[] = [];
    if (patch.title !== undefined) events.push(coreEvent("session/title-set", { title: patch.title === null ? null : patch.title.trim().slice(0, 160) || null }));
    if (patch.pinned !== undefined) events.push(coreEvent("session/pinned-set", { pinned: patch.pinned }));
    if (patch.archived !== undefined) events.push(coreEvent("session/archived-set", { archived: patch.archived }));
    if (events.length > 0) { await session.appendMany(events); await session.flush(); }
    return this.#sessions.snapshot(session);
  }

  async updateSessionOwner(sessionId: string, ownerAgentId: string | null): Promise<RuntimeSessionSnapshot> {
    this.#assertNotHeld(sessionId);
    return this.#runs.service.exclusive(sessionId, async () => {
      const session = await this.#sessions.resume(sessionId);
      await session.append(coreEvent("session/agent-set", { ownerAgentId }));
      await session.flush();
      return this.#sessions.snapshot(session);
    });
  }

  async updateSessionWorkspace(sessionId: string, workspaceRoot: string) {
    const next = workspaceRoot.trim();
    if (!next) throw new Error("workspaceRoot must not be empty.");
    return this.#runs.service.exclusive(sessionId, async () => {
      const session = await this.#sessions.resume(sessionId);
      if (session.header.worktree && next !== session.header.worktree.workspaceRoot) throw new Error("A worktree Session cannot change workspace.");
      const snapshot = this.#sessions.snapshot(session);
      const events: SessionEventCandidateV1[] = [];
      if (snapshot.workspaceRoot !== next) {
        for (const grant of snapshot.sessionGrants) {
          if (grant.selector.kind === "command_prefix") events.push(coreEvent("permission/grant-revoked", { schemaVersion: 1, grantId: grant.grantId, sessionId, agentId: grant.agentId, revokedAt: new Date().toISOString(), reason: "workspace-changed" }));
        }
      }
      events.push(coreEvent("session/workspace-set", { workspaceRoot: next }));
      await session.appendMany(events);
      await session.flush();
      return this.#sessions.snapshot(session);
    });
  }

  /** Complete a durable decision before releasing the tool or restarting the task.
   * Only the tail after the decision's snapshot can contain a partial replay. */
  async applyMemberApproval({ receipt, decision, grant, afterSeq }: MemberApprovalJournal) {
    const { sessionId, binding, permissionMode } = receipt;
    // On a cold open, generic recovery closes unanswered requests as aborted.
    // Restore the committed answer first so it never produces a second decision.
    await this.#sessions.resume(sessionId, async session => {
      if (!isDeepStrictEqual(binding, session.header.space?.binding) || receipt.approvalId !== decision.requestId ||
          (grant && (grant.sessionId !== sessionId || grant.sourceRequestId !== decision.requestId))) {
        throw new Error("Member approval journal does not match the receipt");
      }
      let decided = false, granted = false;
      for (const event of session.journal.iterateEvents(afterSeq + 1)) {
        const data = event.data;
        if (!data || typeof data !== "object") continue;
        if (event.type === "permission/decided" && "requestId" in data && data.requestId === decision.requestId) {
          if (!isDeepStrictEqual(decision, data)) throw new Error("Member approval conflicts with the journal");
          decided = true;
        }
        if (event.type === "permission/grant-added" && grant && "grantId" in data && data.grantId === grant.grantId) granted = true;
      }
      const events: SessionEventCandidateV1[] = [];
      if (!decided) events.push(coreEvent("permission/decided", decision));
      if (grant && !granted) events.push(coreEvent("permission/grant-added", grant));
      if (events.length) await session.appendMany(events);
      await session.flush();
    });
    await this.updateSessionPermissionMode(sessionId, permissionMode);
  }

  async updateSessionPermissionMode(sessionId: string, mode: import("@actspace/shared/runtime-v2").PermissionMode) {
    this.#assertNotHeld(sessionId);
    const session = await this.#sessions.resume(sessionId);
    const snapshot = this.#sessions.snapshot(session);
    if (snapshot.permissionMode === mode) return snapshot;
    const changedAt = new Date().toISOString();
    const events: SessionEventCandidateV1[] = [];
    if (snapshot.permissionMode === "full-access" && mode === "default") {
      for (const grant of snapshot.sessionGrants) {
        if (grant.selector.kind === "command_prefix") continue;
        const path = grant.selector.kind === "exact" ? grant.selector.canonicalPath : grant.selector.canonicalRoot;
        if (snapshot.workspaceRoot === null || !isLexicallyInside(nodePath, snapshot.workspaceRoot, path, { includeRoot: true })) events.push(coreEvent("permission/grant-revoked", { schemaVersion: 1, grantId: grant.grantId, sessionId, agentId: grant.agentId, revokedAt: changedAt, reason: "permission-mode-downgrade" }));
      }
    }
    events.push(coreEvent("permission/mode-set", { mode, changedAt, source: this.source }));
    await session.appendMany(events);
    await session.flush();
    return this.#sessions.snapshot(session);
  }

  async revokeSessionGrant(sessionId: string, grantId: string) {
    this.#assertNotHeld(sessionId);
    const session = await this.#sessions.resume(sessionId);
    const snapshot = this.#sessions.snapshot(session);
    const grant = snapshot.sessionGrants.find((candidate) => candidate.grantId === grantId);
    if (grant === undefined || grant.sessionId !== sessionId || grant.agentId !== `main:${sessionId}`) throw new Error("Session Grant is not active for this main Agent.");
    await session.append(coreEvent("permission/grant-revoked", { schemaVersion: 1, grantId, sessionId, agentId: grant.agentId, revokedAt: new Date().toISOString(), reason: "user-revoked" }));
    await session.flush();
    return this.#sessions.snapshot(session);
  }

}


export type DesktopBrowsePage = { deferredToolCalls?: string[]; snapshot: RuntimeSessionSnapshot; journal: readonly SessionEventEnvelopeV1[]; history: { before: number | null; throughJournalSeq: number } };

/** Same-process application observations; listeners own any background work. */
export interface ApplicationEvents {
  /** @mode emit */
  "application/run-preparing": (event: { session: SessionHandle; input: RuntimeRunTurnRequest; snapshot: RuntimeSessionSnapshot }) => void;
  /** @mode emit */
  "application/title-changing": (event: { sessionId: string }) => void;
  // A Session dropped its tail and accepted the edited prompt; `retireFailures` are subagent Sessions left in place.
  /** @mode emit */
  "application/session-rewound": (event: { sessionId: string; cutSeq: number; retireFailures: readonly string[] }) => void;
}
declare module "@actspace/cordis-adapter" { interface DomainEvents extends ApplicationEvents {} }

function bashTaskView(task: BackgroundTaskRecordLike): BackgroundBashTaskView | undefined {
  const details = task.kind === "pwsh" ? task.pwsh : task.kind === "bash" ? task.bash : undefined;
  if (!details) return undefined;
  return { taskId: task.taskId, callId: task.callId, description: task.description, ...details, ...(task.kind === "pwsh" ? { interpreter: "pwsh" as const } : {}), status: task.status, startedAt: task.startedAt, ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }), ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }) };
}
function requireBashTaskView(task: BackgroundTaskRecordLike): BackgroundBashTaskView {
  const view = bashTaskView(task);
  if (!view) throw new Error(`Background task ${task.taskId} is not a shell command.`);
  return view;
}
