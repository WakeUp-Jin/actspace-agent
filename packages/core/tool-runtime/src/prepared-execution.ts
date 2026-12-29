import { createHash, randomUUID } from "node:crypto";
import { sessionAgentOwner } from "@actspace/shared";
import { hasPrivateInput, loggedToolArguments } from "@actspace/shared/runtime-v2";
import type { ApprovalReason, ApprovalResourceSummary, CoreEventDataMap, GrantAudience, GrantSuggestion, PermissionMode, RuntimeJsonValue, SessionGrant } from "@actspace/shared/runtime-v2";
import type { ToolActivationLease } from "./activation-lease.js";
import { materializeToolArguments } from "./argument-validator.js";
import type { ApprovalBroker, ApprovalRequest } from "@actspace/approval";
import { canonicalJson } from "./definition.js";
import type { HandApproval, HandReview, ToolArtifactOwner, ToolArtifactRef, ToolBodyResult, ToolCapabilitySet, ToolExecutionContext, ToolProgressUpdate } from "./executor.js";
import type { ToolArgumentsPatch, ToolExecutePatch } from "./hooks.js";
import { enforceCoreToolGuards } from "./core-guards.js";
import { isToolRuntimeError, ToolRuntimeError, type ToolFailure } from "./errors.js";
import type { OrderedCommitSlot } from "./ordered-commit.js";
import { boundToolResult, capToolResultText, toolModelOutputChars, type ToolOutputBudget } from "./output-limits.js";
import { redactToolText, redactToolValue } from "./redaction.js";
import type { CapturedToolRegistration } from "./registry.js";
import type { ToolExecutionResult } from "./result.js";
import type { CordisContext } from "@actspace/cordis-adapter";
import { waterfallDispatch } from "@actspace/cordis-adapter";
import { grantCoversProcess, matchingProcessGrant, canonicalizeFileResource, combinePermissionDecisions, evaluateGlobalBoundary, isPathWithin, sessionGrantsCoverResources, type OnceApproval, type ToolGrantSuggestion, type ToolPermissionDecision, type ToolResource } from "./permission/index.js";

/** 3 hours: a user who steps away should still find the approval card when they return. */
const DEFAULT_APPROVAL_TIMEOUT_MS = 3 * 60 * 60_000;
/** The model reads this as the tool result; it must not look like a command failure worth retrying. */
const APPROVAL_TIMEOUT_MESSAGE = "用户未在时限内响应审批，不要换个命令重试，可以先说明需要什么权限后结束本轮。";

export type ToolCallInput = {
  readonly callId: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly sessionId: string;
  readonly agentId?: string;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly signal?: AbortSignal;
};

/** 工具体开始执行前记下的事实：这次调用用的是哪一份注册。就是 `tool-workflow/run-start` 的 `data`。 */
export type ToolDispatchFact = CoreEventDataMap["tool-workflow/run-start"];

/** 工具执行过程中由 Tool Runtime 记的权限事件；每种事件的 `data` 见 shared 的 `CoreEventDataMap`。 */
export type ToolPermissionEventType = "permission/asked" | "permission/decided" | "permission/scope-denied" | "permission/grant-added" | "permission/grant-used";

export interface ToolJournalPort {
  recordDispatch(fact: ToolDispatchFact): Promise<void>;
  checkpointBeforeBody(): Promise<void>;
  commitResult(result: ToolExecutionResult): Promise<void>;
  recordPermission?<T extends ToolPermissionEventType>(type: T, data: CoreEventDataMap[T]): Promise<void>;
}

export type AutoReviewInput = { readonly callId: string; readonly model?: string; readonly workspaceRoot: string; readonly action: unknown; readonly signal: AbortSignal };
/** Snapshot at admission, before an approval or any dispatch fact. */
export type ToolAdmission = {
  readonly args: Readonly<Record<string, RuntimeJsonValue>>;
  readonly resources: readonly ToolResource[];
  readonly summaries: readonly ApprovalResourceSummary[];
  readonly reasons: readonly RuntimeApprovalReason[];
  readonly suggestions: readonly GrantSuggestion[];
  readonly mode: PermissionMode;
  readonly byGrant: boolean;
  readonly decision: "ask" | "allow";
};
/** Live, trusted policy for a Host resource resolved only at invocation time.
 * A manual answer authorizes this call only. Reusable privileges belong to the Host. */
export type HostInvocation = Pick<ToolCallInput, "sessionId" | "agentRunId" | "callId" | "name"> & {
  readonly pluginId: string;
  readonly args: Readonly<Record<string, RuntimeJsonValue>>;
  readonly signal: AbortSignal;
  mode(): PermissionMode;
  review(input: HostResourceReview): Promise<"manual" | "auto" | "deny" | "mode-changed">;
};
export type HostResourceReview = {
  readonly mode: PermissionMode;
  readonly reason: string;
  readonly manualOnly: boolean;
  /** Withdraw this pending question without cancelling the enclosing tool on a user handoff. */
  readonly withdraw?: AbortSignal;
  readonly signal: AbortSignal;
  onRequest(id: string): void;
};

/** Ephemeral Host policy. No claim or connection identity enters a Session or model request. */
export interface HostToolRunScope {
  run<T>(input: { sessionId: string; taskId: string; agentRunId: string; main: boolean; signal: AbortSignal }, execute: () => Promise<T>): Promise<T>;
  invoke?<T>(call: HostInvocation, execute: () => Promise<T>): Promise<T>;
  supplement(taskIds: readonly string[]): void;
  request(input: { sessionId: string; agentRunId: string; model: string; mode: string; routeId: string }): void;
  visible(sessionId: string, name: string): boolean;
}

