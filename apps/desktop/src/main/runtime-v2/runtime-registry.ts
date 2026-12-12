import { readSessionWorkspaceFacts } from "./session-workspace-facts";
import { attachmentMediaType } from "./attachment-media-type";
import type { EnglishLearningService, SpeechHostPort } from "@actspace/english-learning";
import { profileService } from "./profile-service";
import type { SpaceIpcServices } from "../space/space-services";
import { formatChatAttachmentIssue, refuseNewSessionAgent, type ContextTextBundle, type ChatAttachmentIssue, type EnglishLearningTargetInput, type EnglishLearningState, type HarnessEvolutionChange, type HarnessEvolutionListener, type HarnessEvolutionService } from "@actspace/shared";
import { readWorkspaceRegistry, resolveWorkspaceSelection } from "../workspace-registry-service";
import { FixedRendererStreamAdapter } from "./fixed-renderer-stream-adapter";
import { SubagentActivityBoard } from "./subagent-activity";
import { randomUUID } from "node:crypto";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import { splitProxyToolName } from "@actspace/tool-remote-hand";
import { LiveOutputBuffer, surfaceNode, type LiveOutputBaseline } from "@actspace/shared/runtime-v2";
import type { Stats } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import type {
  RuntimeDesktopStatus,
  RuntimeDesktopLiveEnvelope,
  RuntimeDesktopSnapshot,
  RuntimeForkSessionInput,
  RuntimeLiveEvent,
  RuntimeRequestRestartInput,
  RuntimeUpdateSessionMetadataInput,
  RuntimeReadArtifactResult,
  RuntimeAttachmentRef,
  RuntimeJsonValue,
  SessionEventEnvelopeV1,
} from "@actspace/shared/runtime-v2";
import type { BootedRuntimeProfile, ProfileServices } from "@actspace/runtime";
import type { DesktopAppServiceContract } from "@actspace/desktop-app";
import { bootDesktopRuntime } from "./desktop-host-adapter";
import type { DesktopRuntimeModelPort } from "./model-port";
import type { DesktopRuntimeApprovalPort, DesktopRuntimeBrowserPort, DesktopRuntimeRoots, DesktopSubscriptionSecrets } from "./host-ports";
import { loadRuntimeModule, type RuntimeModule } from "./runtime-loader";

/** Window in which consecutive text / thinking deltas share one renderer stream message. */
export const RENDERER_STREAM_INTERVAL_MS = 33;

export type DesktopRuntimeRegistryOptions = {
  readonly speech?: SpeechHostPort;
  readonly roots: DesktopRuntimeRoots;
  readonly models: DesktopRuntimeModelPort;
  readonly approvals: DesktopRuntimeApprovalPort;
  /** Source secrets for the subscription plugin: the settings store, never a second reader of secrets.json. */
  readonly subscriptionSecrets?: DesktopSubscriptionSecrets;
  /** Absent when the 操控浏览器 plugin is switched off: no capability, no Browser Bridge reconfigure. */
  readonly browser?: DesktopRuntimeBrowserPort;
  /** Plugin ids switched off for this process (startup values; see resolvePluginSwitches). */
  readonly disabledPlugins?: readonly string[];
  /** Per plugin Entry id settings (startup values), merged over each manifest `config` at boot. */
  readonly pluginConfig?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly nonoPath?: string;
  readonly python?: import("@actspace/python-runtime").PythonRuntimeForBash;
  readonly disabledSkillIds?: () => readonly string[];
  readonly chatCompactionTriggerRatio?: () => number;
  /** Connected servers and their tools, for the remote-hand proxy tools. */
  readonly remoteHand?: import("@actspace/tool-remote-hand").RemoteHandPorts;
  /** 服务器 Agent 的两个 Host 端口：远程运行器用的（连接状态、调用、事件）和 Space 用的（服务器状态、往服务器发文件）。 */
  readonly serverAgents?: { readonly remoteServer: object; readonly spaceServer: object };
  readonly loadModule?: () => Promise<RuntimeModule>;
  /** The settings switch 「停用所有自定义插件」, read once before the runtime is created: start the built-in version only. */
  readonly customPluginsDisabled?: boolean;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
};

/** The slice of the Session controller the Host drives to keep idle Sessions from piling up in memory. */
type SessionReleaseControl = {
  setObserved(sessionIds: readonly string[]): void;
  addPin(pin: (sessionId: string) => boolean): () => void;
};

