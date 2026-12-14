import { createHash } from "node:crypto";
import { applySessionGrantEvent } from "@actspace/session-projection";
import type { SessionHandle } from "@actspace/session-persistence";
import { isRuntimeJsonValue, type ApprovalDecision, type ApprovalRequest } from "@actspace/shared/runtime-v2";
import {
  HAND_DISCONNECT_GRACE_MS, HAND_EVALUATION_TTL_MS, type HandCallResponse, type HandReadOutputParams, type HandReadOutputResult,
  type HandCallParams, type HandCallResult, type HandCancelParams, type HandCancelResult, type HandEvaluateParams, type HandEvaluateResult,
  type HandResultParams, type HandResultResponse, type HandToolDescriptor, type HandToolsResult,
} from "@actspace/shared/host-protocol";
import {
  canonicalJson, redactToolValue, type NormalizedToolDefinition, type PreparedToolExecution, type ToolCallInput, type ToolExecutionResult, type ToolJournalPort, type ToolPreparedEnvironment, type ToolRuntimeContract,
} from "@actspace/tool-runtime";
import { deny, evaluateAction, ticket, validateDecision, type Ceiling, type Ticket } from "./evaluation.js";
import { outputId, readOutput, type ReadRange } from "./output.js";
import { HandJournal, resultData } from "./journal.js";
import { clampPermissionMode, type HandHostPort } from "./port.js";

/** 一次取到的主 Harness：用完要 `release`。手服务只在一次调用的时间里持有它，不挡着 Harness 换代。 */
export type HandHarness = {
  readonly tools: ToolRuntimeContract;
  readonly sandbox: { status(purpose: "tool", tool?: "bash" | "pwsh"): Promise<{ readonly available: boolean }> } | undefined;
  readonly writableRoots: { has(canonicalPath: string, access: "read" | "write" | "delete", sessionId?: string): boolean } | undefined;
  readonly readableFiles: { has(canonicalPath: string): boolean } | undefined;
  release(): Promise<void>;
};

/** 手会话用到的会话运行时的一小部分。 */
export type HandSessions = {
  getOpen(sessionId: string): SessionHandle | undefined;
  resume(sessionId: string): Promise<SessionHandle>;
  create(sessionId: string, cwd?: string): Promise<SessionHandle>;
  addPin?(pin: (sessionId: string) => boolean): () => void;
};

export type HandServiceDeps = {
  readonly port: HandHostPort;
  readonly sessions: HandSessions;
  readonly acquire: () => Promise<HandHarness>;
};

const SESSION_GRANTS = Symbol.for("actspace.session-grants");
const HAND_SESSION_PATTERN = /^hand_[0-9a-f]{32}$/u;
const MAX_RECORDS = 2000;
const CATALOG_DEBOUNCE_MS = 200;

const MAX_PENDING_PER_SESSION = 2000;
const MAX_PENDING_PER_PAIRING = 2000;
const MAX_PENDING = 4000;
type Pending = { readonly handId: string; readonly deviceId: string; ticket?: Ticket };

function decrement(counts: Map<string, number>, id: string): void {
  const remaining = counts.get(id)! - 1;
  if (remaining) counts.set(id, remaining);
  else counts.delete(id);
}
type CallRecord = {
  readonly key: string;
  readonly deviceId: string;
  readonly handSessionId: string;
  readonly callId: string;
  readonly controller: AbortController;
  readonly promise: Promise<HandCallResponse>;
  readonly settle: (result: HandCallResponse) => void;
  prepared?: PreparedToolExecution;
  outputId?: string;
  result?: HandCallResult;
};