export type ToolPreparedEnvironment = {
  readonly runScope?: HostToolRunScope;
  /** A lending host may stop here to return a preview or invalidate a stale decision. */
  readonly confirmAdmission?: (action: ToolAdmission) => Promise<boolean>;
  readonly texts?: import("@actspace/shared").ContextTextsService;
  readonly mainModel?: string;
  readonly autoReview?: (input: AutoReviewInput) => Promise<{ readonly approved: boolean; readonly reason?: string | null }>;

  /** Bound by the owning Agent Loop; production Tool Runtime rejects missing scopes. */
  readonly allowedToolNames?: ReadonlySet<string>;
  /** Re-resolved before staging and execution, including approval resume. */
  readonly isToolAllowedNow?: (name: string) => boolean;
  /** Opaque binding issued by the production Tool Runtime for one Agent instance. */
  readonly agentScopeToken?: object;
  readonly resolveArtifact?: import("./executor.js").SessionArtifactResolver;
  readonly workspaceRoot: string;
  /** Read-only paths outside the workspace that the Host lets tools read without a scope approval. */
  readonly isHostReadablePath?: (canonicalPath: string) => boolean;
  /** Host-created directories outside the workspace where tools may work without a scope approval; deletes pass only where the Host allows them. */
  readonly isHostWritablePath?: (canonicalPath: string, access: "read" | "write" | "delete") => boolean;
  readonly contextGeneration?: number;
  readonly permissionMode?: PermissionMode | (() => PermissionMode);
  readonly permissionModeExplicit?: boolean;
  /** Visiting sessions must keep outstanding human questions open across mode updates. */
  readonly memberApproval?: boolean;
  readonly remoteHandViewer?: ToolExecutionContext["remoteHandViewer"];
  /** Subscribe to policy invalidation; the listener only wakes a pending admission. */
  readonly subscribePermissionMode?: (listener: () => void) => () => void;
  readonly hostCapabilities: ReadonlySet<string>;
  readonly capabilitySet: ToolCapabilitySet;
  readonly approvalBroker?: ApprovalBroker;
  /**
   * The Agent that owns this Session, read when an approval request is built: a Session of an Agent in the roster names it,
   * a base (main) Session has none. The request carries it as `ownerAgentId` so a UI can say which Agent is asking.
   */
  readonly ownerAgentId?: () => string | undefined;
  /** Failure text when an action needs approval and there is no broker (subagents set their own). */
  readonly approvalUnavailableMessage?: string;
  /** A forked subagent sees its parent's tools but may not run some of them; the text is the failure the model reads. */
  readonly blockedToolMessage?: (name: string) => string | undefined;
  /** false in subagent Sessions: tools must finish in the foreground (Bash ignores `blockMs`). */
  readonly backgroundAllowed?: boolean;
  readonly approvalTimeoutMs?: number;
  readonly sessionGrants?: readonly SessionGrant[] | (() => readonly SessionGrant[]);
  readonly sessionGrantCapability?: boolean;
  /**
   * Whose Session Grants this agent may use without adding any (subagents: the parent's main agent).
   * Set, it lets calls pass on those grants even when `sessionGrantCapability` is false.
   */
  readonly sessionGrantOwner?: { readonly sessionId: string; readonly agentId: string };
  readonly trustedGrantAudiences?: ReadonlySet<string>;
  readonly journal: ToolJournalPort;
  readonly onExecutionStarted?: (call: { readonly callId: string; readonly name: string }) => void;
  readonly reportProgress?: (update: ToolProgressUpdate & {
    readonly sessionId: string;
    readonly agentRunId: string;
    readonly turnId: string;
    readonly stepId: string;
    readonly callId: string;
    readonly pluginId: string;
    readonly name: string;
  }) => void;
  readonly notifyAgent?: (content: RuntimeJsonValue) => Promise<void>;
  /** Cordis scope carrier shared with the owning Agent Loop. */
  readonly eventCarrier?: object;
  readonly createArtifact: (input: {
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    readonly owner: ToolArtifactOwner;
  }) => Promise<ToolArtifactRef>;
  /**
   * 这一批调用给模型的输出合计最多多少个字符。Agent Loop 按上下文窗口还放得下多少来给；
   * 一批里怎么分见 ToolOutputBudget，超出的部分由 tool-runtime 截短并转存成文件。
   * 不给就只受固定的字节上限约束。
   */
  readonly modelOutputBatchChars?: number;
  readonly context?: CordisContext;
};

export type PreparedDispatch =
  | { readonly kind: "body" }
  | { readonly kind: "terminal"; readonly result: ToolExecutionResult };

export class PreparedToolExecution {
  readonly pluginId: string;
  readonly name: string;
  readonly callId: string;
  readonly registrationId: string;
  readonly definitionVersion: number;
  readonly definitionDigest: string;
  readonly concurrency: "exclusive" | "parallel";
  readonly #controller = new AbortController();
  readonly #onCallerAbort = (): void => { this.#controller.abort(this.input.signal?.reason); };
  readonly #lease: ToolActivationLease;
  #args: Readonly<Record<string, RuntimeJsonValue>> | undefined;
  #finalizers: Array<() => Promise<void>> = [];
  #stage: PreparedDispatch | undefined;
  #body: ToolBodyResult | undefined;
  #executed = false;
  #committed = false;
  #released = false;
  #forceOutcomeUnknown = false;
  #outputAllowance: number | undefined;
  #resources: readonly ToolResource[] = [];
  #onceApproval: OnceApproval | undefined;
  #approvalMode: "auto" | "manual" | "session" | undefined;
  #approvalReason: string | undefined;
  #admittedMode: PermissionMode | undefined;
  #admittedBySessionGrant = false;