export class DesktopRuntimeRegistry {
  readonly #streamWorkspaces = new Map<string, string>();
  readonly #rendererStream = new FixedRendererStreamAdapter((sessionId) => this.#streamWorkspaces.get(sessionId), RENDERER_STREAM_INTERVAL_MS, (toolName) => this.#remoteToolOrigin(toolName));
  readonly #listeners = new Set<(event: RuntimeDesktopLiveEnvelope) => void>();
  /** Unsettled text of each running Session, for renderers that reattach mid-run (agent-spec-live-assistant-stream §5). */
  readonly #liveOutput = new LiveOutputBuffer();
  /** 运行中子会话此刻在做什么，给右侧「子 Agent」列表第二行。 */
  readonly #subagentActivity = new SubagentActivityBoard();
  #profile: BootedRuntimeProfile | undefined;
  #workspaceDiscovery?: { controller: AbortController; task: Promise<void> };
  #bootPromise: Promise<void> | undefined;
  #switchPromise: Promise<boolean> | undefined;
  #reconfiguring = false;
  #admittedWork = 0;
  #browserReady = false;
  #browserSocketPath: string | undefined;
  #bootError: string | null = null;
  #launch: Pick<RuntimeDesktopStatus, "level" | "fallbacks"> = { level: null, fallbacks: [] };
  #cursor = 0;
  #artifacts: {
    create(input: { readonly bytes: Uint8Array; readonly mediaType: string; readonly owner: { readonly sessionId: string; readonly callId: string; readonly pluginId: string; readonly name: string }; readonly fileName?: string }): Promise<{ readonly artifactId: string; readonly mediaType: string; readonly size: number }>;
    readForSession(sessionId: string, artifactId: string): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string }>;
    resolveForSession(sessionId: string, artifactId: string): Promise<{ readonly path: string; readonly bytes: Uint8Array; readonly mediaType: string }>;
    deleteForSession(sessionId: string, artifactId: string): Promise<void>;
  } | undefined;

  constructor(private readonly options: DesktopRuntimeRegistryOptions) {}

  /** Which connected server a proxy tool name (`<prefix>__<tool>`) belongs to, so its row is drawn as the original tool. */
  #remoteToolOrigin(toolName: string): HandOrigin | undefined {
    const split = splitProxyToolName(toolName);
    if (split === undefined) return undefined;
    const server = this.options.remoteHand?.list().find((item) => item.prefix === split.prefix && item.tools.some((tool) => tool.name === split.tool));
    return server === undefined ? undefined : { serverId: server.serverId, serverName: server.serverName, tool: split.tool };
  }

  async boot(): Promise<void> {
    this.#bootPromise ??= this.#boot().catch((error: unknown) => {
      this.#bootPromise = undefined;
      throw error;
    });
    return this.#bootPromise;
  }

  async refreshBrowser(): Promise<boolean> {
    this.#switchPromise ??= this.#refreshBrowser().finally(() => { this.#switchPromise = undefined; });
    return this.#switchPromise;
  }

  async #refreshBrowser(): Promise<boolean> {
    const browser = this.options.browser;
    if (this.#profile === undefined || browser === undefined) return false;
    const desired = (await browser.getStatus()).bridgeReady === true;
    const desiredSocket = desired ? browser.socketPath : undefined;
    if (desired === this.#browserReady && desiredSocket === this.#browserSocketPath) {
      browser.setRuntimeReady?.(desired);
      return true;
    }
    const app = this.requireApp();
    if (this.#admittedWork !== 0 || !(await app.isIdleForReconfigure())) return false;
    this.#reconfiguring = true;
    try {
      if (this.#admittedWork !== 0 || !(await app.isIdleForReconfigure())) return false;
      await this.dispose(true);
      this.#bootPromise = undefined;
      await this.boot();
      browser.setRuntimeReady?.(this.#browserReady);
      return true;
    } catch (error) {
      browser.setRuntimeReady?.(false);
      this.options.log?.("browser runtime reconfigure failed", { error: error instanceof Error ? error.message : String(error) });
      if (this.#profile === undefined) {
        try {
          browser.setBootRecoveryMode?.(true);
          this.#bootPromise = undefined;
          await this.boot();
        } catch (recoveryError) {
          this.options.log?.("browser runtime recovery failed", { error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError) });
        } finally { browser.setBootRecoveryMode?.(false); }
      }
      return false;
    } finally {
      this.#reconfiguring = false;
    }
  }

  private assertAdmission(): void {
    if (this.#reconfiguring) throw new Error("Runtime is reconnecting Chrome; retry shortly.");
  }

  status(): RuntimeDesktopStatus {
    return Object.freeze({
      ready: this.#profile?.getState().state === "ready",
      runtimeInstanceId: this.#profile?.getState().runtimeInstanceId ?? null,
      error: this.#bootError,
      level: this.#launch.level,
      fallbacks: this.#launch.fallbacks,
    });
  }

  /** Host 持有统计服务；IPC 注册和注销不改变它的生命周期。 */
  statsReadModel() {
    const service = profileService(this.requireProfile(), "stats.read-model");
    if (!service) throw new Error("统计读取服务尚未就绪。");
    return service;
  }

  /**
   * The plugin edit flow of the running Host (inspect, switch a bundle). `undefined` when no Host runs or this run is
   * pinned to a fixed Harness (it has nothing to edit).
   */

  async pluginEdits(): Promise<Awaited<ReturnType<NonNullable<ReturnType<typeof profileService<"agent.runtime">>>["pluginEdits"]>> | undefined> {
    const runtime = this.#profile && profileService(this.#profile, "agent.runtime");
    if (!runtime) return undefined;
    try { return await runtime.pluginEdits(); } catch (error) {
      this.options.log?.("plugin edits unavailable", { error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }

  /** 文本登记表里现在生效的包（带 Skill 的包在设置页 Skill 列表里有一行来源）；Host 没起来或没有登记表时是空的。 */
  contextTextBundles(): readonly ContextTextBundle[] {
    const texts = this.#profile && profileService(this.#profile, "context.texts");
    try { return texts ? texts.snapshot().bundles : []; } catch { return []; }
  }

  async snapshot(sessionId?: string): Promise<RuntimeDesktopSnapshot> {
    const profile = this.requireProfile();
    const app = this.requireApp();
    const selectedSession = sessionId === undefined ? null : await app.inspectSession(sessionId);
    return Object.freeze({
      kind: "desktop-runtime-snapshot",
      schemaVersion: 1,
      runtimeInstanceId: profile.getState().runtimeInstanceId,
      cursor: this.#cursor,
      runtime: profile.getState(),
      manifest: profile.manifest,
      diagnostics: profile.getDiagnostics(),
      sessions: await app.listSessions(),
      selectedSession,
      workspaceRoot: this.options.roots.workspaceRoot,
    });
  }

  browseSessions() { return this.requireApp().browseSessions(); }
  sessionQuerySource(sessionId: string) { return this.requireApp().sessionQuerySource(sessionId); }
  sessionQuerySources(): ReturnType<DesktopAppServiceContract["sessionQuerySources"]> { return this.requireApp().sessionQuerySources(); }
  globalSessionSummaries() { return this.requireApp().globalSessionSummaries(); }
  readSessionProjection(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput) { return this.requireApp().readSessionProjection(input); }
  readSessionObservation(input: import("@actspace/shared/runtime-v2").RuntimeSessionProjectionInput) { return this.requireApp().readSessionObservation(input); }
  browseToolDetail(sessionId: string, callId: string) { return this.requireApp().browseToolDetail(sessionId, callId); }
  listSessions() { return this.requireApp().listSessions(); }
  inspectSession(sessionId: string) { return this.requireApp().inspectSession(sessionId); }
  readSessionEventBatch(sessionId: string, input: Parameters<DesktopAppServiceContract["readSessionEventBatch"]>[1]): ReturnType<DesktopAppServiceContract["readSessionEventBatch"]> { return this.requireApp().readSessionEventBatch(sessionId, input); }
  inspectSessionEvents(sessionId: string) { return this.requireApp().inspectSessionEvents(sessionId); }
  inspectSessionEventsAfter(sessionId: string, afterSeq: number): ReturnType<DesktopAppServiceContract["inspectSessionEventsAfter"]> { return this.requireApp().inspectSessionEventsAfter(sessionId, afterSeq); }
  latestSessionEvent(sessionId: string, type: string) { return this.requireApp().latestSessionEvent(sessionId, type); }
  readSessionProjectionValue(sessionId: string, key: string) { return this.requireApp().readSessionProjectionValue(sessionId, key); }
  readContextEntryText(sessionId: string, scope: string, key: string, revision: number, generation: string) { return this.requireApp().readContextEntryText(sessionId, scope, key, revision, generation); }
  readContextProjection(sessionId: string, logicalAgentScopeId?: string) { return this.requireApp().readContextProjection(sessionId, logicalAgentScopeId); }
  completeText(input: Parameters<DesktopAppServiceContract["completeText"]>[0]) { return this.requireApp().completeText(input); }
  async exportSession(sessionId: string) { return Object.freeze({ sessionId, jsonl: await this.requireApp().exportSession(sessionId) }); }

  /** `agentId`：这条会话属于哪个名册里的全局 Agent；检查和命令行 Host 同一条规则（`refuseNewSessionAgent`），通过了才写进会话。 */
  async createSession(sessionId?: string, workspaceRoot?: string, agentForm?: import("@actspace/shared/runtime-v2").MainAgentForm, worktree?: import("@actspace/shared").SessionWorktreeContext, agentId?: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      if (agentId !== undefined) await this.#assertAgentCanOwnSession(agentId);
      const app = this.requireApp();
      const resolved = await resolveWorkspaceSelection(this.workspaceRegistryOptions(), {
        workspaceRoot: worktree?.sourceWorkspaceRoot ?? workspaceRoot ?? this.options.roots.workspaceRoot,
      });
      if (resolved.ok === false) throw new Error(resolved.error);
      const ownership = agentId === undefined ? undefined : { agentId };
      const snapshot = ownership
        ? await app.createMainSession(sessionId, worktree?.workspaceRoot ?? resolved.workspaceRoot, agentForm, worktree, undefined, ownership)
        : worktree
        ? await app.createMainSession(sessionId, worktree.workspaceRoot, agentForm, worktree)
        : agentForm === undefined
        ? await app.createMainSession(sessionId, resolved.workspaceRoot)
        : await app.createMainSession(sessionId, resolved.workspaceRoot, agentForm);
      this.#emitDurableChanged(snapshot.sessionId, snapshot.throughJournalSeq, "session-created");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async resumeSession(sessionId: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const snapshot = await this.requireApp().resumeMainSession(sessionId);
      this.#emitDurableChanged(snapshot.sessionId, snapshot.throughJournalSeq, "session-resumed");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async forkSession(input: RuntimeForkSessionInput) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const snapshot = await this.requireApp().forkMainSession(input.parentSessionId, "turnId" in input ? { turnId: input.turnId } : input.boundarySeq, input.newSessionId);
      this.#emitDurableChanged(snapshot.sessionId, snapshot.throughJournalSeq, "session-forked");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async openSideChat(parentSessionId: string): Promise<{ readonly snapshot: import("@actspace/shared/runtime-v2").RuntimeSessionSnapshot; readonly inheritedTurnCount: number; readonly runningTurnExcluded: boolean }> {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const opened = await this.requireApp().openSideChat(parentSessionId, randomUUID());
      this.#emitDurableChanged(opened.snapshot.sessionId, opened.snapshot.throughJournalSeq, "session-forked");
      return opened;
    } finally { this.#admittedWork--; }
  }

  async taskCommand(input: import("@actspace/shared/runtime-v2").TaskCommand) {
    this.assertAdmission();
    this.#admittedWork++;
    try { return await this.requireApp().taskCommand(input); }
    finally { this.#admittedWork--; }
  }
  listBackgroundTasks(sessionId: string) {
    return this.requireApp().listBackgroundTasks(sessionId);
  }
  readBackgroundTaskOutput(sessionId: string, taskId: string) {
    return this.requireApp().readBackgroundTaskOutput(sessionId, taskId);
  }
  async stopBackgroundTask(sessionId: string, taskId: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try { return await this.requireApp().stopBackgroundTask(sessionId, taskId); }
    finally { this.#admittedWork--; }
  }
  async interruptSubagent(sessionId: string, agentId: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try { return await this.requireApp().interruptSubagent(sessionId, agentId); }
    finally { this.#admittedWork--; }
  }
  async submitTask(sessionId: string, submissionId: string, content: RuntimeJsonValue, agentRunId?: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try { return await this.requireApp().submitTask(sessionId, submissionId, content, agentRunId); }
    finally { this.#admittedWork--; }
  }
  async rewindAndSubmit(sessionId: string, rewind: import("@actspace/shared/runtime-v2").TaskRewind, submissionId: string, content: RuntimeJsonValue, agentRunId?: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try { return await this.requireApp().rewindAndSubmit(sessionId, rewind, submissionId, content, agentRunId); }
    finally { this.#admittedWork--; }
  }
  abortRun(sessionId: string, reason?: string): boolean {
    return this.requireApp().abortRun(sessionId, reason);
  }

  isRunActive(sessionId: string): boolean {
    return this.requireApp().isRunActive(sessionId);
  }

  flushSession(sessionId: string): Promise<void> {
    return this.requireApp().flushSession(sessionId);
  }

  requestRestart(input: RuntimeRequestRestartInput) {
    const profile = this.requireProfile();
    profile.requestRestart(input.reason, input.source, input.candidateDigest);
    return profile.getState();
  }

  async updateSessionMetadata(input: RuntimeUpdateSessionMetadataInput) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const snapshot = await this.requireApp().updateSessionMetadata(input.sessionId, input);
      if (input.archived && this.#profile && profileService(this.#profile, "english-learning")) {
        const learning = this.englishLearning();
        if (learning.getState().targetSessionId === input.sessionId) await learning.disable();
      }
      this.#emitDurableChanged(input.sessionId, snapshot.throughJournalSeq, "session-metadata-updated");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async updateSessionWorkspace(sessionId: string, workspaceRoot: string) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const snapshot = await this.requireApp().updateSessionWorkspace(sessionId, workspaceRoot);
      this.#emitDurableChanged(sessionId, snapshot.throughJournalSeq, "session-workspace-updated");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async updateSessionPermissionMode(sessionId: string, mode: import("@actspace/shared/runtime-v2").PermissionMode) {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      // Runtime invalidates each waiting request after observing the new policy.
      const snapshot = await this.requireApp().updateSessionPermissionMode(sessionId, mode);
      this.#emitDurableChanged(sessionId, snapshot.throughJournalSeq, "session-permission-mode-updated");
      return snapshot;
    } finally { this.#admittedWork--; }
  }

  async updateSessionAgentMode(sessionId: string, mode: import("@actspace/shared/runtime-v2").RuntimeAgentMode, expectedRevision?: number) {
    const snapshot = await this.requireApp().updateSessionAgentMode(sessionId, mode, expectedRevision);
    this.#emitDurableChanged(sessionId, snapshot.throughJournalSeq, "session-agent-mode-updated");
    return snapshot;
  }

  async readArtifact(sessionId: string, artifactId: string): Promise<RuntimeReadArtifactResult> {
    const artifact = await this.resolveArtifact(sessionId, artifactId);
    return Object.freeze({ artifactId, mimeType: artifact.mediaType, bytesBase64: Buffer.from(artifact.bytes).toString("base64") });
  }

  async resolveArtifact(sessionId: string, artifactId: string): Promise<{ readonly path: string; readonly bytes: Uint8Array; readonly mediaType: string }> {
    const snapshot = await this.requireApp().inspectSession(sessionId);
    const toolArtifact = snapshot.tools.flatMap((tool) => tool.artifacts).find((candidate) => candidate.artifactId === artifactId);
    const messageArtifact = snapshot.messages.map((message) => findArtifactRef(message.content, artifactId)).find((candidate) => candidate !== null) ?? null;
    // Compaction changes model context, not the durable history displayed by the UI.
    const mimeType = toolArtifact?.mimeType ?? messageArtifact?.mimeType
      ?? findHistoricalArtifactRef(await this.requireApp().inspectSessionEvents(sessionId), artifactId)?.mimeType;
    if (mimeType === undefined) throw new Error("Artifact is not referenced by this Session.");
    if (this.#artifacts === undefined) throw new Error("Artifact store is unavailable.");
    const stored = await this.#artifacts.resolveForSession(sessionId, artifactId);
    if (stored.mediaType !== mimeType) throw new Error("Artifact media type does not match the Session projection.");
    return stored;
  }

  async importAttachment(sessionId: string, path: string): Promise<RuntimeAttachmentRef> {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      await this.requireApp().inspectSession(sessionId);
      if (this.#artifacts === undefined) throw new Error("Artifact store is unavailable.");
      const bytes = await readAttachmentBytes(path, (metadata) => {
        if (!metadata.isFile()) throw new Error("Attachment must be a regular file.");
        if (metadata.size > 20 * 1024 * 1024) throw new Error("Attachment exceeds the 20 MiB limit.");
      });
      const mediaType = attachmentMediaType(path);
      const created = await this.#artifacts.create({ bytes, mediaType, fileName: basename(path), owner: { sessionId, callId: `attachment-${randomUUID()}`, pluginId: "@actspace/desktop", name: "user-attachment" } });
      return Object.freeze({ artifactId: created.artifactId, mimeType: created.mediaType, name: basename(path).slice(0, 240), sizeBytes: created.size });
    } finally { this.#admittedWork--; }
  }

  /**
   * An attachment this Session already stores, sent again by an edited prompt. The artifact is reused as is;
   * Chat text attachments carry their decoded body like a fresh import.
   */
  async reuseAttachment(sessionId: string, artifactId: string, name: string, chat: boolean): Promise<RuntimeAttachmentRef> {
    this.assertAdmission();
    if (this.#artifacts === undefined) throw new Error("Artifact store is unavailable.");
    const stored = await this.#artifacts.readForSession(sessionId, artifactId);
    const base = { artifactId, mimeType: stored.mediaType, name: name.slice(0, 240), sizeBytes: stored.bytes.byteLength };
    if (!chat || stored.mediaType.startsWith("image/")) return Object.freeze(base);
    let textContent: string;
    try { textContent = new TextDecoder("utf-8", { fatal: true }).decode(stored.bytes).replace(/^\uFEFF/, ""); }
    catch { throw new ChatAttachmentValidationError({ code: "invalid_utf8", fileName: base.name }); }
    return Object.freeze({ ...base, textContent });
  }

  async importChatAttachments(sessionId: string, paths: readonly string[]): Promise<readonly RuntimeAttachmentRef[]> {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      const snapshot = await this.requireApp().inspectSession(sessionId);
      if (snapshot.agentMode !== "chat") throw new Error("Chat attachment import is only available in Chat sessions.");
      if (this.#artifacts === undefined) throw new Error("Artifact store is unavailable.");

      const prepared = await prepareChatAttachments(paths);

      const imported: RuntimeAttachmentRef[] = [];
      try {
        for (const attachment of prepared) {
          const created = await this.#artifacts.create({
            bytes: attachment.bytes,
            mediaType: attachment.mediaType,
            owner: { sessionId, callId: `attachment-${randomUUID()}`, pluginId: "@actspace/desktop", name: "user-attachment" },
          });
          imported.push(Object.freeze({
            artifactId: created.artifactId,
            mimeType: created.mediaType,
            name: attachment.name,
            sizeBytes: created.size,
            ...(attachment.textContent === undefined ? {} : { textContent: attachment.textContent }),
          }));
        }
        return Object.freeze(imported);
      } catch (error) {
        await Promise.allSettled(imported.map((attachment) => this.#artifacts!.deleteForSession(sessionId, attachment.artifactId)));
        throw error;
      }
    } finally { this.#admittedWork--; }
  }

  async rollbackImportedAttachments(sessionId: string, artifactIds: readonly string[]): Promise<void> {
    this.assertAdmission();
    this.#admittedWork++;
    try {
      if (this.#artifacts === undefined || artifactIds.length === 0) return;
      const snapshot = await this.requireApp().inspectSession(sessionId);
      const history = await this.requireApp().inspectSessionEvents(sessionId);
      const unreferenced = artifactIds.filter((artifactId) => (
        snapshot.messages.every((message) => findArtifactRef(message.content, artifactId) === null)
        && findHistoricalArtifactRef(history, artifactId) === null
      ));
      await Promise.allSettled(unreferenced.map((artifactId) => this.#artifacts!.deleteForSession(sessionId, artifactId)));
    } finally { this.#admittedWork--; }
  }

  /**
   * The Sessions the renderer shows or subscribes to (the whole set, replaced on every change). They are
   * never released as idle; every other idle Session beyond the LRU limit is closed and resumed on demand.
   */
  setObservedSessions(sessionIds: readonly string[]): void {
    this.#observedSessions = sessionIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 256);
    this.#sessionRelease()?.setObserved(this.#observedSessions);
  }
  #observedSessions: readonly string[] = [];
  #sessionRelease(): SessionReleaseControl | undefined { return this.#profile && profileService(this.#profile, "session.runtime"); }
  /** A fresh boot starts without viewers: replay the renderer's set and pin what Host features hold open. */
  #installSessionRelease(profile: BootedRuntimeProfile): void {
    const control: SessionReleaseControl | undefined = profileService(profile, "session.runtime");
    if (control === undefined) return;
    control.setObserved(this.#observedSessions);
    // English learning keeps the target Session's handle to read each finished turn.
    control.addPin((sessionId) => {
      const state = profileService(profile, "english-learning")?.getState();
      return state?.enabled === true && state.targetSessionId === sessionId;
    });
  }
  /** Emit a buffered text/reasoning delta now (before a message that must not overtake it). */
  flushRendererStream(): void { this.#rendererStream.flush(); }
  /**
   * The unsettled text of a Session's current Run. Pending frames go out first, so every frame sent
   * before this call has a revision ≤ the returned one and every later frame a greater one.
   */
  liveOutput(sessionId: string): LiveOutputBaseline {
    this.#rendererStream.flush();
    return this.#liveOutput.baseline(sessionId);
  }
  /** 运行中子会话此刻在做什么（只在内存里，没有时为空）。 */
  subagentActivity(childSessionId: string): string | undefined { return this.#subagentActivity.label(childSessionId); }
  subscribeRendererStream(listener: (event: import("@actspace/shared").RuntimeStreamEvent) => void): () => void { return this.#rendererStream.subscribe(listener); }

  subscribe(listener: (event: RuntimeDesktopLiveEnvelope) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  private learningControl: Promise<unknown> = Promise.resolve();
  private learningOperation = 0;
  readonly #learningListeners = new Set<(state: EnglishLearningState) => void>();
  #stopLearningNotifications: (() => void) | undefined;
  #learningTargetToRestore: EnglishLearningTargetInput | undefined;

  englishLearning(): EnglishLearningService {
    const service = profileService(this.requireProfile(), "english-learning");
    if (!service) throw new Error("英语辅助学习尚未就绪。");
    return service;
  }

  async #assertAgentCanOwnSession(agentId: string): Promise<void> {
    const roster = this.#profile && profileService(this.#profile, "space.roster");
    if (!roster) throw new Error("名册还没有启动，现在不能用 Agent 新建会话。");
    const refusal = await refuseNewSessionAgent(roster, agentId);
    if (refusal) throw new Error(refusal.message);
  }

  /** 名册、Space、看板、订阅四个服务（Space V1）；Host 没起来或没加载对应插件时那一项是 `undefined`。每次现取，不缓存：Host 重启后是新实例。 */
  spaceServices(): SpaceIpcServices {
    const profile = this.#profile;
    if (!profile) return {};
    return { roster: profileService(profile, "space.roster"), space: profileService(profile, "space.service"), board: profileService(profile, "space.board"), subscription: profileService(profile, "im.subscription") };
  }

  /** 本机入口（`actspace` 命令用的那个）：服务器上的 Space 工具经反向通道调电脑时，以成员身份走它。 */
  localEntrance(): ProfileServices["local.entrance"] | undefined {
    return this.#profile && profileService(this.#profile, "local.entrance");
  }

  readonly #lifecycleListeners = new Set<(phase: "ready" | "closing") => void>();

  /** Host 启动好（`ready`，含重启后）和即将关闭（`closing`，服务马上失效）时通知；订阅了服务的一方据此重新绑定。返回取消函数。 */
  subscribeProfileLifecycle(listener: (phase: "ready" | "closing") => void): () => void {
    this.#lifecycleListeners.add(listener);
    return () => { this.#lifecycleListeners.delete(listener); };
  }

  #notifyLifecycle(phase: "ready" | "closing"): void {
    for (const listener of [...this.#lifecycleListeners]) {
      try { listener(phase); } catch (error) { this.options.log?.("profile lifecycle listener failed", { phase, error: error instanceof Error ? error.message : String(error) }); }
    }
  }

  readonly #evolutionListeners = new Set<HarnessEvolutionListener>();
  #stopEvolutionNotifications: (() => void) | undefined;

  /**
   * 运行中 Host 的 `harness.evolution` 服务（V2-03 §4）；Host 没起来、或没有加载调度插件时是 `undefined`。
   */
  harnessEvolution(): HarnessEvolutionService | undefined {
    return this.#profile && profileService(this.#profile, "harness.evolution");
  }

  /** 订阅服务的状态变化；Host 重启后自动接到新服务上。返回取消订阅的函数。 */
  subscribeHarnessEvolution(listener: HarnessEvolutionListener): () => void {
    this.#evolutionListeners.add(listener);
    this.#bindEvolutionNotifications();
    return () => {
      this.#evolutionListeners.delete(listener);
      if (this.#evolutionListeners.size === 0) {
        this.#stopEvolutionNotifications?.();
        this.#stopEvolutionNotifications = undefined;
      }
    };
  }

  #bindEvolutionNotifications(): void {
    if (this.#stopEvolutionNotifications || this.#evolutionListeners.size === 0) return;
    const service = this.harnessEvolution();
    if (!service) return;
    this.#stopEvolutionNotifications = service.subscribe((change) => this.#notifyEvolution(change));
  }

  #notifyEvolution(change: HarnessEvolutionChange): void {
    for (const listener of [...this.#evolutionListeners]) {
      try { listener(change); } catch (error) { this.options.log?.("harness evolution listener failed", { error: error instanceof Error ? error.message : String(error) }); }
    }
  }

  subscribeEnglishLearning(listener: (state: EnglishLearningState) => void): () => void {
    this.#learningListeners.add(listener);
    this.#bindLearningNotifications();
    return () => {
      this.#learningListeners.delete(listener);
      if (this.#learningListeners.size === 0) {
        this.#stopLearningNotifications?.();
        this.#stopLearningNotifications = undefined;
      }
    };
  }

  #bindLearningNotifications(): void {
    if (this.#profile === undefined || this.#stopLearningNotifications || this.#learningListeners.size === 0 || !profileService(this.#profile, "english-learning")) return;
    this.#stopLearningNotifications = this.englishLearning().subscribe((state) => {
      for (const listener of this.#learningListeners) listener(state);
    });
  }

  setEnglishLearningTarget(input: EnglishLearningTargetInput, persist: () => Promise<void>): Promise<EnglishLearningState> {
    this.assertAdmission();
    this.#admittedWork++;
    const operation = ++this.learningOperation;
    const execute = async () => {
      const service = this.englishLearning();
      if (input.sessionId) {
        const session = await this.inspectSession(input.sessionId);
        if (session.lineage !== null || session.metadata.archived || !["read-write", "degraded"].includes(session.accessState)) throw new Error("请选择可用的未归档主会话。");
        if (input.enabled) await this.requireApp().resumeMainSession(input.sessionId);
      }
      if (operation !== this.learningOperation) return service.getState();
      await persist();
      if (operation !== this.learningOperation) return service.getState();
      return input.enabled && input.sessionId ? service.enableSession(input.sessionId) : service.disable();
    };
    const result = this.learningControl.then(execute, execute).finally(() => { this.#admittedWork--; });
    this.learningControl = result.catch(() => {});
    return result;
  }

  #stopTaskRevisions: (() => void) | undefined;
  #stopSessionRevisions: (() => void) | undefined;

  async dispose(forRestart = false): Promise<void> {
    if (this.#profile !== undefined) this.#notifyLifecycle("closing");
    this.#stopTaskRevisions?.(); this.#stopTaskRevisions = undefined;
    this.#stopSessionRevisions?.();
    this.#stopSessionRevisions = undefined;
    this.#stopLearningNotifications?.();
    this.#stopLearningNotifications = undefined;
    this.#stopEvolutionNotifications?.();
    this.#stopEvolutionNotifications = undefined;
    this.#workspaceDiscovery?.controller.abort();
    await this.#workspaceDiscovery?.task;
    this.#workspaceDiscovery = undefined;
    const profile = this.#profile;
    if (profile === undefined) return;
    this.learningOperation++;
    const learning = profileService(profile, "english-learning");
    if (forRestart && learning) {
      const state = learning.getState();
      this.#learningTargetToRestore = { enabled: state.enabled, sessionId: state.targetSessionId };
    }
    await learning?.dispose();
    await profile.shutdown();
    if (forRestart) this.#rendererStream.clearTransient();
    else this.#rendererStream.dispose();
    if (this.#profile === profile) {
      this.#profile = undefined;
      this.#artifacts = undefined;
      this.#browserReady = false;
      this.#browserSocketPath = undefined;
    }
  }

  #emit(event: Omit<RuntimeLiveEvent, "schemaVersion" | "runtimeInstanceId" | "liveSeq">): void {
    const profile = this.#profile;
    if (profile === undefined) return;
    const envelope = Object.freeze({
      event: Object.freeze({
        ...event,
        schemaVersion: 1 as const,
        runtimeInstanceId: profile.getState().runtimeInstanceId,
        liveSeq: ++this.#cursor,
      }),
      emittedAt: new Date().toISOString(),
    });
    for (const listener of this.#listeners) listener(envelope);
  }

  #emitToolProgress(update: {
    readonly sessionId: string;
    readonly agentRunId: string;
    readonly turnId: string;
    readonly stepId: string;
    readonly callId: string;
    readonly pluginId: string;
    readonly name: string;
    readonly message: string;
    readonly completed?: number;
    readonly total?: number;
  }): void {
    this.#rendererStream.progress(update);
    this.#emit({
      kind: "tool-progress",
      sessionId: update.sessionId,
      throughJournalSeq: 0,
      agentRunId: update.agentRunId,
      turnId: update.turnId,
      stepId: update.stepId,
      callId: update.callId,
      pluginId: update.pluginId,
      name: update.name,
      phase: "executing",
      message: update.message,
      current: update.completed ?? null,
      total: update.total ?? null,
    });
  }

  #emitDurableChanged(sessionId: string, throughJournalSeq: number, message: string): void {
    this.#emit({ kind: "runtime-live", sessionId, throughJournalSeq, message });
  }

  #emitRuntimeLive(update: import("@actspace/runtime").AgentLoopLiveEvent): void {
    if (update.kind === "run-state" && ["completed", "failed", "aborted", "step-limit"].includes(update.message)) {
      void this.options.browser?.endTurn?.(update.sessionId, update.turnId).catch((error: unknown) => this.options.log?.("browser turn cleanup failed", { error: String(error) }));
    }
    if (update.workspaceRoot) this.#streamWorkspaces.set(update.sessionId, update.workspaceRoot);
    this.#subagentActivity.accept(update);
    const liveRevision = this.#liveOutput.accept(update);
    // 正文 / 思考增量带上 revision，界面恢复运行时据此丢掉底稿里已有的帧。
    this.#rendererStream.accept(liveRevision !== null && (update.kind === "assistant-delta" || update.kind === "reasoning-delta") ? { ...update, liveRevision } : update);
    if (update.kind === "run-state" && ["completed", "failed", "aborted", "step-limit"].includes(update.message)) {
      this.#streamWorkspaces.delete(update.sessionId);
      this.#liveOutput.clear(update.sessionId, update.agentRunId);
    }
    // Delta text travels only on the renderer stream (the Journal records the settled message); a live envelope copy has no reader.
    if (update.kind === "run-state") this.#emit({ ...update, throughJournalSeq: 0 });
  }

  async #boot(): Promise<void> {
    try {
      const module = await (this.options.loadModule ?? loadRuntimeModule)();
      // The launcher picks the level (pending → approved → last-good → builtin); a level whose Host does not start is recorded and the next one tried.
      const launched = await module.launchWithFallback({
        dataRoot: this.options.roots.dataRoot,
        customDisabled: this.options.customPluginsDisabled === true,
        boot: (launch) => this.#bootLevel(module, launch),
        started: ({ booted }) => module.deliverRestartNotices(booted.profile),
        onError: (error) => this.options.log?.("plugin launch bookkeeping failed", { error: error instanceof Error ? error.message : String(error) }),
      });
      const { booted, browserAvailable } = launched.value;
      this.#launch = { level: launched.level, fallbacks: launched.fallbacks.map((item) => ({ at: item.at, ...(item.commit ? { commit: item.commit } : {}), message: item.failure.message, ...(item.failure.pluginId ? { pluginId: item.failure.pluginId } : {}) })) };
      if (launched.fallbacks.length > 0) this.options.log?.("runtime v2 fell back", { level: launched.level, fallbacks: this.#launch.fallbacks });
      this.#profile = booted.profile;
      this.#installSessionRelease(booted.profile);
      this.#learningTargetToRestore = undefined;
      this.#bindLearningNotifications();
      this.#bindEvolutionNotifications();
      // 页面在 Host 启动前读到的是「Harness 还没有启动」：启动好以后通知一次，让它重新读。
      this.#notifyEvolution({ kind: "run" });
      // 名册、Space 列表等推送订阅的是上一个 Host 的服务：换成新的，并让页面重读。
      this.#notifyLifecycle("ready");
      this.#browserReady = booted.browserReady && browserAvailable;
      this.#browserSocketPath = booted.browserReady ? this.options.browser?.socketPath : undefined;
      this.options.browser?.setRuntimeReady?.(this.#browserReady);
      // Startup only waits for registered workspaces. Discovery never grants
      // tool authority: Agent factories resolve workspace from their own Session.
      await readWorkspaceRegistry(this.workspaceRegistryOptions());
      const controller = new AbortController();
      const discoveryApp = this.requireApp();
      const task = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
        if (controller.signal.aborted) return;
        await readSessionWorkspaceFacts(discoveryApp, sessionId => this.options.log?.("Skipped unreadable Session workspace facts", { sessionId }), {
          signal: controller.signal,
          onSession: async session => { if (!controller.signal.aborted) await readWorkspaceRegistry({ ...this.workspaceRegistryOptions(), sessions: [session] }); },
        });
      }).catch(error => { if (!controller.signal.aborted) this.options.log?.("Workspace discovery failed", { error: String(error) }); });
      this.#workspaceDiscovery = { controller, task };
      this.#stopSessionRevisions = this.requireApp().subscribeSessionProjection(update => {
        if (update.event.type === "assistant/message") {
          const messageId = (update.event.data as { messageId?: unknown } | null)?.messageId;
          if (typeof messageId === "string") this.#liveOutput.settle(update.sessionId, messageId);
        }
        this.#emit({ kind: "journal-update", sessionId: update.sessionId, throughJournalSeq: update.throughJournalSeq, update, ...(update.event.type === "session/title-set" ? { message: "session-title-updated" } : {}) });
      });
      this.#stopTaskRevisions = booted.profile.context.on?.("agent/tasks-updated", (snapshot: import("@actspace/shared/runtime-v2").TaskSnapshot) => {
        try { this.#emitDurableChanged(snapshot.sessionId, snapshot.revision, "task-queue-updated"); }
        catch (error) { this.options.log?.("Task notification observer failed", { error: String(error) }); }
      }) as (() => void) | undefined;
      this.#artifacts = booted.artifacts;
      this.#bootError = null;
      this.options.log?.("runtime v2 ready", {
        runtimeInstanceId: booted.profile.getState().runtimeInstanceId,
        browserReady: booted.browserReady,
        sessionRoot: booted.sessionRoot,
      });
    } catch (error) {
      if (this.#profile !== undefined) await this.dispose(true).catch((cleanupError: unknown) => {
        this.options.log?.("runtime v2 boot cleanup failed", { error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError) });
      });
      this.#bootError = error instanceof Error ? error.message : String(error);
      this.options.log?.("runtime v2 boot failed", { error: this.#bootError });
      throw error;
    }
  }

  /**
   * One Host start at the launcher's level, including the first calls into what it loaded (restoring the learning
   * Session, asking for the browser): a failure there is this level's failure, so the launcher records it and tries the
   * next level before it counts the level as working. `bootProfileRuntime` cleans up after itself when it throws; a
   * failure after it is cleaned up here.
   */
  async #bootLevel(module: RuntimeModule, launch: import("@actspace/runtime").LaunchAttempt) {
    const booted = await this.#bootDesktop(module, launch);
    try {
      const app = profileService(booted.profile, "desktop.app");
      if (app === undefined) throw new Error("Desktop application service is not ready.");
      const learningTarget = this.#learningTargetToRestore;
      if (learningTarget?.enabled && learningTarget.sessionId) {
        const learning = profileService(booted.profile, "english-learning");
        if (!learning) throw new Error("英语辅助学习尚未就绪。");
        await app.resumeMainSession(learningTarget.sessionId);
        await learning.enableSession(learningTarget.sessionId);
      }
      let browserAvailable = false;
      try {
        browserAvailable = booted.browserReady && await app.browserAvailable();
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "RECOVERY_BLOCKED" && code !== "DURABILITY_BLOCKED" && code !== "STORE_LOCKED") throw error;
        this.options.log?.("Harness blocked; Host maintenance remains available", { code });
      }
      return { booted, browserAvailable };
    } catch (error) {
      await booted.profile.shutdown().catch((cleanupError: unknown) => {
        this.options.log?.("runtime v2 level cleanup failed", { error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError) });
      });
      throw error;
    }
  }

  #bootDesktop(module: RuntimeModule, launch: import("@actspace/runtime").LaunchAttempt) {
    return bootDesktopRuntime({
      module,
      roots: this.options.roots,
      models: this.options.models,
      approvals: this.options.approvals,
      ...(this.options.subscriptionSecrets === undefined ? {} : { subscriptionSecrets: this.options.subscriptionSecrets }),
      browser: this.options.browser,
      disabledPlugins: this.options.disabledPlugins,
      pluginConfig: this.options.pluginConfig,
      nonoPath: this.options.nonoPath,
      python: this.options.python,
      disabledSkillIds: this.options.disabledSkillIds,
      chatCompactionTriggerRatio: this.options.chatCompactionTriggerRatio ?? (() => 0.8),
      ...(this.options.remoteHand === undefined ? {} : { remoteHand: this.options.remoteHand }),
      ...(this.options.serverAgents === undefined ? {} : { serverAgents: this.options.serverAgents }),
      speech: this.options.speech,
      invocationId: randomUUID(),
      onToolProgress: (update) => this.#emitToolProgress(update),
      onRuntimeLive: (update) => this.#emitRuntimeLive(update),
      launch,
    });
  }

  private workspaceRegistryOptions() {
    const roots = this.options.roots;
    return { dataRoot: roots.dataRoot, defaultWorkspaceRoot: roots.defaultWorkspaceRoot, fallbackWorkspaceRoot: roots.workspaceRoot };
  }

  private requireProfile(): BootedRuntimeProfile {
    if (this.#profile === undefined) throw new Error(this.#bootError ?? "Runtime v2 is not ready.");
    return this.#profile;
  }

  private requireApp(): DesktopAppServiceContract {
    const app = profileService(this.requireProfile(), "desktop.app");
    if (app === undefined) throw new Error(this.#bootError ?? "Desktop application service is not ready.");
    return app;
  }
}

function findArtifactRef(value: unknown, artifactId: string): { readonly mimeType: string } | null {
  if (Array.isArray(value)) {
    for (const item of value) { const match = findArtifactRef(item, artifactId); if (match !== null) return match; }
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.artifactId === artifactId && typeof record.mediaType === "string") return { mimeType: record.mediaType };
  for (const child of Object.values(record)) { const match = findArtifactRef(child, artifactId); if (match !== null) return match; }
  return null;
}

function findHistoricalArtifactRef(events: readonly SessionEventEnvelopeV1[], artifactId: string): { readonly mimeType: string } | null {
  for (const event of events) {
    if (event.surface?.kind !== "append") continue;
    const match = findArtifactRef(surfaceNode(event)?.content, artifactId);
    if (match !== null) return match;
  }
  return null;
}


const CHAT_TEXT_BYTE_LIMIT = 1024 * 1024;
const CHAT_TEXT_TOTAL_CHARACTER_LIMIT = 256_000;
const CHAT_IMAGE_BYTE_LIMIT = 20 * 1024 * 1024;

export type PreparedChatAttachment = {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly name: string;
  readonly textContent?: string;
};

export class ChatAttachmentValidationError extends Error {
  constructor(
    readonly issue: ChatAttachmentIssue,
    readonly attachmentIndex?: number,
    readonly textCharacterCounts?: readonly number[],
  ) {
    super(formatChatAttachmentIssue(issue));
    this.name = "ChatAttachmentValidationError";
  }
}

export async function prepareChatAttachments(paths: readonly string[]): Promise<readonly PreparedChatAttachment[]> {
  const prepared: PreparedChatAttachment[] = [];
  for (const [index, path] of paths.entries()) {
    try {
      prepared.push(await prepareChatAttachment(path));
    } catch (error) {
      if (error instanceof ChatAttachmentValidationError) throw new ChatAttachmentValidationError(error.issue, index);
      throw error;
    }
  }
  const decodedCharacters = prepared.reduce((total, attachment) => total + (attachment.textContent?.length ?? 0), 0);
  if (decodedCharacters > CHAT_TEXT_TOTAL_CHARACTER_LIMIT) {
    throw new ChatAttachmentValidationError({ code: "total_text_too_large", limit: CHAT_TEXT_TOTAL_CHARACTER_LIMIT }, undefined, prepared.map((item) => item.textContent?.length ?? 0));
  }
  return Object.freeze(prepared);
}

async function prepareChatAttachment(path: string): Promise<PreparedChatAttachment> {
  const fail = (code: ChatAttachmentIssue["code"], limit?: number): never => {
    throw new ChatAttachmentValidationError({ code, fileName: basename(path).slice(0, 240), ...(limit === undefined ? {} : { limit }) });
  };
  const extension = extname(path).toLowerCase();
  const mediaType = chatAttachmentMediaType(extension);
  const isImage = mediaType?.startsWith("image/") ?? false;
  const byteLimit = isImage ? CHAT_IMAGE_BYTE_LIMIT : CHAT_TEXT_BYTE_LIMIT;
  const bytes = await readAttachmentBytes(path, (metadata) => {
    if (!metadata.isFile()) fail("not_file");
    if (mediaType === undefined) fail("unsupported_format");
    if (metadata.size > byteLimit) fail(isImage ? "image_too_large" : "text_too_large", byteLimit);
  }).catch((error: unknown) => {
    if (error instanceof ChatAttachmentValidationError) throw error;
    // Windows 打开目录直接报 EISDIR，没有机会走到 isFile() 检查。
    return fail((error as NodeJS.ErrnoException).code === "EISDIR" ? "not_file" : "unreadable");
  });
  if (mediaType === undefined) return fail("unsupported_format");
  if (bytes.byteLength > byteLimit) fail(isImage ? "image_too_large" : "text_too_large", byteLimit);
  if (isImage) return Object.freeze({ bytes, mediaType, name: basename(path).slice(0, 240) });
  let textContent: string;
  try {
    textContent = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return fail("invalid_utf8");
  }
  if (textContent.includes("\0")) fail("binary_content");
  return Object.freeze({ bytes, mediaType, name: basename(path).slice(0, 240), textContent });
}

/** 先 open 再用同一句柄 stat 和读：`check` 否决的文件不会被读，检查与读取之间文件也不会被换掉。 */
async function readAttachmentBytes(path: string, check: (metadata: Stats) => void): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    check(await handle.stat());
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function chatAttachmentMediaType(extension: string): string | undefined {
  switch (extension) {
    case ".png": return "image/png";
    case ".jpg": case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".txt": return "text/plain";
    case ".md": case ".markdown": return "text/markdown";
    case ".json": return "application/json";
    case ".csv": return "text/csv";
    default: return undefined;
  }
}