/** One admission path for both preview and execution. No Harness lease survives a user decision. */
export class HandService {
  readonly #evaluations = new Map<string, Pending>();
  readonly #pendingCounts = new Map<string, number>();
  readonly #pendingByPairing = new Map<string, number>();
  readonly #records = new Map<string, CallRecord>();
  readonly #journals = new WeakMap<SessionHandle, HandJournal>();
  readonly #opening = new Map<string, Promise<SessionHandle>>();
  readonly #listeners = new Set<(digest: string) => void>();
  readonly #graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #unpin: (() => void) | undefined;
  #watching: { readonly registry: unknown; readonly stop: () => void } | undefined;
  #announcedDigest: string | undefined;
  #readerSawChange = false;
  #catalogRevision = 0;
  #debounce: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(private readonly deps: HandServiceDeps) {
    this.#unpin = deps.sessions.addPin?.(id => this.isHandSession(id) && this.#hasRunning(id));
  }

  isHandSession(sessionId: string): boolean { return HAND_SESSION_PATTERN.test(sessionId); }

  /** 同一代配对中的一条调用方会话对应一个手会话。 */
  handSessionId(deviceId: string, sessionId: string): string {
    return `hand_${createHash("sha256").update(JSON.stringify([deviceId, sessionId])).digest("hex").slice(0, 32)}`;
  }

  tools(): Promise<HandToolsResult> { return this.#readTools(); }

  async #readTools(recheck?: number): Promise<HandToolsResult> {
    const harness = await this.deps.acquire();
    try {
      if (recheck === undefined || recheck === this.#catalogRevision) this.#watch(harness);
      const result = await this.#describe(harness);
      if (recheck === undefined) {
        // Mark a reader's snapshot before release can yield to the final A notification.
        // An internal recheck never hands its intermediate snapshot to a reader.
        this.#announcedDigest ??= result.digest;
        this.#readerSawChange ||= result.digest !== this.#announcedDigest;
      }
      return result;
    } finally { await harness.release(); }
  }

  async evaluate(deviceId: string, params: HandEvaluateParams, ceiling?: Ceiling): Promise<HandEvaluateResult> {
    const key = recordKey(deviceId, params.sessionId, params.callId);
    if (this.#records.has(key)) return deny("HAND_DUPLICATE", "Call already submitted. Use hand.result.");
    const handId = this.handSessionId(deviceId, params.sessionId);
    const slot = this.#reserve(key, handId, deviceId);
    if (!slot) return deny("HAND_BUSY", "Too many pending evaluations. Finish or cancel an outstanding call.");
    let harness: HandHarness | undefined;
    try {
      harness = await this.deps.acquire();
      const definition = this.#definition(harness, params.toolName);
      if (!definition) return this.#unavailable(harness, params.toolName);
      const session = await this.#session(handId);
      const scope = this.#scope(harness, handId);
      let prepared: PreparedToolExecution | undefined;
      try {
        const journal: ToolJournalPort = {
          recordDispatch: async () => undefined, checkpointBeforeBody: async () => undefined, commitResult: async () => undefined,
        };
        const input: ToolCallInput = {
          callId: params.callId, name: params.toolName, arguments: params.arguments, sessionId: handId,
          agentId: scope.agentId, agentRunId: "hand-evaluate", turnId: "hand-evaluate", stepId: "hand-evaluate",
        };
        let preview: ReturnType<typeof evaluateAction> | undefined;
        prepared = harness.tools.scheduler.prepareBatch([input], {
          ...this.#environment(harness, session, handId, params.permissionMode, journal, scope, ceiling),
          confirmAdmission: this.#admission(harness, session, deviceId, params, definition, ceiling, async value => {
            preview = value;
            return false;
          }),
        })[0]!;
        const stage = await prepared.stage();
        if (this.#evaluations.get(key) !== slot) return deny("HAND_STALE", "Evaluation superseded.");
        if (preview) {
          slot.ticket = ticket(preview);
          return preview;
        }
        if (stage.kind !== "terminal") throw new Error("Admission preview missing.");
        return deny(stage.result.failure?.code ?? "POLICY_DENIED", stage.result.failure?.message ?? stage.result.summary);
      } finally {
        await prepared?.dispose().catch(() => undefined);
        scope.dispose();
      }
    } finally {
      if (!slot.ticket && this.#evaluations.get(key) === slot) this.#release(key);
      await harness?.release();
    }
  }

  #reserve(key: string, handId: string, deviceId: string): Pending | undefined {
    const slot: Pending = { handId, deviceId };
    if (!this.#evaluations.has(key)) {
      const full = () => this.#evaluations.size >= MAX_PENDING ||
        (this.#pendingByPairing.get(deviceId) ?? 0) >= MAX_PENDING_PER_PAIRING ||
        (this.#pendingCounts.get(handId) ?? 0) >= MAX_PENDING_PER_SESSION;
      if (full()) {
        // Bounded by MAX_PENDING. A slot without a ticket is still being evaluated or rechecked.
        const now = Date.now();
        for (const [id, pending] of this.#evaluations) {
          const issued = pending.ticket;
          if (!issued) continue;
          // askedAt arrives only with hand.call. A human may be asked just before the number
          // expires, so retain its identity for the full answer window without extending validity.
          const reclaimAt = issued.expiresAt + (issued.decision === "ask" ? HAND_EVALUATION_TTL_MS : 0);
          if (reclaimAt <= now) this.#release(id);
        }
        if (full()) return;
      }
      this.#pendingCounts.set(handId, (this.#pendingCounts.get(handId) ?? 0) + 1);
      this.#pendingByPairing.set(deviceId, (this.#pendingByPairing.get(deviceId) ?? 0) + 1);
    }
    this.#evaluations.set(key, slot);
    return slot;
  }

  #release(key: string): boolean {
    const slot = this.#evaluations.get(key);
    if (!slot) return false;
    this.#evaluations.delete(key);
    decrement(this.#pendingCounts, slot.handId);
    decrement(this.#pendingByPairing, slot.deviceId);
    return true;
  }

  /** Consume the latest ticket synchronously, before any I/O or competing dispatch. */
  call(deviceId: string, params: HandCallParams, ceiling?: Ceiling): Promise<HandCallResponse> {
    const key = recordKey(deviceId, params.sessionId, params.callId);
    const existing = this.#records.get(key);
    if (existing !== undefined) return existing.promise;
    const slot = this.#evaluations.get(key);
    const issued = slot?.ticket;
    const error = validateDecision(params, issued);
    if (!issued || error) return Promise.resolve({ recheck: error ?? deny("HAND_STALE", "Missing evaluation.") });
    // Reserve this slot through admission, so a replacement ticket cannot exceed the limit.
    delete slot.ticket;
    const handId = slot.handId;
    let settle!: (result: HandCallResponse) => void;
    const promise = new Promise<HandCallResponse>(resolve => { settle = resolve; });
    const record: CallRecord = { key, deviceId, handSessionId: handId, callId: params.callId, controller: new AbortController(), promise, settle: result => {
      if (record.result !== undefined || this.#records.get(key) !== record) return;
      if ("recheck" in result && result.recheck.decision !== "deny") slot.ticket = ticket(result.recheck);
      else this.#release(key);
      if ("recheck" in result) this.#records.delete(key);
      else record.result = result;
      settle(result);
    } };
    this.#records.set(key, record);
    this.#prune();
    void this.#execute(record, params, issued, ceiling);
    return promise;
  }

  async readOutput(deviceId: string, params: HandReadOutputParams, readRange: ReadRange): Promise<HandReadOutputResult> {
    const harness = await this.deps.acquire();
    try {
      return await readOutput(this.handSessionId(deviceId, params.sessionId), params, readRange, name => this.#allowed(harness).has(name));
    } finally { await harness.release(); }
  }

  async cancel(deviceId: string, params: HandCancelParams): Promise<HandCancelResult> {
    const key = recordKey(deviceId, params.sessionId, params.callId);
    const record = this.#records.get(key);
    if (!record) return { cancelled: this.#release(key) };
    if (record.result !== undefined) return { cancelled: false };
    record.controller.abort("hand-cancelled");
    return { cancelled: true };
  }

  async result(deviceId: string, params: HandResultParams, signal?: AbortSignal): Promise<HandResultResponse> {
    const record = this.#records.get(recordKey(deviceId, params.sessionId, params.callId));
    if (record === undefined) return { found: false };
    if (record.result !== undefined) return { found: true, result: record.result };
    const aborted = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => { reject(signal.reason); }, { once: true });
    });
    const response = await (signal === undefined ? record.promise : Promise.race([record.promise, aborted]));
    return "recheck" in response ? { found: false } : { found: true, result: response };
  }

  onToolsChanged(listener: (digest: string) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /** 设备重连：取消它的作废计时。 */
  deviceConnected(deviceId: string): void {
    const timer = this.#graceTimers.get(deviceId);
    if (timer !== undefined) clearTimeout(timer);
    this.#graceTimers.delete(deviceId);
  }

  /** 设备断线：执行中的调用继续跑；超过等待时间还没重连，就把它们作废成 `outcome-unknown`。 */
  deviceDisconnected(deviceId: string): void {
    if (this.#disposed || ![...this.#records.values()].some(record => record.deviceId === deviceId && record.result === undefined)) return;
    this.deviceConnected(deviceId);
    this.#graceTimers.set(deviceId, setTimeout(() => {
      this.#graceTimers.delete(deviceId);
      for (const record of this.#records.values()) if (record.deviceId === deviceId && record.result === undefined) this.#void(record);
    }, this.deps.port.disconnectGraceMs ?? HAND_DISCONNECT_GRACE_MS));
  }

  dispose(): void {
    this.#disposed = true;
    this.#evaluations.clear();
    this.#pendingCounts.clear();
    this.#pendingByPairing.clear();
    for (const timer of this.#graceTimers.values()) clearTimeout(timer);
    this.#graceTimers.clear();
    if (this.#debounce !== undefined) clearTimeout(this.#debounce);
    this.#watching?.stop();
    this.#watching = undefined;
    this.#unpin?.();
    this.#listeners.clear();
    for (const record of this.#records.values()) if (record.result === undefined) record.controller.abort("hand-disposed");
  }

  // ---- 内部 ----

  #hasRunning(handSessionId: string): boolean {
    for (const record of this.#records.values()) if (record.handSessionId === handSessionId && record.result === undefined) return true;
    return false;
  }

  /** 超过等待时间：先给桌面端一个「结果未知」，再通知 Tool Runtime 中止，它自己的结果会按同样的状态写进手会话的记录。 */
  #void(record: CallRecord): void {
    record.settle(failureResult(record, "outcome-unknown", "HAND_DISCONNECTED", "The desktop disconnected for more than 30 seconds; it is unknown whether the call finished."));
    if (record.prepared !== undefined) record.prepared.cancel("hand-disconnected", { outcomeUnknown: true });
    else record.controller.abort("hand-disconnected");
  }

  #prune(): void {
    if (this.#records.size <= MAX_RECORDS) return;
    for (const [key, record] of this.#records) {
      if (this.#records.size <= MAX_RECORDS) return;
      if (record.result !== undefined) this.#records.delete(key);
    }
  }

  #unavailable(harness: HandHarness, tool: string): HandEvaluateResult {
    return deny("TOOL_NOT_FOUND", `Tool ${tool} is not available. Available tools: ${[...this.#allowed(harness)].join(", ")}.`);
  }

  #admission(
    harness: HandHarness, session: SessionHandle, deviceId: string, params: HandEvaluateParams,
    definition: NormalizedToolDefinition, ceiling: Ceiling | undefined,
    confirm: (value: ReturnType<typeof evaluateAction>) => Promise<boolean>,
  ): NonNullable<ToolPreparedEnvironment["confirmAdmission"]> {
    const registration = harness.tools.registry.capture(params.toolName);
    const { workspaceRoot } = this.deps.port;
    const limit = ceiling?.() ?? this.deps.port.permissionCeiling;
    return async action => {
      const shell = params.toolName === "bash" || params.toolName === "pwsh" ? params.toolName : undefined;
      // A shell may have an available backend and still request an explicitly unconfined run.
      const sandbox = !(shell && action.resources.some(resource => resource.kind === "process" && resource.noSandbox === true))
        && await this.#sandboxAvailable(harness, shell);
      if (registration !== harness.tools.registry.capture(params.toolName) || definition !== registration.definition ||
          workspaceRoot !== this.deps.port.workspaceRoot || limit !== (ceiling?.() ?? this.deps.port.permissionCeiling)) {
        throw new Error("Tool or policy changed during admission.");
      }
      return confirm(evaluateAction(params, action, definition, {
        deviceId, registrationId: registration.registrationId, sandbox, workspaceRoot, ceiling: limit,
        localHostId: ceiling?.localHostId, remoteHostId: ceiling?.remoteHostId,
        grants: action.byGrant ? activeGrants(session).map(grant => grant.grantId).sort() : [],
        policy: registration.permission.grantAudience,
        capabilities: [...this.deps.port.toolEnvironment.hostCapabilities].sort(),
      }));
    };
  }

  async #execute(record: CallRecord, params: HandCallParams, issued: Ticket, ceiling?: Ceiling): Promise<void> {
    let harness: HandHarness | undefined;
    let prepared: PreparedToolExecution | undefined;
    let scope: { dispose(): void } | undefined;
    let journal: HandJournal | undefined;
    let called: { readonly pluginId: string; readonly name: string } | undefined;
    try {
      harness = await this.deps.acquire();
      const definition = this.#definition(harness, params.toolName);
      if (definition === undefined) {
        record.settle({ recheck: this.#unavailable(harness, params.toolName) });
        return;
      }
      const session = await this.#session(record.handSessionId);
      // Concurrent admissions on one session share one ordered journal, including while a preview is invalidated.
      const writer = this.#journals.get(session) ?? new HandJournal();
      this.#journals.set(session, writer);
      journal = writer;
      const agentRunId = params.agentRunId ?? `hand-run-${params.turnId}`;
      let renewed: HandEvaluateResult | undefined;
      let mayApprove = false;
      const broker = {
        requestApproval: async (request: ApprovalRequest): Promise<ApprovalDecision> => {
          const decidedAt = new Date().toISOString();
          if (!mayApprove || request.callId !== params.callId || request.toolName !== params.toolName) {
            return { requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt };
          }
          mayApprove = false;
          if (!params.sessionGrant) return { requestId: request.requestId, kind: "once", decidedAt };
          const grant = request.grantSuggestions[issued.suggestionIds.indexOf(params.sessionGrant.suggestionId)];
          return grant ? { requestId: request.requestId, kind: "session", suggestionId: grant.suggestionId, decidedAt }
            : { requestId: request.requestId, kind: "deny", code: "invalid-decision", decidedAt };
        },
      };
      const scoped = this.#scope(harness, record.handSessionId);
      scope = scoped;
      const input: ToolCallInput = { callId: params.callId, name: params.toolName, arguments: params.arguments, sessionId: record.handSessionId, agentId: scoped.agentId, agentRunId, turnId: params.turnId, stepId: params.stepId, signal: record.controller.signal };
      const environment = this.#environment(harness, session, record.handSessionId, params.permissionMode, writer.portFor(params.callId), scoped, ceiling);
      const registry = harness.tools.registry;
      const registration = registry.capture(params.toolName);
      const audience = canonicalJson(registration.permission.grantAudience ?? null);
      prepared = harness.tools.scheduler.prepareBatch([input], {
        ...environment, approvalBroker: broker,
        // The write checkpoint can yield. Refuse even a same-name replacement at the final body guard.
        isToolAllowedNow: name => environment.isToolAllowedNow?.(name) === true &&
          registration === registry.capture(name) && audience === canonicalJson(registration.permission.grantAudience ?? null),
        createArtifact: async input => {
          const saved = await environment.createArtifact(input);
          if (input.owner.purpose === "full-output") record.outputId = outputId(saved.artifactId, record.callId);
          return saved;
        },
        confirmAdmission: this.#admission(harness, session, record.deviceId, params, definition, ceiling, async value => {
          if (record.result || record.controller.signal.aborted) return false;
          if (issued.digest !== value.digest || issued.expiresAt <= Date.now()) {
            renewed = value;
            return false;
          }
          this.#release(record.key);
          await writer.begin(session, { turnId: params.turnId, stepId: params.stepId, agentRunId }, {
            callId: params.callId, pluginId: definition.pluginId, name: definition.name,
            args: redactToolValue(value.arguments, definition.sensitiveArgumentPaths),
          });
          called = { pluginId: definition.pluginId, name: definition.name };
          mayApprove = value.decision === "ask";
          return true;
        }),
      })[0]!;
      record.prepared = prepared;
      const result = await prepared.execute();
      if (renewed && !record.controller.signal.aborted) record.settle({ recheck: renewed });
      else if (!called && !record.controller.signal.aborted) {
        record.settle({ recheck: deny(result.failure?.code ?? "POLICY_DENIED", result.failure?.message ?? result.summary) });
      } else record.settle(toHandResult(record, result));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 日志里这次调用已经有 `tool/call`，要补一条结果，否则这一步关不上。
      if (called !== undefined && journal !== undefined) await journal.settle(params.callId, resultData({ ...failedExecution(params, called, message), registrationId: "hand", definitionVersion: 1, definitionDigest: "hand", finalizerFailures: [], dispatched: false })).catch(() => undefined);
      record.settle(failureResult(record, record.controller.signal.aborted ? "aborted" : "failed", "HAND_CALL_FAILED", message));
    } finally {
      delete record.prepared;
      await prepared?.dispose().catch(() => undefined);
      scope?.dispose();
      await harness?.release().catch(() => undefined);
    }
  }

  #definition(harness: HandHarness, name: string): NormalizedToolDefinition | undefined {
    if (this.deps.port.excludedTools.includes(name)) return undefined;
    return harness.tools.registry.listDefinitions().find(definition => definition.name === name);
  }

  #allowed(harness: HandHarness): ReadonlySet<string> {
    const excluded = new Set(this.deps.port.excludedTools);
    return new Set(harness.tools.registry.listDefinitions().map(definition => definition.name).filter(name => !excluded.has(name)));
  }

  /** 手会话的 Agent 作用域：允许的就是对外交出去的那些工具。 */
  #scope(harness: HandHarness, handSessionId: string): { readonly agentId: string; readonly token: object; dispose(): void } {
    const agentId = `hand:${handSessionId}`;
    const binding = harness.tools.bindAgentScope(handSessionId, agentId, () => this.#allowed(harness));
    return { agentId, token: binding.token, dispose: binding.dispose };
  }

  #environment(harness: HandHarness, session: SessionHandle, handSessionId: string, requested: HandCallParams["permissionMode"], journal: ToolJournalPort, scope: { readonly token: object }, ceiling?: Ceiling): ToolPreparedEnvironment {
    const { autoReview: _autoReview, approvalBroker: _broker, ...base } = this.deps.port.toolEnvironment;
    const limit = ceiling?.() ?? this.deps.port.permissionCeiling;
    const mode = clampPermissionMode(requested, limit);
    const { workspaceRoot } = this.deps.port;
    return {
      ...base,
      workspaceRoot,
      // 先压后交：`bash` 看到「完全访问」会直接在沙箱外跑。
      permissionMode: mode,
      sessionGrants: () => activeGrants(session),
      sessionGrantCapability: true,
      allowedToolNames: this.#allowed(harness),
      isToolAllowedNow: name => {
        try {
          return workspaceRoot === this.deps.port.workspaceRoot && (ceiling?.() ?? this.deps.port.permissionCeiling) === limit && this.#allowed(harness).has(name);
        } catch { return false; }
      },
      agentScopeToken: scope.token,
      isHostReadablePath: canonicalPath => harness.readableFiles?.has(canonicalPath) === true,
      isHostWritablePath: (canonicalPath, access) => harness.writableRoots?.has(canonicalPath, access, handSessionId) === true,
      journal,
    };
  }

  /** 同一个手会话同时来几个调用时，只开（或建）一次。 */
  #session(handSessionId: string): Promise<SessionHandle> {
    const sessions = this.deps.sessions;
    const open = sessions.getOpen(handSessionId);
    if (open !== undefined) return Promise.resolve(open);
    const pending = this.#opening.get(handSessionId);
    if (pending !== undefined) return pending;
    const opening = (async () => {
      try { return await sessions.resume(handSessionId); }
      catch (resumeError) {
        try { return await sessions.create(handSessionId, this.deps.port.workspaceRoot); }
        catch (createError) { throw new AggregateError([resumeError, createError], `Hand session ${handSessionId} could neither be opened nor created.`); }
      }
    })().finally(() => { this.#opening.delete(handSessionId); });
    this.#opening.set(handSessionId, opening);
    return opening;
  }

  async #sandboxAvailable(harness: HandHarness, tool?: "bash" | "pwsh"): Promise<boolean> {
    try { return (await harness.sandbox?.status("tool", tool))?.available === true; } catch { return false; }
  }

  async #describe(harness: HandHarness): Promise<HandToolsResult> {
    const sandbox = await this.#sandboxAvailable(harness);
    const excluded = new Set(this.deps.port.excludedTools);
    const tools = harness.tools.registry.listDefinitions().filter(definition => !excluded.has(definition.name)).map(descriptor);
    const workspaceRoot = this.deps.port.workspaceRoot;
    const digest = createHash("sha256").update(canonicalJson({ tools, sandbox, workspaceRoot })).digest("hex");
    return { digest, sandbox, workspaceRoot, tools };
  }

  /** 盯着当前主 Harness 的工具注册表，清单摘要变了就通知订阅服务。 */
  #watch(harness: HandHarness): void {
    const registry = harness.tools.registry;
    if (this.#watching?.registry === registry || this.#disposed) return;
    this.#watching?.stop();
    const stop = registry.onChange(() => this.#scheduleRecheck(++this.#catalogRevision, CATALOG_DEBOUNCE_MS));
    this.#watching = { registry, stop };
  }

  #scheduleRecheck(revision: number, delay: number): void {
    if (this.#disposed || revision !== this.#catalogRevision) return;
    if (this.#debounce !== undefined) clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => {
      this.#debounce = undefined;
      void this.#recheck(revision, delay);
    }, delay);
    // Deliver the original notification even if a subscriber is the only waiter.
    if (delay > CATALOG_DEBOUNCE_MS) this.#debounce.unref();
  }

  async #recheck(revision: number, delay: number): Promise<void> {
    let digest: string;
    try { digest = (await this.#readTools(revision)).digest; }
    catch {
      this.#scheduleRecheck(revision, Math.min(delay * 2, 30_000));
      return;
    }
    // Another change may already have been announced during acquire, snapshot or release.
    if (this.#disposed || revision !== this.#catalogRevision) return;
    if (digest === this.#announcedDigest && !this.#readerSawChange) return;
    this.#announcedDigest = digest;
    this.#readerSawChange = false;
    for (const listener of [...this.#listeners]) {
      try { listener(digest); } catch { /* 监听者出错不影响别人 */ }
    }
  }
}

function recordKey(deviceId: string, sessionId: string, callId: string): string { return JSON.stringify([deviceId, sessionId, callId]); }

function descriptor(definition: NormalizedToolDefinition): HandToolDescriptor {
  if (!isRuntimeJsonValue(definition.inputSchema)) throw new Error("Invalid hand tool input schema");
  return {
    name: definition.name, pluginId: definition.pluginId, description: definition.description, inputSchema: definition.inputSchema,
    effects: definition.effects, modes: definition.modes, concurrency: definition.concurrency, sensitiveArgumentPaths: definition.sensitiveArgumentPaths,
  };
}

function activeGrants(session: SessionHandle) {
  return session.journal.project(SESSION_GRANTS, () => [], applySessionGrantEvent).flatMap(item => item.grant && item.revokedAt === null ? [item.grant] : []);
}

function toHandResult(record: CallRecord, result: ToolExecutionResult): HandCallResult {
  return {
    ...(record.outputId ? { outputId: record.outputId } : {}),
    callId: record.callId, handSessionId: record.handSessionId, status: result.status, summary: result.summary,
    modelOutput: result.modelOutput, detail: result.detail, artifacts: result.artifacts,
    failure: result.failure == null ? null : { code: result.failure.code, message: result.failure.message, retryable: result.failure.retryable, ...(result.failure.fieldPath === undefined ? {} : { fieldPath: result.failure.fieldPath }) },
    renderer: result.renderer ?? null,
    ...(result.approvalMode === undefined ? {} : { approvalMode: result.approvalMode }),
    ...(result.approvalReason === undefined ? {} : { approvalReason: result.approvalReason }),
  };
}

function failureResult(record: Pick<CallRecord, "callId" | "handSessionId">, status: HandCallResult["status"], code: string, message: string): HandCallResult {
  return { callId: record.callId, handSessionId: record.handSessionId, status, summary: message, modelOutput: [{ type: "text", text: message }], detail: [], artifacts: [], failure: { code, message, retryable: false }, renderer: null };
}

function failedExecution(params: HandCallParams, called: { readonly pluginId: string; readonly name: string }, message: string): Omit<ToolExecutionResult, "registrationId" | "definitionVersion" | "definitionDigest" | "finalizerFailures" | "dispatched"> {
  return { callId: params.callId, pluginId: called.pluginId, name: called.name, status: "failed", summary: message, modelOutput: [{ type: "text", text: message }], detail: [], artifacts: [], failure: { code: "HAND_CALL_FAILED", message, retryable: false, phase: "prepare" } };
}