  constructor(
    private readonly registration: CapturedToolRegistration,
    private readonly input: ToolCallInput,
    private readonly environment: ToolPreparedEnvironment,
    private readonly slot: OrderedCommitSlot,
    private readonly outputBudget?: ToolOutputBudget,
  ) {
    this.pluginId = registration.definition.pluginId;
    this.name = registration.definition.name;
    this.callId = input.callId;
    this.registrationId = registration.registrationId;
    this.definitionVersion = registration.definition.definitionVersion;
    this.definitionDigest = registration.definition.definitionDigest;
    this.#lease = registration.leaseOwner.acquire();
    this.concurrency = registration.definition.concurrency === "exclusive" ? "exclusive" : "parallel";
    if (input.signal !== undefined) {
      if (input.signal.aborted) this.#controller.abort(input.signal.reason);
      else input.signal.addEventListener("abort", this.#onCallerAbort, { once: true });
    }
  }

  #observerArgs(): Readonly<Record<string, RuntimeJsonValue>> {
    return loggedToolArguments(this.name, this.#args ?? {}, this.registration.definition.sensitiveArgumentPaths) as Readonly<Record<string, RuntimeJsonValue>>;
  }

  async stage(): Promise<PreparedDispatch> {
    if (this.#stage !== undefined) return this.#stage;
    try {
      if (this.environment.allowedToolNames !== undefined && !this.environment.allowedToolNames.has(this.name)) {
        const reason = `Tool ${this.name} is outside this Agent scope.`;
        await this.#recordPermission("permission/scope-denied", { callId: this.callId, code: "TOOL_SCOPE_DENIED", reason });
        return this.#rememberTerminal(this.#failureResult("denied", { code: "TOOL_SCOPE_DENIED", message: reason, retryable: false, phase: "policy" }));
      }
      const blocked = this.environment.blockedToolMessage?.(this.name);
      if (blocked !== undefined) {
        await this.#recordPermission("permission/scope-denied", { callId: this.callId, code: "SUBAGENT_TOOL_BLOCKED", reason: blocked });
        return this.#rememberTerminal(this.#failureResult("denied", { code: "SUBAGENT_TOOL_BLOCKED", message: blocked, retryable: false, phase: "policy" }));
      }
      this.#checkToolScope();
      this.#args = materializeToolArguments(this.registration.definition.inputSchema, this.input.arguments);
      if (this.environment.context !== undefined) {
        const payload = { callId: this.callId, name: this.name, args: this.#observerArgs(), definitionDigest: this.definitionDigest };
        const transformed = await waterfallDispatch(this.environment.context, "tools/pre-execute", payload, () => payload, this.environment.eventCarrier);
        if (isArgsPatch(transformed) && transformed.args !== payload.args) {
          // A middleware rewrite cannot replace a protected input with its public placeholder.
          if (hasPrivateInput(this.name)) throw new ToolRuntimeError({ code: "TOOL_INPUT_PROTECTED", message: "Private input cannot be rewritten.", retryable: false, phase: "guard" });
          this.#args = materializeToolArguments(this.registration.definition.inputSchema, transformed.args);
        }
      }
      enforceCoreToolGuards({
        definition: this.registration.definition,
        args: this.#args,
        hostCapabilities: this.environment.hostCapabilities,
        lease: this.#lease,
        signal: this.#controller.signal,
        executorConcurrencySafe: this.registration.executor.concurrencySafe === true,
      });
      let mode: PermissionMode;
      while (true) {
        mode = this.#permissionMode();
        this.#approvalMode = undefined;
        this.#approvalReason = undefined;
        this.#onceApproval = undefined;
        this.#admittedBySessionGrant = false;
        this.#resources = Object.freeze(await this.registration.permission.extractResources(this.#args, {
          sessionId: this.input.sessionId,
          mode,
          workspaceRoot: this.environment.workspaceRoot,
          signal: this.#controller.signal,
          canonicalizeFile: (path, access) => canonicalizeFileResource(path, access, this.environment.workspaceRoot),
        }));
        const global = evaluateGlobalBoundary(mode, this.environment.workspaceRoot, this.#resources, this.environment.isHostReadablePath, this.environment.isHostWritablePath);
        const tool = await this.registration.permission.evaluate(this.#args, this.#resources, {
          mode,
          workspaceRoot: this.environment.workspaceRoot,
          hostCapabilities: [...this.environment.hostCapabilities].sort(),
        });
        const globalWithGrant = this.#resolveGlobalGrant(global, tool);
        const processGrant = global.kind === "pass" && tool.kind === "ask" && tool.reusable === true ? this.#processGrant() : undefined;
        if (processGrant) this.#admittedBySessionGrant = true;
        if (this.#admittedBySessionGrant) this.#approvalMode = "session";
        const permission = combinePermissionDecisions(globalWithGrant, processGrant ? { kind: "allow" } : tool);
        if (permission.kind === "deny") {
          await this.#recordPermission("permission/scope-denied", { callId: this.callId, code: permission.code, reason: permission.reason });
          return this.#rememberTerminal(this.#failureResult("denied", { code: permission.code || "POLICY_DENIED", message: permission.reason, retryable: false, phase: "policy" }));
        }
        let suggestions: readonly GrantSuggestion[] | undefined;
        if (this.environment.confirmAdmission) {
          const reasons = permission.kind === "ask" ? permission.reasons : [];
          suggestions = permission.kind === "ask" ? await this.#grantSuggestions(reasons) : [];
          if (!await this.environment.confirmAdmission({
            args: this.#observerArgs(), resources: this.#resources, summaries: this.#resources.map(summarizeResource),
            mode, reasons, suggestions, decision: permission.kind, byGrant: this.#admittedBySessionGrant,
          })) return this.#rememberTerminal(this.#failureResult("denied", { code: "ADMISSION_PENDING", message: "Awaiting a matching decision.", retryable: false, phase: "policy" }));
        }
        if (permission.kind === "ask") {
          const approval = await this.#requestApproval(mode, permission.reasons, suggestions);
          if (approval === "mode-changed") continue;
          if (!isOnceApproval(approval)) return this.#rememberTerminal(this.#failureResult("denied", approval));
          this.#onceApproval = approval;
        }
        await this.#recheck(mode);
        break;
      }
      this.#admittedMode = mode;
      const usedGrant = this.#admittedBySessionGrant ? this.#processGrant() : undefined;
      if (this.#admittedBySessionGrant && this.#resources.some(resource => resource.kind === "process") && !usedGrant) throw new ToolRuntimeError({ code: "GRANT_REVOKED", message: "Session Grant is no longer available.", retryable: true, phase: "approval" });
      if (usedGrant && !this.environment.journal.recordPermission) throw new ToolRuntimeError({ code: "GRANT_AUDIT_UNAVAILABLE", message: "Session Grant audit is unavailable.", retryable: false, phase: "approval" });
      if (usedGrant) await this.#recordPermission("permission/grant-used", {
        schemaVersion: 1, grantId: usedGrant.grantId, sessionId: this.input.sessionId,
        agentId: this.input.agentId ?? `main:${this.input.sessionId}`, callId: this.callId,
        pluginId: this.pluginId, toolName: this.name,
        commandDigest: (this.#resources[0] as Extract<ToolResource, { kind: "process" }>).commandDigest,
        usedAt: new Date().toISOString(),
      });
      await this.environment.journal.recordDispatch({ callId: this.callId, pluginId: this.pluginId, name: this.name, registrationId: this.registrationId, definitionVersion: this.definitionVersion, definitionDigest: this.definitionDigest });
      try {
        await this.environment.journal.checkpointBeforeBody();
      } catch {
        return this.#rememberTerminal(this.#failureResult("failed", { code: "CHECKPOINT_FAILED", message: "Tool dispatch could not pass its durability checkpoint.", retryable: true, phase: "checkpoint" }));
      }
      this.#checkToolScope();
      if (usedGrant && this.#processGrant()?.grantId !== usedGrant.grantId) throw new ToolRuntimeError({ code: "GRANT_REVOKED", message: "Session Grant changed before execution.", retryable: true, phase: "approval" });
      this.#checkAdmittedMode();
      this.#stage = Object.freeze({ kind: "body" });
      return this.#stage;
    } catch (error) {
      const failure = toFailure(error, this.#controller.signal.aborted ? "guard" : "prepare");
      return this.#rememberTerminal(this.#failureResult(failure.code === "TOOL_ABORTED" ? "aborted" : failure.code.includes("DENIED") ? "denied" : "failed", failure));
    }
  }

  async runBody(): Promise<ToolBodyResult> {
    const stage = await this.stage();
    if (stage.kind !== "body") throw new ToolRuntimeError({ code: "TOOL_ALREADY_EXECUTED", message: "Prepared call has no body stage.", retryable: false, phase: "body" });
    if (this.#body !== undefined) return this.#body;
    const context: ToolExecutionContext = {
      pluginId: this.pluginId,
      name: this.name,
      callId: this.callId,
      sessionId: this.input.sessionId,
      workspaceRoot: this.environment.workspaceRoot,
      contextGeneration: this.environment.contextGeneration,
      permissionMode: this.#permissionMode(),
      admittedResources: this.#resources,
      agentRunId: this.input.agentRunId,
      turnId: this.input.turnId,
      stepId: this.input.stepId,
      signal: this.#controller.signal,
      capabilities: this.environment.capabilitySet,
      reportProgress: (update) => this.environment.reportProgress?.({
        ...update,
        sessionId: this.input.sessionId,
        agentRunId: this.input.agentRunId,
        turnId: this.input.turnId,
        stepId: this.input.stepId,
        callId: this.callId,
        pluginId: this.pluginId,
        name: this.name,
      }),
      ...(this.environment.approvalBroker === undefined ? {} : { requestApproval: this.environment.approvalBroker.requestApproval.bind(this.environment.approvalBroker) }),
      ...(this.pluginId === "actspace.tool-remote-hand" && this.name === "remote_hand" && this.environment.remoteHandViewer ? {
        remoteHandViewer: () => { this.#checkToolScope(); return this.environment.remoteHandViewer!(); },
        currentPermissionMode: () => this.#permissionMode(),
        reviewHand: (review: HandReview) => this.#reviewHand(review),
      } : {}),
      ...(this.environment.notifyAgent === undefined ? {} : { notifyAgent: this.environment.notifyAgent }),
      ...(this.environment.backgroundAllowed === false ? { backgroundAllowed: false } : {}),
      createArtifact: (input) => this.environment.createArtifact({
        ...input,
        owner: { sessionId: this.input.sessionId, callId: this.callId, pluginId: this.pluginId, name: this.name },
      }),
      defer: (finalizer) => this.#finalizers.push(finalizer),
    };
    try {
      const invoke = async () => {
        this.#checkToolScope();
        this.#checkAdmittedMode();
        try { this.environment.onExecutionStarted?.({ callId: this.callId, name: this.name }); } catch { /* Observers cannot affect tool execution. */ }
        const scope = this.environment.runScope;
        const execute = () => this.registration.executor.execute(this.#args ?? {}, context);
        if (!scope?.invoke) return execute();
        return scope.invoke({
          pluginId: this.pluginId, name: this.name, callId: this.callId, args: this.#args ?? {},
          sessionId: this.input.sessionId, agentRunId: this.input.agentRunId, signal: this.#controller.signal,
          mode: () => this.#permissionMode(), review: input => this.#reviewResource(input),
        }, execute);
      };
      if (this.environment.context === undefined) this.#body = await invoke();
      else {
        const intercepted = await waterfallDispatch(this.environment.context, "tools/execute", { context, execute: invoke }, () => ({ context, execute: invoke }), this.environment.eventCarrier);
        this.#body = isExecutePatch(intercepted) ? await intercepted.execute() : await invoke();
      }
    } catch (error) {
      this.#body = {
        status: "failed",
        modelOutput: [{ type: "text", text: this.#controller.signal.aborted ? "Tool execution was aborted." : "Tool execution failed." }],
        summary: this.#controller.signal.aborted ? "Aborted" : "Execution failed",
        failure: { code: this.#controller.signal.aborted ? "TOOL_ABORTED" : "TOOL_EXECUTION_FAILED", message: hasPrivateInput(this.name) ? "Tool execution failed." : redactToolText(error instanceof Error ? error.message : String(error)), retryable: this.#controller.signal.aborted },
      };
    }
    // An executor (often a plugin the Agent wrote) that returns a malformed result fails this call
    // with a message saying what is wrong, instead of breaking the run later.
    const problem = envelopeProblem(this.#body);
    if (problem !== undefined) {
      const message = `Tool ${this.name} (plugin ${this.pluginId}) returned an invalid result: ${problem}. ${EXPECTED_ENVELOPE}`;
      this.#body = { status: "failed", modelOutput: [{ type: "text", text: message }], summary: "Invalid tool result", failure: { code: "TOOL_EXECUTION_FAILED", message, retryable: false } };
    }
    return this.#body;
  }

  async finalize(): Promise<ToolExecutionResult> {
    const stage = await this.stage();
    if (stage.kind === "terminal") {
      // 没到工具体的结果很短，不截；但它不再占着这一批留给它的那份额度。
      this.#takeOutputAllowance(stage.result);
      return stage.result;
    }
    let body = await this.runBody();
    const outcome = { status: body.status, failure: body.failure === undefined ? undefined : { ...body.failure } };
    const finalizerFailures: ToolFailure[] = [];
    if (this.environment.context !== undefined) {
      try {
        const transformed = await waterfallDispatch(this.environment.context, "tools/post-execute", body, () => body, this.environment.eventCarrier);
        // Presentation can change; completed/failed execution facts cannot.
        if (isToolBodyResult(transformed)) body = { ...transformed, ...outcome };
      } catch (error) { finalizerFailures.push(toFailure(error, "finalize")); }
    }
    for (const finalizer of [...this.#finalizers].reverse()) {
      try { await finalizer(); } catch (error) { finalizerFailures.push(toFailure(error, "finalize")); }
    }
    // 超过上限的部分在这里截短；完整输出转存成这次调用拥有的文件（agent-spec-tool-runtime-abi.md §7.7）。
    const result = this.#normalizeBody({ ...body, ...outcome }, finalizerFailures);
    return boundToolResult(result, {
      texts: this.environment.texts,
      modelOutputChars: this.#takeOutputAllowance(result),
      saveFullOutput: (text) => this.environment.createArtifact({ bytes: Buffer.from(text, "utf8"), mediaType: "text/plain", owner: { sessionId: this.input.sessionId, callId: this.callId, pluginId: this.pluginId, name: this.name, purpose: "full-output" } }),
    });
  }

  /** 从这一批共用的额度里取这次调用的份；一次调用只取一次。没有额度（窗口大小未知）时返回 undefined。 */
  #takeOutputAllowance(result: ToolExecutionResult): number | undefined {
    if (this.outputBudget === undefined) return undefined;
    this.#outputAllowance ??= this.outputBudget.take(toolModelOutputChars(result.modelOutput));
    return this.#outputAllowance;
  }

  async execute(): Promise<ToolExecutionResult> {
    if (this.#executed) throw new ToolRuntimeError({ code: "TOOL_ALREADY_EXECUTED", message: `Prepared tool call ${this.callId} is one-shot.`, retryable: false, phase: "prepare" });
    this.#executed = true;
    try {
      const result = await this.finalize();
      await this.commit(result);
      return result;
    } finally {
      await this.#releaseAfterUse();
    }
  }

  async commit(result: ToolExecutionResult): Promise<void> {
    if (this.#committed) throw new ToolRuntimeError({ code: "TOOL_COMMIT_FAILED", message: `Tool call ${this.callId} already committed.`, retryable: false, phase: "commit" });
    this.#committed = true;
    await this.slot.commit(() => this.environment.journal.commitResult(result));
  }

  cancel(reason: unknown, options: { readonly outcomeUnknown?: boolean } = {}): void {
    this.#forceOutcomeUnknown ||= options.outcomeUnknown === true;
    this.#controller.abort(reason);
  }

  async dispose(): Promise<void> {
    if (this.#released) return;
    if (!this.#committed) await this.slot.abandon();
    await this.#releaseAfterUse();
  }

  async #reviewResource(input: HostResourceReview) {
    this.#checkToolScope();
    if (this.#permissionMode() !== input.mode) return "mode-changed" as const;
    if (input.signal.aborted || input.withdraw?.aborted || this.#controller.signal.aborted) return "deny" as const;
    const abort = () => this.#controller.abort("host-resource-released");
    input.signal.addEventListener("abort", abort, { once: true });
    try {
      const decision = await this.#requestApproval(input.mode,
        [{ code: "host-resource", message: input.reason, risk: "high", reusable: false }], [], undefined, input);
      if (decision === "mode-changed") return decision;
      if ("code" in decision || input.signal.aborted || input.withdraw?.aborted || this.#controller.signal.aborted) return "deny" as const;
      this.#checkToolScope();
      return this.#approvalMode === "auto" ? "auto" as const : "manual" as const;
    } finally {
      input.signal.removeEventListener("abort", abort);
    }
  }

  /** Costs one review of the current remote action. Never apply a lender's grant to this Session. */
  async #reviewHand(review: HandReview): Promise<HandApproval> {
    const { evaluation, mode, origin } = review;
    if (this.#permissionMode() !== mode) return "mode-changed";
    this.#approvalReason = undefined;
    const reasons = evaluation.reasons.map(reason => ({ ...reason, reusable: false }));
    if (evaluation.noSandbox) reasons.push({ code: "remote-no-sandbox", message: "这台服务器没有沙箱", risk: "medium", reusable: false });
    const started = Date.now();
    const result = await this.#requestApproval(mode, reasons, evaluation.grantSuggestions, review);
    if (result === "mode-changed" || "code" in result) return result;
    const decidedAt = Date.parse(result.issuedAt);
    const kind = this.#approvalMode === "auto" ? "auto" : "manual";
    if (kind === "auto") {
      await this.#recordPermission("permission/decided", {
        requestId: result.requestId, decidedAt: result.issuedAt, kind: "once",
        hand: { callId: this.callId, origin, digest: evaluation.digest, mode: "auto" },
      });
    }
    return {
      decision: { kind, digest: evaluation.digest, askedAt: result.askedAt ?? started, decidedAt },
      ...(result.suggestionId === undefined ? {} : { sessionGrant: { suggestionId: result.suggestionId } }),
    };
  }

  async #requestApproval(mode: PermissionMode, reasons: readonly RuntimeApprovalReason[], suggestions?: readonly GrantSuggestion[], hand?: HandReview, resource?: HostResourceReview): Promise<(OnceApproval & { askedAt?: number; suggestionId?: string }) | ToolFailure | "mode-changed"> {
    if (mode === "auto-review" && !resource?.manualOnly) {
      const result = await this.#reviewAutomatically(mode, reasons, hand);
      if (result === "mode-changed") return result;
      if (result) return result;
    }
    this.#approvalMode = "manual";
    if (this.environment.approvalBroker === undefined) {
      return { code: "APPROVAL_REQUIRED", message: this.environment.approvalUnavailableMessage ?? "Host approval is required but no ApprovalBroker is available.", retryable: false, phase: "approval" };
    }
    const requestedAt = new Date();
    const expiresAt = new Date(requestedAt.getTime() + (this.environment.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS));
    const normalizedArgsDigest = createHash("sha256").update(canonicalJson(hand?.evaluation.arguments ?? this.#args)).digest("hex");
    const grantSuggestions = suggestions ?? await this.#grantSuggestions(reasons);
    const ownerAgentId = sessionAgentOwner(this.environment.ownerAgentId?.());
    const request: ApprovalRequest = {
      schemaVersion: 1,
      requestId: randomUUID(),
      callId: this.callId,
      sessionId: this.input.sessionId,
      agentRunId: this.input.agentRunId,
      agentId: this.input.agentId ?? `main:${this.input.sessionId}`,
      ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
      pluginId: this.pluginId,
      toolName: this.name,
      definitionDigest: this.definitionDigest,
      normalizedArgsDigest,
      reasons: reasons.map(({ code, message, risk }) => ({ code, message, risk })),
      resources: hand?.evaluation.resources ?? this.#resources.map(summarizeResource),
      ...(hand ? { origin: hand.origin, handDigest: hand.evaluation.digest } : {}),
      grantSuggestions,
      supportedLifetimes: grantSuggestions.length === 0 ? ["once"] : ["once", "session"],
      requestedAt: requestedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    await this.#recordPermission("permission/asked", request);
    const requestController = new AbortController();
    const abort = () => requestController.abort(this.#controller.signal.reason);
    this.#controller.signal.addEventListener("abort", abort, { once: true });
    if (this.#controller.signal.aborted) abort();
    let settled = false;
    let changed!: () => void;
    const modeChanged = new Promise<"mode-changed">(resolve => { changed = () => {
      if (this.environment.memberApproval || this.#permissionMode() === mode) return;
      // Give an already settled human decision priority over policy invalidation.
      queueMicrotask(() => {
        if (!settled && !this.#controller.signal.aborted && this.#permissionMode() !== mode) resolve("mode-changed");
      });
    }; });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = this.environment.subscribePermissionMode?.(changed);
      // Attach lender display fields only after journaling, never to the persisted request.
      const bash = hand?.origin.tool === "bash" || hand?.origin.tool === "pwsh" ? hand.evaluation.arguments : undefined;
      const pending = bash ? {
        ...request,
        ...(typeof bash.command === "string" ? { handCommand: bash.command } : {}),
        ...(typeof bash.intent === "string" ? { handIntent: bash.intent } : {}),
      } : request;
      resource?.onRequest(request.requestId);
      const response = this.environment.approvalBroker.requestApproval(pending, resource?.withdraw
        ? AbortSignal.any([requestController.signal, resource.withdraw]) : requestController.signal).then(decision => { settled = true; return decision; });
      changed(); // Covers changes while recording the request or registering the listener.
      // The executor checks expiry at commit. A second timer could otherwise record
      // a conflicting timeout while the accepted decision is being flushed.
      let decision = this.environment.memberApproval && this.environment.approvalBroker.isRecorded
        ? await response
        : await withTimeout(Promise.race([response, modeChanged]), Math.max(0, expiresAt.getTime() - Date.now()));
      if (decision === "mode-changed") {
        requestController.abort("permission-mode-changed");
        const closed = await withTimeout(response, Math.max(0, expiresAt.getTime() - Date.now()));
        // A Host may have already accepted a refusal before cancellation reached it.
        if (closed.kind === "deny" && closed.code !== "aborted") decision = closed;
        else {
          await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: "aborted", decidedAt: new Date().toISOString(), reason: "permission-mode-changed" });
          return "mode-changed";
        }
      }
      if (decision.requestId !== request.requestId) {
        await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: "invalid-decision", decidedAt: new Date().toISOString() });
        return { code: "APPROVAL_STALE", message: "Approval response does not match this request.", retryable: false, phase: "approval" };
      }
      const answeredAt = Date.parse(decision.decidedAt);
      if (hand ? !Number.isFinite(answeredAt) || answeredAt < requestedAt.getTime() || answeredAt >= expiresAt.getTime() : answeredAt > expiresAt.getTime()) {
        await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: "timeout", decidedAt: new Date().toISOString() });
        return { code: hand ? "APPROVAL_TIMEOUT" : "APPROVAL_STALE", message: "Approval response arrived after the request expired.", retryable: false, phase: "approval" };
      }
      const recorded = this.environment.approvalBroker.isRecorded?.(decision);
      if (hand) {
        if (decision.kind === "session" && !grantSuggestions.some(item => item.suggestionId === decision.suggestionId)) {
          await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: "invalid-decision", decidedAt: new Date().toISOString() });
          return { code: "APPROVAL_INVALID", message: "Approval selected an unknown grant suggestion.", retryable: false, phase: "approval" };
        }
        if (!recorded) await this.#recordPermission("permission/decided", {
          ...decision, hand: { callId: this.callId, origin: hand.origin, digest: hand.evaluation.digest, mode: "manual" },
        });
        if (decision.kind === "session") this.#approvalMode = "session";
      } else if (recorded && decision.kind === "session") {
        this.#admittedBySessionGrant = true;
        this.#approvalMode = "session";
      } else if (decision.kind === "session") {
        const suggestion = grantSuggestions.find((candidate) => candidate.suggestionId === decision.suggestionId);
        if (suggestion === undefined) {
          await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: "invalid-decision", decidedAt: new Date().toISOString() });
          return { code: "APPROVAL_INVALID", message: "Approval selected an unknown grant suggestion.", retryable: false, phase: "approval" };
        }
        await this.#recordPermission("permission/decided", decision);
        const grant: SessionGrant = {
          schemaVersion: 1,
          grantId: randomUUID(),
          sessionId: request.sessionId,
          agentId: request.agentId,
          audience: suggestion.audience,
          action: suggestion.action,
          access: suggestion.access,
          selector: suggestion.selector,
          sourceRequestId: request.requestId,
          sourceCallId: request.callId,
          sourceToolName: request.toolName,
          issuedAt: decision.decidedAt,
        };
        await this.#recordPermission("permission/grant-added", grant);
        this.#admittedBySessionGrant = true;
        this.#approvalMode = "session";
      } else if (!recorded) {
        await this.#recordPermission("permission/decided", decision);
      }
      if (this.#approvalReason) this.#approvalReason += decision.kind === "once" || decision.kind === "session" ? "；人工允许" : "；人工未允许";
      if (decision.kind === "deny" && decision.code === "timeout") return { code: "APPROVAL_TIMEOUT", message: APPROVAL_TIMEOUT_MESSAGE, retryable: false, phase: "approval" };
      if (decision.kind !== "once" && decision.kind !== "session") return { code: decision.code === "broker-unavailable" ? "APPROVAL_REQUIRED" : "APPROVAL_DENIED", message: decision.code, retryable: false, phase: "approval" };
      return { kind: "once", requestId: request.requestId, callId: this.callId, sessionId: this.input.sessionId, agentRunId: this.input.agentRunId, pluginId: this.pluginId, toolName: this.name, definitionDigest: this.definitionDigest, normalizedArgsDigest, issuedAt: decision.decidedAt, expiresAt: request.expiresAt,
        ...(hand ? { askedAt: requestedAt.getTime(), ...(decision.kind === "session" ? { suggestionId: decision.suggestionId } : {}) } : {}) };
    } catch {
      await this.#recordPermission("permission/decided", { requestId: request.requestId, kind: "deny", code: this.#controller.signal.aborted ? "aborted" : "timeout", decidedAt: new Date().toISOString() });
      return { code: "APPROVAL_TIMEOUT", message: this.#controller.signal.aborted ? "Approval was aborted." : APPROVAL_TIMEOUT_MESSAGE, retryable: !!this.#controller.signal.aborted, phase: "approval" };
    } finally {
      unsubscribe?.();
      this.#controller.signal.removeEventListener("abort", abort);
      requestController.abort("approval-finished");
    }
  }

  async #reviewAutomatically(mode: PermissionMode, reasons: readonly RuntimeApprovalReason[], hand?: HandReview): Promise<OnceApproval | "mode-changed" | undefined> {
    this.#approvalMode = "auto";
    if (!this.environment.autoReview) { this.#approvalReason = "自动审批插件不可用，转人工审批"; return undefined; }
    const controller = new AbortController();
    const abort = () => controller.abort(this.#controller.signal.reason ?? "permission-mode-changed");
    const unsubscribe = this.environment.subscribePermissionMode?.(() => { if (this.#permissionMode() !== mode) abort(); });
    this.#controller.signal.addEventListener("abort", abort, { once: true });
    if (this.#controller.signal.aborted || this.#permissionMode() !== mode) abort();
    const interrupted = new Promise<never>((_, reject) => {
      const rejectAbort = () => reject(new Error("Review interrupted"));
      if (controller.signal.aborted) rejectAbort(); else controller.signal.addEventListener("abort", rejectAbort, { once: true });
    });
    try {
      if (!this.environment.autoReview) throw new Error("Reviewer unavailable");
      const action = hand
        ? { name: hand.origin.tool, origin: hand.origin, args: hand.evaluation.arguments, resources: hand.evaluation.resources, reasons }
        : { name: this.name, args: this.#observerArgs(), resources: this.#resources, reasons };
      const decision = await withTimeout(Promise.race([interrupted, this.environment.autoReview({
        callId: this.callId, model: this.environment.mainModel, workspaceRoot: hand?.evaluation.workspaceRoot ?? this.environment.workspaceRoot,
        action, signal: controller.signal,
      })]), 30_000);
      if (this.#controller.signal.aborted) throw new ToolRuntimeError({ code: "TOOL_ABORTED", message: "Tool approval was aborted.", retryable: true, phase: "approval" });
      if (this.#permissionMode() !== mode) return "mode-changed";
      if (typeof decision.approved !== "boolean") throw new Error("Invalid review");
      this.#approvalReason = decision.reason ? redactToolText(decision.reason).slice(0, 500) : undefined;
      if (!decision.approved) { this.#approvalReason = `自动审批未允许${this.#approvalReason ? `：${this.#approvalReason}` : ""}`; return undefined; }
      this.#approvalMode = "auto";
      const now = new Date();
      return { kind: "once", requestId: randomUUID(), callId: this.callId, sessionId: this.input.sessionId, agentRunId: this.input.agentRunId, pluginId: this.pluginId, toolName: this.name, definitionDigest: this.definitionDigest, normalizedArgsDigest: createHash("sha256").update(canonicalJson(this.#args)).digest("hex"), issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 30_000).toISOString() };
    } catch {
      if (this.#controller.signal.aborted) throw new ToolRuntimeError({ code: "TOOL_ABORTED", message: "Tool approval was aborted.", retryable: true, phase: "approval" });
      if (this.#permissionMode() !== mode) return "mode-changed";
      this.#approvalReason = "自动审批不可用或超时，转人工审批";
      return undefined;
    } finally { unsubscribe?.(); this.#controller.signal.removeEventListener("abort", abort); controller.abort("review-finished"); }
  }

  #checkAdmittedMode(): void {
    if (this.#admittedMode === undefined || isStricterMode(this.#permissionMode(), this.#admittedMode)) throw new ToolRuntimeError({ code: "PERMISSION_STATE_CHANGED", message: "Permission mode changed before execution.", retryable: true, phase: "guard" });
  }

  async #recheck(expectedMode: PermissionMode): Promise<void> {
    this.#checkToolScope();
    enforceCoreToolGuards({ definition: this.registration.definition, args: this.#args ?? {}, hostCapabilities: this.environment.hostCapabilities, lease: this.#lease, signal: this.#controller.signal, executorConcurrencySafe: this.registration.executor.concurrencySafe === true });
    if (isStricterMode(this.#permissionMode(), expectedMode)) throw new ToolRuntimeError({ code: "PERMISSION_STATE_CHANGED", message: "Permission mode changed while approval was pending.", retryable: true, phase: "guard" });
    const resources = Object.freeze(await this.registration.permission.extractResources(this.#args ?? {}, { sessionId: this.input.sessionId, mode: expectedMode, workspaceRoot: this.environment.workspaceRoot, signal: this.#controller.signal, canonicalizeFile: (path, access) => canonicalizeFileResource(path, access, this.environment.workspaceRoot) }));
    if (canonicalJson(resources) !== canonicalJson(this.#resources)) throw new ToolRuntimeError({ code: "RESOURCE_SCOPE_CHANGED", message: "Tool resources changed while approval was pending.", retryable: true, phase: "guard" });
    if (this.#admittedBySessionGrant) {
      const audience = this.registration.permission.grantAudience;
      if (!this.#isTrustedGrantAudience(audience) || !sessionGrantsCoverResources(this.#sessionGrants(), this.#resources, { ...this.#grantSubject(), audience })) throw new ToolRuntimeError({ code: "GRANT_REVOKED", message: "The selected Session Grant no longer covers this call.", retryable: true, phase: "approval" });
    }
    if (this.#onceApproval !== undefined) {
      if (this.#onceApproval.consumedAt !== undefined || Date.now() > new Date(this.#onceApproval.expiresAt).getTime()) throw new ToolRuntimeError({ code: "APPROVAL_STALE", message: "One-time approval is no longer valid.", retryable: false, phase: "approval" });
      this.#onceApproval.consumedAt = new Date().toISOString();
    }
  }

  #checkToolScope(): void {
    if ((this.environment.allowedToolNames !== undefined && !this.environment.allowedToolNames.has(this.name)) || this.environment.isToolAllowedNow?.(this.name) === false) {
      throw new ToolRuntimeError({ code: "AGENT_MODE_DENIED", message: `Tool ${this.name} is unavailable in this Agent mode.`, retryable: false, phase: "guard" });
    }
  }

  #permissionMode(): PermissionMode {
    const value = this.environment.permissionMode;
    return typeof value === "function" ? value() : value ?? "default";
  }

  async #recordPermission<T extends ToolPermissionEventType>(type: T, data: CoreEventDataMap[T]): Promise<void> {
    await this.environment.journal.recordPermission?.(type, data);
  }

  #sessionGrants(): readonly SessionGrant[] {
    const grants = this.environment.sessionGrants;
    return typeof grants === "function" ? grants() : grants ?? [];
  }

  /** Calls may pass on Session Grants: their own (`sessionGrantCapability`) or, read-only, an owner's. */
  #usesSessionGrants(): boolean {
    return this.environment.sessionGrantCapability === true || this.environment.sessionGrantOwner !== undefined;
  }

  /** The Session and agent the grants were issued to. */
  #grantSubject(): { readonly sessionId: string; readonly agentId: string } {
    return this.environment.sessionGrantOwner ?? { sessionId: this.input.sessionId, agentId: this.input.agentId ?? `main:${this.input.sessionId}` };
  }

  #processGrant(): SessionGrant | undefined {
    const audience = this.registration.permission.grantAudience;
    if (!this.#usesSessionGrants() || !this.#isTrustedGrantAudience(audience)) return undefined;
    return matchingProcessGrant(this.#sessionGrants(), this.#resources, { ...this.#grantSubject(), audience });
  }

  #resolveGlobalGrant(global: ReturnType<typeof evaluateGlobalBoundary>, tool: ToolPermissionDecision): ReturnType<typeof evaluateGlobalBoundary> {
    if (global.kind !== "ask" || tool.kind !== "allow" || !this.#usesSessionGrants()) return global;
    const audience = this.registration.permission.grantAudience;
    if (!this.#isTrustedGrantAudience(audience) || global.reasons.some((reason) => !reason.reusable)) return global;
    if (!sessionGrantsCoverResources(this.#sessionGrants(), this.#resources, { ...this.#grantSubject(), audience })) return global;
    this.#admittedBySessionGrant = true;
    return { kind: "pass" };
  }

  async #grantSuggestions(reasons: readonly RuntimeApprovalReason[]): Promise<readonly GrantSuggestion[]> {
    if (!this.environment.sessionGrantCapability || reasons.some((reason) => !reason.reusable)) return [];
    const audience = this.registration.permission.grantAudience;
    const suggest = this.registration.permission.suggestGrants;
    if (!this.#isTrustedGrantAudience(audience) || suggest === undefined) return [];
    const drafts = await suggest(this.#args ?? {}, this.#resources, { mode: this.#permissionMode(), workspaceRoot: this.environment.workspaceRoot, hostCapabilities: [...this.environment.hostCapabilities].sort() });
    return Object.freeze(drafts.filter((draft) => validGrantDraft(draft, this.#resources)).map((draft) => Object.freeze({ ...draft, suggestionId: randomUUID(), lifetime: "session" as const, audience })));
  }

  #isTrustedGrantAudience(audience: GrantAudience | undefined): audience is GrantAudience {
    return audience !== undefined
      && audience.pluginId === this.pluginId
      && this.environment.trustedGrantAudiences?.has(grantAudienceKey(audience)) === true;
  }

  #normalizeBody(body: ToolBodyResult, finalizerFailures: readonly ToolFailure[]): ToolExecutionResult {
    const invalid = (body.status === "completed" && body.failure !== undefined) || (body.status === "failed" && body.failure === undefined);
    const failure = invalid
      ? { code: "TOOL_EXECUTION_FAILED", message: "Executor returned an invalid result envelope.", retryable: false, phase: "body" as const }
      : body.failure === undefined ? undefined : redactFailure({ ...body.failure, phase: "body" });
    const status = this.#forceOutcomeUnknown ? "outcome-unknown" : this.#controller.signal.aborted ? "aborted" : invalid ? "failed" : body.status;
    const renderer = normalizeRenderer(body.renderer);
    return Object.freeze({
      ...(this.#approvalMode ? { approvalMode: this.#approvalMode } : {}),
      ...(this.#approvalReason ? { approvalReason: this.#approvalReason } : {}),
      status,
      callId: this.callId,
      pluginId: this.pluginId,
      name: this.name,
      registrationId: this.registrationId,
      definitionVersion: this.definitionVersion,
      definitionDigest: this.definitionDigest,
      summary: redactToolText(body.summary),
      modelOutput: Object.freeze(body.modelOutput.map(block => {
        if (block.type === "text") return { ...block, text: redactToolText(block.text) };
        if (block.type === "json") return { ...block, value: redactToolValue(block.value) };
        return block.label === undefined ? block : { ...block, label: redactToolText(block.label) };
      })),
      detail: Object.freeze((body.detail ?? []).map((block) => ({ ...block, label: redactToolText(block.label), value: redactToolValue(block.value) }))),
      artifacts: Object.freeze([...(body.artifacts ?? [])]),
      ...(renderer === undefined ? {} : { renderer }),
      ...(failure === undefined ? {} : { failure }),
      finalizerFailures: Object.freeze(finalizerFailures.map(redactFailure)),
      dispatched: true,
    });
  }

  #failureResult(status: "failed" | "denied" | "aborted", failure: ToolFailure): ToolExecutionResult {
    const safe = redactFailure(failure);
    const message = capToolResultText(safe.message);
    return Object.freeze({
      ...(this.#approvalMode ? { approvalMode: this.#approvalMode } : {}),
      ...(this.#approvalReason ? { approvalReason: this.#approvalReason } : {}),
      status,
      callId: this.callId,
      pluginId: this.pluginId,
      name: this.name,
      registrationId: this.registrationId,
      definitionVersion: this.definitionVersion,
      definitionDigest: this.definitionDigest,
      summary: message,
      modelOutput: Object.freeze([{ type: "text" as const, text: message }]),
      detail: Object.freeze([]),
      artifacts: Object.freeze([]),
      failure: Object.freeze({ ...safe, message }),
      finalizerFailures: Object.freeze([]),
      dispatched: failure.phase === "checkpoint",
    });
  }

  #rememberTerminal(result: ToolExecutionResult): PreparedDispatch {
    this.#stage = Object.freeze({ kind: "terminal", result });
    return this.#stage;
  }

  async #releaseAfterUse(): Promise<void> {
    if (this.#released) return;
    this.#released = true;
    // 调用方的 signal 通常属于整个回合，比这次调用活得久：用完就摘掉监听器，否则它抓着这次调用的参数和结果一直到回合结束。
    this.input.signal?.removeEventListener("abort", this.#onCallerAbort);
    this.#lease.release();
  }
}

const EXPECTED_ENVELOPE = `Expected { status: "completed" | "failed", summary: string, modelOutput: [{ type: "text", text } | { type: "json", value } | { type: "artifact", artifact }], detail?: [{ label, value }], artifacts?: [], failure?: { code, message, retryable } (only when status is "failed") }.`;

/** What is wrong with an executor's result shape, or `undefined` when it is usable. */
function envelopeProblem(body: unknown): string | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return `got ${body === null ? "null" : Array.isArray(body) ? "an array" : typeof body} instead of an object`;
  const value = body as Record<string, unknown>;
  if (value.status !== "completed" && value.status !== "failed") return `status is ${JSON.stringify(value.status) ?? "undefined"}`;
  if (typeof value.summary !== "string") return `summary is ${typeof value.summary}, not a string`;
  if (!Array.isArray(value.modelOutput)) return `modelOutput is ${typeof value.modelOutput}, not an array`;
  for (const [index, block] of value.modelOutput.entries()) {
    const item = block as Record<string, unknown> | null;
    const ok = item !== null && typeof item === "object"
      && ((item.type === "text" && typeof item.text === "string") || (item.type === "json" && "value" in item) || (item.type === "artifact" && typeof item.artifact === "object" && item.artifact !== null && (item.label === undefined || typeof item.label === "string")));
    if (!ok) return `modelOutput[${index}] is not a text, json or artifact block`;
  }
  if (value.detail !== undefined && (!Array.isArray(value.detail) || value.detail.some(item => item === null || typeof item !== "object" || typeof (item as { label?: unknown }).label !== "string"))) return "detail is not an array of { label, value }";
  if (value.artifacts !== undefined && !Array.isArray(value.artifacts)) return "artifacts is not an array";
  if (value.failure !== undefined && (value.failure === null || typeof value.failure !== "object" || typeof (value.failure as { message?: unknown }).message !== "string")) return "failure is not { code, message, retryable }";
  return undefined;
}

function redactFailure(failure: ToolFailure): ToolFailure {
  const { fieldPath, ...rest } = failure;
  return {
    ...rest, message: redactToolText(failure.message),
    ...(typeof fieldPath === "string" ? { fieldPath: redactToolText(fieldPath) } : {}),
  };
}

function normalizeRenderer(renderer: ToolBodyResult["renderer"]): NonNullable<ToolBodyResult["renderer"]> | undefined {
  if (renderer === undefined || !renderer.id || !Number.isSafeInteger(renderer.schemaVersion) || renderer.schemaVersion < 1) return undefined;
  return Object.freeze({ id: redactToolText(renderer.id), schemaVersion: renderer.schemaVersion, props: redactToolValue(renderer.props) });
}

function isArgsPatch(value: unknown): value is Required<ToolArgumentsPatch> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "args" in value && value.args !== null && typeof value.args === "object" && !Array.isArray(value.args);
}

function isToolBodyResult(value: unknown): value is ToolBodyResult {
  return value !== null && typeof value === "object" && !Array.isArray(value) && (value as { status?: unknown }).status !== undefined && Array.isArray((value as { modelOutput?: unknown }).modelOutput);
}

function isExecutePatch(value: unknown): value is Required<ToolExecutePatch> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && typeof (value as { execute?: unknown }).execute === "function";
}

function toFailure(error: unknown, phase: ToolFailure["phase"]): ToolFailure {
  if (isToolRuntimeError(error)) return error.failure;
  return { code: "TOOL_EXECUTION_FAILED", message: redactToolText(error instanceof Error ? error.message : String(error)), retryable: false, phase };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function summarizeResource(resource: ToolResource): ApprovalResourceSummary {
  return resource.kind === "file"
    ? { kind: "file", access: resource.access, path: redactToolText(resource.canonicalPath), targetKind: resource.targetKind }
    : { kind: "process", access: "execute", commandDigest: resource.commandDigest, cwd: redactToolText(resource.cwd), dynamic: resource.dynamic, ...(resource.noSandbox === undefined ? {} : { noSandbox: resource.noSandbox }), ...(resource.script === undefined ? {} : { script: resource.script }) };
}

function isOnceApproval(value: OnceApproval | ToolFailure): value is OnceApproval {
  return "kind" in value && value.kind === "once";
}

function validGrantDraft(draft: ToolGrantSuggestion, resources: readonly ToolResource[]): boolean {
  if (draft.action === "process.execute") {
    const resource = resources[0];
    return resources.length === 1 && resource?.kind === "process" && grantCoversProcess(draft, resource);
  }
  if (draft.action !== "file.read" && draft.action !== "file.write") return false;
  if (draft.access !== (draft.action === "file.read" ? "read" : "write")) return false;
  if (resources.length === 0 || resources.some((resource) => resource.kind !== "file" || resource.access !== draft.access)) return false;
  const selector = draft.selector;
  if (selector.kind === "exact") return resources.every((resource) => resource.kind === "file" && resource.canonicalPath === selector.canonicalPath);
  return selector.kind === "subtree" && resources.every((resource) => resource.kind === "file" && isPathWithin(selector.canonicalRoot, resource.canonicalPath));
}

type RuntimeApprovalReason = ApprovalReason & { readonly reusable: boolean };

function grantAudienceKey(audience: GrantAudience): string {
  return `${audience.pluginId}\u0000${audience.permissionDomain}\u0000${audience.policyVersion}`;
}

const MODE_LOOSENESS: Record<PermissionMode, number> = { default: 0, "auto-review": 1, "full-access": 2 };

/**
 * A call admitted under one mode stays admitted if the mode only got looser afterwards
 * (e.g. "allow once, then switch this member to full access"); only a tighter mode invalidates it.
 */
function isStricterMode(current: PermissionMode, admitted: PermissionMode): boolean {
  return (MODE_LOOSENESS[current] ?? 0) < (MODE_LOOSENESS[admitted] ?? 0);
}
