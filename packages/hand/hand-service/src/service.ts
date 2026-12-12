import { createHash } from "node:crypto";
import { applySessionGrantEvent } from "@actspace/session-projection";
import type { SessionHandle } from "@actspace/session-persistence";
import { isRuntimeJsonValue, type ApprovalDecision, type ApprovalRequest } from "@actspace/shared/runtime-v2";
import {
  HAND_DISCONNECT_GRACE_MS,
  type HandCallParams, type HandCallResult, type HandCancelParams, type HandCancelResult, type HandEvaluateParams, type HandEvaluateResult,
  type HandResultParams, type HandResultResponse, type HandToolDescriptor, type HandToolsResult,
} from "@actspace/shared/host-protocol";
import {
  canonicalJson, type NormalizedToolDefinition, type PreparedToolExecution, type ToolCallInput, type ToolExecutionResult, type ToolJournalPort, type ToolPreparedEnvironment, type ToolRuntimeContract,
} from "@actspace/tool-runtime";
import { HandJournal, resultData } from "./journal.js";
import { clampPermissionMode, type HandHostPort } from "./port.js";

/** 一次取到的主 Harness：用完要 `release`。手服务只在一次调用的时间里持有它，不挡着 Harness 换代。 */
export type HandHarness = {
  readonly tools: ToolRuntimeContract;
  readonly sandbox: { status(purpose: "tool"): Promise<{ readonly available: boolean }> } | undefined;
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

type Ceiling = () => HandCallParams["permissionMode"];
type CallRecord = {
  readonly key: string;
  readonly deviceId: string;
  readonly handSessionId: string;
  readonly callId: string;
  readonly controller: AbortController;
  readonly promise: Promise<HandCallResult>;
  readonly settle: (result: HandCallResult) => void;
  prepared?: PreparedToolExecution;
  result?: HandCallResult;
};

/**
 * 手：把服务器 Harness 里的工具交给桌面端调用，不经过模型（设计 agent-core-seed-and-hand.md 第 7 节）。
 * 判断（`evaluate`）和执行（`call`）都走 Tool Runtime 自己的准入流程；手服务只在外面做三件事：
 * 把桌面会话的权限模式先压到服务器的上限、把桌面端的「已批准」当作审批结果、在手会话里写记录。
 */
export class HandService {
  readonly #records = new Map<string, CallRecord>();
  readonly #journals = new Map<string, HandJournal>();
  readonly #opening = new Map<string, Promise<SessionHandle>>();
  readonly #listeners = new Set<(digest: string) => void>();
  readonly #graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #unpin: (() => void) | undefined;
  #watching: { readonly registry: unknown; readonly stop: () => void } | undefined;
  #digest: string | undefined;
  #debounce: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(private readonly deps: HandServiceDeps) {
    this.#unpin = deps.sessions.addPin?.(id => this.isHandSession(id) && this.#hasRunning(id));
  }

  isHandSession(sessionId: string): boolean { return HAND_SESSION_PATTERN.test(sessionId); }

  /** 「设备 + 桌面会话」对应的手会话 id。 */
  handSessionId(deviceId: string, sessionId: string): string {
    return `hand_${createHash("sha256").update(`${deviceId}\0${sessionId}`).digest("hex").slice(0, 32)}`;
  }

  async tools(): Promise<HandToolsResult> {
    const harness = await this.deps.acquire();
    try {
      const result = await this.#describe(harness);
      this.#watch(harness);
      this.#digest = result.digest;
      return result;
    } finally { await harness.release(); }
  }

  async evaluate(deviceId: string, params: HandEvaluateParams, ceiling?: Ceiling): Promise<HandEvaluateResult> {
    const harness = await this.deps.acquire();
    try {
      const definition = this.#definition(harness, params.toolName);
      if (definition === undefined) return { decision: "deny", code: "TOOL_NOT_FOUND", message: `Tool ${params.toolName} is not available on this server.` };
      const handId = this.handSessionId(deviceId, params.sessionId);
      const session = await this.#session(handId);
      const asked: ApprovalRequest[] = [];
      const journal: ToolJournalPort = {
        recordDispatch: async () => undefined,
        checkpointBeforeBody: async () => undefined,
        recordPermission: async (type, data) => { if (type === "permission/asked") asked.push(data as ApprovalRequest); },
        commitResult: async () => undefined,
      };
      // 只判断，不执行：遇到要问的就记下请求并拒绝，Tool Runtime 到这里就停在「拒绝」上。
      const broker = { requestApproval: async (request: ApprovalRequest): Promise<ApprovalDecision> => ({ requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt: new Date().toISOString() }) };
      const scope = this.#scope(harness, handId);
      const prepared = harness.tools.scheduler.prepareBatch([{ callId: `evaluate-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name: params.toolName, arguments: params.arguments, sessionId: handId, agentId: scope.agentId, agentRunId: "hand-evaluate", turnId: "hand-evaluate", stepId: "hand-evaluate" }], this.#environment(harness, session, handId, params.permissionMode, broker, journal, scope, ceiling))[0]!;
      try {
        const stage = await prepared.stage();
        if (stage.kind === "body") return { decision: "allow" };
        const request = asked[0];
        if (request !== undefined) {
          return { decision: "ask", reasons: request.reasons, resources: request.resources, grantSuggestions: request.grantSuggestions, supportedLifetimes: request.supportedLifetimes, noSandbox: !(await this.#sandboxAvailable(harness)) };
        }
        return { decision: "deny", code: stage.result.failure?.code ?? "POLICY_DENIED", message: stage.result.failure?.message ?? stage.result.summary };
      } finally {
        await prepared.dispose().catch(() => undefined);
        scope.dispose();
      }
    } finally { await harness.release(); }
  }

  /** 同一个 `callId` 只执行一次：再发一次拿到的是同一次执行的结果。 */
  call(deviceId: string, params: HandCallParams, ceiling?: Ceiling): Promise<HandCallResult> {
    const key = recordKey(deviceId, params.sessionId, params.callId);
    const existing = this.#records.get(key);
    if (existing !== undefined) return existing.promise;
    const handId = this.handSessionId(deviceId, params.sessionId);
    let settle!: (result: HandCallResult) => void;
    const promise = new Promise<HandCallResult>(resolve => { settle = resolve; });
    const record: CallRecord = { key, deviceId, handSessionId: handId, callId: params.callId, controller: new AbortController(), promise, settle: result => {
      if (record.result !== undefined) return;
      record.result = result;
      settle(result);
    } };
    this.#records.set(key, record);
    this.#prune();
    void this.#execute(record, params, ceiling);
    return promise;
  }

  async cancel(deviceId: string, params: HandCancelParams): Promise<HandCancelResult> {
    const record = this.#records.get(recordKey(deviceId, params.sessionId, params.callId));
    if (record === undefined || record.result !== undefined) return { cancelled: false };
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
    return { found: true, result: await (signal === undefined ? record.promise : Promise.race([record.promise, aborted])) };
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

  async #execute(record: CallRecord, params: HandCallParams, ceiling?: Ceiling): Promise<void> {
    let harness: HandHarness | undefined;
    let prepared: PreparedToolExecution | undefined;
    let scope: { dispose(): void } | undefined;
    let journal: HandJournal | undefined;
    let called: { readonly pluginId: string; readonly name: string } | undefined;
    try {
      harness = await this.deps.acquire();
      const definition = this.#definition(harness, params.toolName);
      if (definition === undefined) {
        record.settle(failureResult(record, "failed", "TOOL_NOT_FOUND", `Tool ${params.toolName} is not available on this server.`));
        return;
      }
      const session = await this.#session(record.handSessionId);
      journal = this.#journals.get(record.handSessionId) ?? new HandJournal();
      this.#journals.set(record.handSessionId, journal);
      const agentRunId = params.agentRunId ?? `hand-run-${params.turnId}`;
      await journal.begin(session, { turnId: params.turnId, stepId: params.stepId, agentRunId }, { callId: params.callId, pluginId: definition.pluginId, name: definition.name, args: params.arguments });
      called = { pluginId: definition.pluginId, name: definition.name };
      const broker = {
        requestApproval: async (request: ApprovalRequest): Promise<ApprovalDecision> => {
          const decidedAt = new Date().toISOString();
          if (!params.approved) return { requestId: request.requestId, kind: "deny", code: "user-denied", decidedAt };
          return params.sessionGrant === undefined
            ? { requestId: request.requestId, kind: "once", decidedAt }
            : { requestId: request.requestId, kind: "session", suggestionId: params.sessionGrant.suggestionId, decidedAt };
        },
      };
      const scoped = this.#scope(harness, record.handSessionId);
      scope = scoped;
      const input: ToolCallInput = { callId: params.callId, name: params.toolName, arguments: params.arguments, sessionId: record.handSessionId, agentId: scoped.agentId, agentRunId, turnId: params.turnId, stepId: params.stepId, signal: record.controller.signal };
      prepared = harness.tools.scheduler.prepareBatch([input], this.#environment(harness, session, record.handSessionId, params.permissionMode, broker, journal.portFor(params.callId), scoped, ceiling))[0]!;
      record.prepared = prepared;
      const result = await prepared.execute();
      record.settle(toHandResult(record, result));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 日志里这次调用已经有 `tool/call`，要补一条结果，否则这一步关不上。
      if (called !== undefined && journal !== undefined) await journal.settle(params.callId, resultData({ ...failedExecution(params, called, message), registrationId: "hand", definitionVersion: 1, definitionDigest: "hand", finalizerFailures: [], dispatched: false })).catch(() => undefined);
      record.settle(failureResult(record, record.controller.signal.aborted ? "aborted" : "failed", "HAND_CALL_FAILED", message));
    } finally {
      await prepared?.dispose().catch(() => undefined);
      scope?.dispose();
      if (journal?.idle === true && this.#journals.get(record.handSessionId) === journal) this.#journals.delete(record.handSessionId);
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

  #environment(harness: HandHarness, session: SessionHandle, handSessionId: string, requested: HandCallParams["permissionMode"], broker: NonNullable<ToolPreparedEnvironment["approvalBroker"]>, journal: ToolJournalPort, scope: { readonly token: object }, ceiling?: Ceiling): ToolPreparedEnvironment {
    const { autoReview: _autoReview, ...base } = this.deps.port.toolEnvironment;
    const mode = clampPermissionMode(requested, ceiling?.() ?? this.deps.port.permissionCeiling);
    return {
      ...base,
      workspaceRoot: this.deps.port.workspaceRoot,
      // 先压后交：`bash` 看到「完全访问」会直接在沙箱外跑。
      permissionMode: mode,
      approvalBroker: broker,
      sessionGrants: () => activeGrants(session),
      sessionGrantCapability: true,
      allowedToolNames: this.#allowed(harness),
      isToolAllowedNow: name => {
        try {
          return (!ceiling || clampPermissionMode(requested, ceiling()) === mode) && this.#allowed(harness).has(name);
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

  async #sandboxAvailable(harness: HandHarness): Promise<boolean> {
    try { return (await harness.sandbox?.status("tool"))?.available === true; } catch { return false; }
  }

  async #describe(harness: HandHarness): Promise<HandToolsResult> {
    const excluded = new Set(this.deps.port.excludedTools);
    const tools = harness.tools.registry.listDefinitions().filter(definition => !excluded.has(definition.name)).map(descriptor);
    const sandbox = await this.#sandboxAvailable(harness);
    const workspaceRoot = this.deps.port.workspaceRoot;
    const digest = createHash("sha256").update(canonicalJson({ tools, sandbox, workspaceRoot })).digest("hex");
    return { digest, sandbox, workspaceRoot, tools };
  }

  /** 盯着当前主 Harness 的工具注册表：登记或撤销工具后，清单摘要变了就通知桌面端。 */
  #watch(harness: HandHarness): void {
    const registry = harness.tools.registry;
    if (this.#watching?.registry === registry || this.#disposed) return;
    this.#watching?.stop();
    const stop = registry.onChange(() => {
      if (this.#debounce !== undefined) clearTimeout(this.#debounce);
      this.#debounce = setTimeout(() => { this.#debounce = undefined; void this.#recheck(); }, 200);
    });
    this.#watching = { registry, stop };
  }

  async #recheck(): Promise<void> {
    if (this.#disposed) return;
    const previous = this.#digest;
    let digest: string;
    try { digest = (await this.tools()).digest; } catch { return; }
    if (previous === undefined || digest === previous) return;
    for (const listener of [...this.#listeners]) {
      try { listener(digest); } catch { /* 监听者出错不影响别人 */ }
    }
  }
}

function recordKey(deviceId: string, sessionId: string, callId: string): string { return `${deviceId}\0${sessionId}\0${callId}`; }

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

