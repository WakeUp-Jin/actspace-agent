import { paginateSessionSummaries } from "@actspace/shared/session-list-page";
import { fileReferenceBlocks, responseExcerptBlocks } from "@actspace/shared";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import { resolveWorkspaceFileReference } from "./node-ports/workspace-file-reference.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { AgentApplicationContract } from "@actspace/agent-service";
import type { RuntimeJsonValue, TaskCommand, TaskConfiguration } from "@actspace/shared/runtime-v2";
import { hostname } from "node:os";
import { isRuntimeJsonValue, EMPTY_SUBAGENT_TREE, reduceSubagentTree, type SubagentTree } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, SESSION_PANELS, parseFilesPlaceParams, parseDeskReplyParams, parseSessionSpaceMember, parseSpaceTurnContext, type FilesPlaceResult, HOST_METHOD_SPECS, isHostMethod, isHostForwardMethod, type HostMethodRegistration, type HostParams, type HostResult, type HostCapabilities, integerParam, isRecord, stringParam, type HandCallParams, type HandEvaluateParams, type HostDescribeResult, type HostMethod, type SessionPanelName, type SessionPanelResult } from "@actspace/shared/host-protocol";
import type { HostHandPort } from "./hand-port.js";
import type { HostConfig } from "./config.js";
import type { HostRequestContext } from "./server.js";
import type { HostApprovalBroker } from "./approval.js";
import type { HostObservations } from "./observation.js";
import type { HostUploads } from "./uploads.js";
import type { HostDesk } from "./desk.js";
import { placeReceivedFile, type HostSpaceMembers } from "./received.js";

type Params = Readonly<Record<string, unknown>>;
/** Rewind refusals keep their code in the message so the desktop adapter can show the same wording as a local Session. */
function rewindHostError(error: unknown): HostError | undefined {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : undefined;
  if (code === "SESSION_BUSY") return new HostError("CONFLICT", "SESSION_BUSY", true);
  if (code === "REWIND_CONFLICT") return new HostError("CONFLICT", "REWIND_CONFLICT");
  if (code === "REWIND_TURN_NOT_FOUND" || code === "REWIND_INHERITED" || code === "REWIND_UNAVAILABLE") return new HostError("FORBIDDEN", code);
  return undefined;
}

function parseSpaceMember(value: unknown) {
  if (!isRecord(value)) throw new HostRequestError("Invalid Space member");
  fields(value, ["spaceId", "spaceName"]);
  return parseSessionSpaceMember(value);
}
function parseFilesPlaceParamsStrict(params: Params) {
  fields(params, ["uploadId", "sessionId", "name"]);
  return parseFilesPlaceParams(params);
}
function deskReplyInput(params: Params): Params {
  fields(params, ["callId", "result", "error"]);
  return params;
}
function fields(input: Params, allowed: readonly string[]): void {
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new HostRequestError("Unexpected Host parameter");
}
function revision(input: Params) { return integerParam(input, "revision", Number.MAX_SAFE_INTEGER); }
function configuration(input: unknown, config: HostConfig): TaskConfiguration {
  if (!isRecord(input)) throw new HostRequestError("Invalid task configuration");
  fields(input, ["connectionId", "model", "durationMs", "deadline", "thinkingEnabled", "reasoningEffort", "selectedSkillIds"]);
  if (input.connectionId !== undefined) stringParam(input, "connectionId", 128);
  if (input.model !== undefined && input.model !== null && (typeof input.model !== "string" || !config.providers.some(p => p.models.some(model => input.connectionId === undefined ? `${p.id}/${model}` === input.model : input.connectionId === p.id && input.model === model)))) throw new HostRequestError("Model is not published by this Host");
  for (const key of ["durationMs", "deadline"]) if (input[key] !== undefined) integerParam(input, key, Number.MAX_SAFE_INTEGER);
  if (input.thinkingEnabled !== undefined && typeof input.thinkingEnabled !== "boolean") throw new HostRequestError("Invalid thinkingEnabled");
  if (input.reasoningEffort !== undefined && !["minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(String(input.reasoningEffort))) throw new HostRequestError("Invalid reasoningEffort");
  if (input.selectedSkillIds !== undefined && (!Array.isArray(input.selectedSkillIds) || input.selectedSkillIds.length > 100 || input.selectedSkillIds.some(id => typeof id !== "string" || !id.length || id.length > 256))) throw new HostRequestError("Invalid selectedSkillIds");
  return input as TaskConfiguration;
}
function taskCommand(params: Params, config: HostConfig): TaskCommand {
  const sessionId = stringParam(params, "sessionId", 128), op = stringParam(params, "op", 32);
  switch (op) {
    case "snapshot": fields(params, ["sessionId", "op"]); return { sessionId, op };
    case "configure": fields(params, ["sessionId", "op", "configuration"]); return { sessionId, op, configuration: configuration(params.configuration, config) };
    case "stop": fields(params, ["sessionId", "op", "runId"]); return { sessionId, op, runId: stringParam(params, "runId", 128) };
    case "resume": fields(params, ["sessionId", "op", "revision"]); return { sessionId, op, revision: revision(params) };
    case "cancel": fields(params, ["sessionId", "op", "taskId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), revision: revision(params) };
    case "move": fields(params, ["sessionId", "op", "taskId", "beforeTaskId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), beforeTaskId: stringParam(params, "beforeTaskId", 128), revision: revision(params) };
    case "designate": fields(params, ["sessionId", "op", "taskId", "runId", "revision"]); return { sessionId, op, taskId: stringParam(params, "taskId", 128), runId: params.runId === null ? null : stringParam(params, "runId", 128), revision: revision(params) };
    default: throw new HostRequestError("Invalid task command");
  }
}
type Run = (params: Params, context: HostRequestContext) => Promise<unknown>;
type Installed = { version: number; run: Run };
type Registration<M extends HostMethod> = HostMethodRegistration<M, HostRequestContext>;
function missing(method: HostMethod) { return new HostError("MISSING_CAPABILITY", `没有这个能力: ${method}`); }

/** A global plugin gets a registrar, never the resolver or the administration surface. */
export class HostMethodRegistry {
  #hub?: HostObservations;
  constructor(hub?: HostObservations, private readonly settings?: {readonly revision:string; commit(expected:string, namespaces:[], change:()=>void):Promise<unknown>}) { this.#hub = hub; }
  get hostId() { return this.#hub?.hostId; }
  async reserveRevision(expected: string) { await this.settings?.commit(expected, [], () => {}); }
  attach(hub: HostObservations) { this.#hub = hub; }
  publish(value: import("@actspace/shared/host-protocol").HostTopicEvent, connectionId?: string) {
    if (connectionId) this.#hub?.publishTo(connectionId, value);
    else this.#hub?.publish("host", value);
  }
  readonly #methods = new Map<HostMethod, Installed>();
  register<M extends HostMethod>(entry: Registration<M>): () => void {
    const { method, capability, version, policy, callers } = entry;
    if (method !== capability || policy !== HOST_METHOD_SPECS[method] || callers.length !== 1 || callers[0] !== "device")
      throw new Error(`Invalid method policy: ${method}`);
    return this.add(method, version, async (params, context) => entry.handle(entry.parse(params), context));
  }
  add<M extends HostMethod>(method: M, version: number, run: Run) {
    if (!isHostMethod(method) || !Number.isSafeInteger(version) || version < 1 ||
        method === "host.hello" || method.startsWith("auth.") || method === "payloads.read") throw new Error(`Invalid method: ${method}`);
    if (this.#methods.has(method)) throw new Error(`Duplicate Host method: ${method}`);
    const record = { version, run: async (raw:Params,caller:HostRequestContext) => {
      if (this.settings && HOST_METHOD_SPECS[method].revision && !(method === "modelConnections.applyRemote" && raw.hostId !== this.hostId)) {
        const expected = stringParam(raw,"expectedRevision",256);
        if (expected !== this.settings.revision) throw new HostError("CONFLICT","配置已更新，请重新读取后再试",true);
      }
      return run(raw,caller);
    }};
    this.#methods.set(method, record);
    return () => { if (this.#methods.get(method) === record) this.#methods.delete(method); };
  }
  capabilities(): HostCapabilities {
    return Object.fromEntries(Array.from(this.#methods, ([key, entry]) => [key, entry.version]));
  }
  resolve(method: HostMethod) {
    const entry = this.#methods.get(method);
    if (!entry) throw missing(method);
    return entry.run;
  }
}
type SessionLease = { release(): void | Promise<void> };
type WorkspacePort = {
  prepare(input: HostParams<"sessions.create">): Promise<{ workspaceRoot: string; worktree?: import("@actspace/shared").SessionWorktreeContext; rollback(): Promise<void> }>;
  registered(root: string): Promise<boolean>;
};
export interface HostRpcOptions {
  application: AgentApplicationContract;
  config: HostConfig;
  approvals: HostApprovalBroker;
  observations: HostObservations;
  uploads: HostUploads;
  resolveArtifact?: import("./node-ports/artifact-store.js").NodeArtifactStore["resolveForSession"];
  artifacts?: import("./artifacts.js").HostArtifacts;
  output: import("./live-output.js").HostLiveOutput;
  state(): "ready" | "draining" | "blocked";
  /** Sessions with a running Run; `activity` host events carry later changes. */
  runningSessions?(): readonly string[];
  /** 手服务；没有就不回应 `hand.*`。 */
  hand?: HostHandPort;
  /** 名册；没有就不接受 `sessions.create` 的 `agentId`。 */
  agents?: import("./lifecycle.js").HostAgentsPort;
  /** 反向通道和每轮 Space 上下文；没有就不回应 `desk.*`、`files.place`，也不接受 `spaceMember`、`spaceContext`，`host.describe` 不声明 `capabilities.spaceMember`。 */
  desk?: HostDesk;
  /** 成员会话属于哪个 Space（`spaceMember` 里的名字）；有 `desk` 时必须给。 */
  spaceMembers?: HostSpaceMembers;
  /** 服务器的显示名字，默认取主机名。 */
  hostName?: string;
  registry?: HostMethodRegistry;
  acquireSession?(sessionId: string, method: HostMethod): Promise<SessionLease | undefined>;
  retainSession?(sessionId: string): () => void;
  workspace?: WorkspacePort;
  defaultPermissionMode?(): HandEvaluateParams["permissionMode"];
}
const PERMISSION_MODES = ["default", "full-access", "auto-review"] as const;
function permissionMode(params: Params): HandEvaluateParams["permissionMode"] {
  if (!(PERMISSION_MODES as readonly unknown[]).includes(params.permissionMode)) throw new HostRequestError("Invalid permissionMode");
  return params.permissionMode as HandEvaluateParams["permissionMode"];
}
function handArguments(params: Params): HandEvaluateParams["arguments"] {
  if (!isRecord(params.arguments) || !isRuntimeJsonValue(params.arguments)) throw new HostRequestError("Invalid arguments");
  return params.arguments;
}
function noModel(): HostError {
  return new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: this server has no model configured, so it only offers its tools. Run `actspace-agent model add` on the server to make it a full Agent.");
}
/** Wire validation and Host policy only; durable task ownership stays in AgentService. */
export class HostRpc {
  /** 子 Agent 面板的折叠结果，按会话缓存，只往后追加。 */
  readonly #subagentTrees = new Map<string, { lastSeq: number; tree: SubagentTree }>();
  readonly registry: HostMethodRegistry;
  readonly #remove: Array<() => void> = [];
  constructor(private readonly options: HostRpcOptions) {
    this.registry = options.registry ?? new HostMethodRegistry();
    if (options.observations) this.registry.attach(options.observations);
    if (typeof options.observations?.onOffline === "function" && options.desk) options.desk.bind(options.observations);
    try { this.#install(); } catch (error) { this.dispose(); throw error; }
  }
  dispose() { for (const remove of this.#remove.splice(0).reverse()) remove(); this.#subagentTrees.clear(); }
  capabilities() { return this.registry.capabilities(); }
  async dispatch(method: HostMethod, params: Params, context: HostRequestContext): Promise<unknown> {
    if (!context.deviceId || !context.connectionId) throw new HostError("UNAUTHENTICATED", "Authenticate first");
    if (!isRecord(params)) throw new HostRequestError("Named parameters required");
    const run = this.registry.resolve(method);
    const policy = HOST_METHOD_SPECS[method];
    if (policy.revision) stringParam(params, "expectedRevision", 256);
    let target = method, input = params;
    if (policy.access === "forward") {
      if (!isHostForwardMethod(params.method) || !isRecord(params.params)) throw new HostRequestError("Invalid forwarding target");
      target = params.method; input = params.params;
    }
    const access = HOST_METHOD_SPECS[target].access;
    const write = access === "write" || (access === "command" && input.op !== "snapshot");
    const state = this.options.state();
    if (state !== "ready" && write && !method.startsWith("recovery.") && !["host.restart", "host.shutdown"].includes(method))
      throw new HostError(state === "blocked" ? "RECOVERY_BLOCKED" : "MAINTENANCE", "Host is not accepting new work");
    if (policy.scope !== "session") return run(params, context);
    const id = stringParam(params, "sessionField" in policy ? policy.sessionField : "sessionId", 128);
    const lease = await this.options.acquireSession?.(id, method);
    if (this.options.acquireSession && !lease) throw missing(method);
    try { return await run(params, context); }
    finally { await lease?.release(); }
  }
  #install() {
    const { application: app, config, approvals, observations, uploads } = this.options;
    const add = <M extends HostMethod>(method: M, run: (params: Params, context: HostRequestContext) => Promise<HostResult<M>>) => {
      this.#remove.push(this.registry.add(method, 1, run));
    };
    add("host.describe", async (params) => {
        fields(params, []);
        const described: HostDescribeResult = {
          state: this.options.state(), workspaces: config.workspaces,
          models: config.providers.flatMap(provider => provider.models.map(model => ({ id: `${provider.id}/${model}`, provider: provider.id, name: model }))),
          ...(config.defaultModel === undefined ? {} : { defaultModel: config.defaultModel }),
          role: config.providers.length ? "agent" : "hand",
          hostName: this.options.hostName ?? config.hostName ?? hostname(),
          platform: { os: process.platform, arch: process.arch },
          capabilities: { terminal: false, gitReview: !!this.capabilities()["review.getSnapshot"], browser: !!this.capabilities()["browserBridge.getStatus"], ...(this.options.hand ? { hand: true } : {}), panels: true, ...(this.options.desk ? { spaceMember: true } : {}) },
        };
        return described;
    });
    add("sessions.list", async (params) => {
        fields(params, []); return this.#visible(await app.listSessions());
    });
    add("sessions.browse", async (params) => {
        fields(params, ["workspaceRoot", "pinned", "after"]);
        if (params.workspaceRoot !== undefined && typeof params.workspaceRoot !== "string" || params.pinned !== undefined && typeof params.pinned !== "boolean" || params.after !== undefined && typeof params.after !== "string") throw new HostRequestError("Invalid list cursor");
        return paginateSessionSummaries({ items: this.#visible(await app.listSessions()), indexing: false, failed: 0 }, params);
    });
    add("host.observe", async (params, context) => {
        fields(params, []); return observations.observe("host", async () => ({ approvals: approvals.list(), state: this.options.state(), running: this.options.runningSessions?.() ?? [] }), context);
    });
    add("sessions.observe", async (params, context) => {
        fields(params, ["sessionId"]); const sessionId = stringParam(params, "sessionId", 128);
        return observations.observe(sessionId, async () => ({ observation: await app.readSessionObservation({ sessionId, maxWindowEvents: 100, maxWindowBytes: 262144 }), tasks: (await app.taskCommand({ sessionId, op: "snapshot" })).snapshot, approvals: approvals.list(sessionId), output: this.options.output.describe(sessionId) }), context, { output: snapshot => snapshot.output, release: this.options.retainSession?.(sessionId) });
    });
    add("host.unobserve", async (params, context) => {
        fields(params, ["subscriptionId"]); observations.unobserve(stringParam(params, "subscriptionId", 128), context.connectionId); return null;
    });
    add("sessions.unobserve", async (params, context) => {
        fields(params, ["subscriptionId"]); observations.unobserve(stringParam(params, "subscriptionId", 128), context.connectionId); return null;
    });
    add("sessions.create", async (params, context) => {
        fields(params, ["sessionId", "workspaceId", "workspaceRoot", "agentForm", "agentMode", "title", "branch", "runLocation", "agentId", "spaceMember"]);
        if (params.workspaceId !== undefined && params.workspaceRoot !== undefined && !this.options.workspace) throw new HostRequestError("Unexpected workspaceRoot");
        if (params.title !== undefined && (typeof params.title !== "string" || params.title.length > 160)) throw new HostRequestError("Invalid title");
        if (params.runLocation !== undefined && params.runLocation !== "this_mac" && params.runLocation !== "worktree") throw new HostRequestError("Invalid execution location");
        if (params.agentMode !== undefined && params.agentMode !== "chat" && params.agentMode !== "plan" && params.agentMode !== "agent") throw new HostRequestError("Invalid agentMode");
        if (config.defaultModel === undefined) throw noModel();
        if (params.agentForm !== undefined && params.agentForm !== "agent" && params.agentForm !== "chat") throw new HostRequestError("Invalid agent form");
        // 未指定实例时交给应用选择默认归属。显式指定的实例必须通过名册检查。
        let ownership: { readonly agentId?: string; readonly space?: { readonly spaceId: string; readonly role: "worker" } } | undefined;
        const member = params.spaceMember === undefined ? undefined : parseSpaceMember(params.spaceMember);
        if (member && (!this.options.desk || !this.options.spaceMembers)) throw new HostRequestError("This Host cannot serve Space members");
        if (params.agentId !== undefined) {
          const agentId = stringParam(params, "agentId", 128);
          if (!this.options.agents) throw new HostError("NOT_FOUND", member ? "A Space member cannot also name an Agent when this Host has no Agent roster" : `Agent ${agentId} cannot be used: this Host has no Agent roster`);
          const refused = await this.options.agents.refuseNewSession(agentId);
          if (refused !== null) throw new HostError("NOT_FOUND", refused);
          if (member) {
            const result=await this.registry.resolve("agents.get")({agentId},context);
            const record=isRecord(result) && result.ok===true ? result.value : null;
            if(!isRecord(record) || record.id!==agentId || record.scope!=="global" || record.runnable!==true || record.engine || record.server || record.origin==="server")
              throw new HostError("FORBIDDEN","This Agent cannot be invited to a Space");
          }
          ownership = { agentId };
        }
        if (member) ownership = { ...ownership, space: { spaceId: member.spaceId, role: "worker" } };
        const workspaceId = params.workspaceId === undefined ? undefined : stringParam(params, "workspaceId", 128);
        const workspaceRoot = params.workspaceRoot === undefined ? undefined : stringParam(params, "workspaceRoot");
        const branch = params.branch === undefined ? undefined : stringParam(params, "branch", 256);
        const sessionId = params.sessionId === undefined ? randomUUID() : stringParam(params, "sessionId", 128);
        const published = config.workspaces.find(w=>w.id===workspaceId);
        if(published && workspaceRoot && published.path!==workspaceRoot) throw new HostRequestError("Workspace mismatch");
        const prepared = await this.options.workspace?.prepare({ workspaceId:published ? undefined : workspaceId, workspaceRoot:published?.path ?? workspaceRoot, branch, runLocation: params.runLocation });
        if (!prepared && (branch || params.runLocation === "worktree")) throw missing("workspaces.getGitContext");
        const root = prepared?.workspaceRoot ?? config.workspaces.find(item => workspaceId ? item.id === workspaceId : workspaceRoot ? item.path === workspaceRoot : true)?.path;
        if (!root) throw new HostError("NOT_FOUND", "Workspace not published by Host");
        let result;
        try { result = await app.createMainSession(sessionId, root, params.agentForm ?? "agent", prepared?.worktree, undefined, ownership); }
        catch (error) { await prepared?.rollback(); throw error; }
        if (member) await this.options.spaceMembers!.record(result.sessionId, member);
        if (params.title?.trim()) result = await app.updateSessionMetadata(sessionId, { title: params.title.trim() });
        if (params.agentMode && params.agentMode !== result.agentMode) result = await app.updateSessionAgentMode(sessionId, params.agentMode);
        const permission = this.options.defaultPermissionMode?.();
        if (permission && params.agentForm !== "chat" && permission !== result.permissionMode) result = await app.updateSessionPermissionMode(sessionId, permission);
        observations.publish("host", { kind: "sessions-changed" }); return result;
    });
    add("sessions.fork", async (params) => {
        // 整个会话按 Journal 位置分叉；从助手回复分叉则给 turnId，由 Host 解析成该轮结束的边界。
        fields(params, ["sessionId", "boundarySeq", "turnId", "newSessionId"]);
        if ((params.boundarySeq === undefined) === (params.turnId === undefined)) throw new HostRequestError("sessions.fork needs exactly one of boundarySeq or turnId");
        const boundary = params.turnId !== undefined ? { turnId: stringParam(params, "turnId", 128) } : integerParam(params, "boundarySeq", Number.MAX_SAFE_INTEGER);
        return app.forkMainSession(stringParam(params, "sessionId", 128), boundary, stringParam(params, "newSessionId", 128));
    });
    add("sessions.revokeGrant", async (params) => {
        fields(params, ["sessionId", "grantId"]);
        const sessionId = stringParam(params, "sessionId", 128);
        await app.revokeSessionGrant(sessionId, stringParam(params, "grantId", 128));
        observations.publish(sessionId, { kind: "session-changed" });
        return { ok: true };
    });
    add("sessions.tool", async (params) => {
        fields(params, ["sessionId", "callId"]); return app.browseToolDetail(stringParam(params, "sessionId", 128), stringParam(params, "callId", 128));
    });
    add("sessions.page", async (params) => {
        fields(params, ["sessionId", "beforeSeq"]);
        return app.readSessionObservation({ sessionId: stringParam(params, "sessionId", 128), ...(params.beforeSeq === undefined ? {} : { beforeSeq: integerParam(params, "beforeSeq", Number.MAX_SAFE_INTEGER) }), maxWindowEvents: 100, maxWindowBytes: 262144 });
    });
    add("sessions.update", async (params) => {
        fields(params, ["sessionId", "patch"]); const sessionId = stringParam(params, "sessionId", 128);
        if (!isRecord(params.patch)) throw new HostRequestError("Invalid session patch");
        const patch = params.patch; fields(patch, ["title", "pinned", "archived", "mode", "expectedRevision", "permissionMode"]);
        const modeChange = patch.mode !== undefined || patch.permissionMode !== undefined;
        if (modeChange && Object.keys(patch).some(key => !["mode", "permissionMode", "expectedRevision"].includes(key))) throw new HostRequestError("Separate mode and metadata changes");
        if (patch.mode !== undefined) {
          if (patch.permissionMode !== undefined || !["chat", "plan", "agent"].includes(String(patch.mode))) throw new HostRequestError("Invalid mode change");
          return app.updateSessionAgentMode(sessionId, patch.mode as "chat" | "plan" | "agent", integerParam(patch, "expectedRevision", Number.MAX_SAFE_INTEGER));
        }
        if (patch.permissionMode !== undefined) {
          if (patch.permissionMode !== "default" && patch.permissionMode !== "full-access" && patch.permissionMode !== "auto-review") throw new HostRequestError("Invalid permission mode");
          return app.updateSessionPermissionMode(sessionId, patch.permissionMode);
        }
        if (patch.title !== undefined && patch.title !== null && (typeof patch.title !== "string" || patch.title.length > 160)) throw new HostRequestError("Invalid title");
        for (const key of ["pinned", "archived"]) if (patch[key] !== undefined && typeof patch[key] !== "boolean") throw new HostRequestError(`Invalid ${key}`);
        return app.updateSessionMetadata(sessionId, patch as { title?: string | null; pinned?: boolean; archived?: boolean });
    });
    add("sessions.output", async (params, context) => {
        fields(params, ["sessionId", "runId", "afterRevision"]); const page = this.options.output.page(stringParam(params, "sessionId", 128), stringParam(params, "runId", 128), integerParam(params, "afterRevision", Number.MAX_SAFE_INTEGER));
        observations.outputSent(stringParam(params, "sessionId", 128), page, context); return page;
    });
    add("tasks.submit", async (params, context) => {
        fields(params, ["sessionId", "submissionId", "content", "uploadIds", "fileReferences", "responseAnnotations", "rewind", "agentRunId", "spaceContext"]);
        if (config.defaultModel === undefined) throw noModel();
        if (typeof params.content !== "string") throw new HostRequestError("Task content must be text");
        const sessionId = stringParam(params, "sessionId", 128), submissionId = stringParam(params, "submissionId", 128);
        const agentRunId = params.agentRunId === undefined ? undefined : stringParam(params, "agentRunId", 128);
        let spaceReturn;
        if (params.spaceContext !== undefined) {
          if (!this.options.desk) throw new HostRequestError("This Host cannot serve Space members");
          const turn = parseSpaceTurnContext(params.spaceContext);
          const space = (await app.inspectSession(sessionId)).space;
          const member = await this.options.spaceMembers?.get(sessionId);
          if (space?.role !== "worker" || !member || member.spaceId !== space.spaceId) throw new HostError("FORBIDDEN", "Not a visiting Space member");
          spaceReturn = { deviceId: context.deviceId, spaceId: space.spaceId, context: turn };
        }
        let rewind: { runId: string; expectedThroughSeq: number } | undefined;
        if (params.rewind !== undefined) {
          if (!isRecord(params.rewind)) throw new HostRequestError("Invalid rewind");
          fields(params.rewind, ["runId", "expectedThroughSeq"]);
          rewind = { runId: stringParam(params.rewind, "runId", 128), expectedThroughSeq: integerParam(params.rewind, "expectedThroughSeq", Number.MAX_SAFE_INTEGER) };
        }
        // A rewind replaces the edited Turn; any other submission queues behind the Session's work.
        const admit = async (content: RuntimeJsonValue) => {
          if (!rewind) return app.submitTask(sessionId, submissionId, content, agentRunId);
          try { return await app.rewindAndSubmit(sessionId, rewind, submissionId, content, agentRunId); }
          catch (error) { throw rewindHostError(error) ?? error; }
        };
        const ids = params.uploadIds ?? [];
        if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new HostRequestError("Invalid attachment list");
        const original = { userInput: params.content, uploadIds: ids as string[], fileReferences: params.fileReferences ?? [], responseAnnotations: params.responseAnnotations ?? [] };
        const previous = (await app.taskCommand({ sessionId, op: "snapshot" })).snapshot.tasks.find(task => task.submissionId === submissionId);
        if (previous) {
          const stored = previous.content;
          if (!isDeepStrictEqual(isRecord(stored) ? stored.spaceReturn : undefined, spaceReturn)) throw new HostError("CONFLICT", "Submission has a different return route");
          const matches = typeof stored === "string"
            ? stored === params.content && !ids.length && Array.isArray(original.fileReferences) && !original.fileReferences.length && Array.isArray(original.responseAnnotations) && !original.responseAnnotations.length
            : isRecord(stored) && stored.kind === "composer-task" && isRecord(stored.original) && isDeepStrictEqual({ fileReferences: [], responseAnnotations: [], ...stored.original }, original);
          if (!matches) throw new HostError("CONFLICT", "Submission identity already belongs to different content");
          return app.submitTask(sessionId, submissionId, stored, agentRunId);
        }
        const referencesInput = await validateRunReferences({ inspectSession: id => app.inspectSession(id), readSessionProjection: input => app.readSessionProjection(input), resolveFile: resolveWorkspaceFileReference }, { sessionId, fileReferences: params.fileReferences, responseAnnotations: params.responseAnnotations });
        if (!referencesInput.ok) throw new HostError("FORBIDDEN", `Invalid message reference: ${referencesInput.issue.code}`);
        const referenceBlocks: RuntimeJsonValue[] = [...fileReferenceBlocks(referencesInput.fileReferences), ...responseExcerptBlocks(referencesInput.responseAnnotations)];
        if (!params.content.trim() && ids.length === 0 && !referenceBlocks.length) throw new HostRequestError("Task content is empty");
        if (!spaceReturn && !ids.length && !referenceBlocks.length) return admit(params.content);
        const references = ids.length ? await uploads.pin(context.deviceId, sessionId, ids as string[], submissionId) : [];
        const blocks: RuntimeJsonValue[] = params.content ? [{ type: "text", text: params.content }, ...referenceBlocks] : [...referenceBlocks];
        for (const ref of references) {
          const stored = await uploads.resolve(sessionId, ref.id);
          blocks.push({ type: "artifact", artifact: { artifactId: ref.id, mediaType: stored.mediaType }, label: ref.name });
        }
        const total = references.reduce((sum, file) => sum + file.size, 0);
        const progress = (state: "submitting" | "finished") => {
          if (references.length) this.registry.publish({ kind: "hostUploadProgress", payload: { sessionId, submissionId, bytes: total, total, state } }, context.connectionId);
        };
        progress("submitting");
        try {
          return await admit({ kind: "composer-task", original: JSON.parse(JSON.stringify(original)), prepared: blocks, ...(spaceReturn ? { spaceReturn } : {}) });
        } finally { progress("finished"); }
    });
    add("tasks.lookup", async (params) => {
        fields(params, ["sessionId", "submissionId"]); const submissionId = stringParam(params, "submissionId", 128);
        const result = await app.taskCommand({ sessionId: stringParam(params, "sessionId", 128), op: "snapshot" });
        return { task: result.snapshot.tasks.find(task => task.submissionId === submissionId) ?? null, revision: result.snapshot.revision };
    });
    add("tasks.command", async (params) => {
        return app.taskCommand(taskCommand(params, config));
    });
    add("approvals.list", async (params) => {
        fields(params, ["sessionId"]); return approvals.list(params.sessionId === undefined ? undefined : stringParam(params, "sessionId", 128));
    });
    add("approvals.decide", async (params) => {
        fields(params, ["sessionId", "requestId", "kind", "suggestionId", "reason"]);
        if (params.kind !== "once" && params.kind !== "session" && params.kind !== "deny") throw new HostRequestError("Invalid approval decision");
        approvals.decide(stringParam(params, "sessionId", 128), stringParam(params, "requestId", 128), params.kind, params.suggestionId === undefined ? undefined : stringParam(params, "suggestionId", 128), params.reason === undefined ? undefined : stringParam(params, "reason", 4000)); return null;
    });
    add("uploads.begin", async (params, context) => {
        fields(params, ["sessionId", "name", "size", "sha256"]); const sessionId = stringParam(params, "sessionId", 128); await app.inspectSession(sessionId);
        return uploads.begin({ deviceId: context.deviceId, sessionId, name: stringParam(params, "name", 255), size: integerParam(params, "size", 20 * 1024 * 1024), sha256: stringParam(params, "sha256", 64) });
    });
    add("uploads.status", async (params, context) => {
        fields(params, ["sessionId", "uploadId"]); return uploads.status(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
    });
    add("uploads.write", async (params, context) => {
        fields(params, ["sessionId", "uploadId", "offset", "data", "sha256"]); return uploads.write(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128), integerParam(params, "offset", 20 * 1024 * 1024), stringParam(params, "data", 350000), stringParam(params, "sha256", 64));
    });
    add("uploads.finish", async (params, context) => {
        fields(params, ["sessionId", "uploadId"]); return uploads.finish(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
    });
    add("uploads.abort", async (params, context) => {
        fields(params, ["sessionId", "uploadId"]); await uploads.abort(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
        return null;
    });
    if (this.options.artifacts) add("files.reference", async (params) => {
        fields(params, ["sessionId", "path"]);
        const sessionId = stringParam(params, "sessionId", 128), snapshot = await app.inspectSession(sessionId);
        if (!this.options.artifacts || !snapshot.workspaceRoot || !config.workspaces.some(workspace => workspace.path === snapshot.workspaceRoot) && !await this.options.workspace?.registered(snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Session workspace is not published");
        return this.options.artifacts.reference(sessionId, snapshot.workspaceRoot, stringParam(params, "path", 4096));
    });
    if (this.options.resolveArtifact) add("artifacts.resolvePath",async params=>{
      fields(params,["sessionId","artifactId"]);
      const {path}=await this.options.resolveArtifact!(stringParam(params,"sessionId",128),stringParam(params,"artifactId",128));
      return {path};
    });
    if (this.options.artifacts) add("artifacts.describe", async (params) => {
        fields(params, ["sessionId", "artifactId"]); return this.options.artifacts!.describe(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128));
    });
    if (this.options.artifacts) add("artifacts.read", async (params) => {
        fields(params, ["sessionId", "artifactId", "offset", "length"]); return this.options.artifacts!.read(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128), integerParam(params, "offset", Number.MAX_SAFE_INTEGER), integerParam(params, "length", 262144));
    });
    if (this.options.desk) add("files.place", async (params, context) => {
        return this.#place(parseFilesPlaceParamsStrict(params), context.deviceId);
    });
    if (this.options.desk) add("desk.reply", async (params, context) => {
        this.#desk().reply(parseDeskReplyParams(deskReplyInput(params),id=>this.#desk().lookup(id,context.deviceId)), context.deviceId); return null;
    });
    if (this.options.desk) add("desk.pending", async (params, context) => {
        fields(params, []); return this.#desk().pending(context.deviceId);
    });
    add("sessions.panel", async (params) => {
        fields(params, ["sessionId", "panel"]);
        const sessionId = stringParam(params, "sessionId", 128), panel = stringParam(params, "panel", 32);
        if (!(SESSION_PANELS as readonly string[]).includes(panel)) throw new HostRequestError("Invalid panel");
        if (this.options.hand?.isHandSession(sessionId)) throw new HostError("NOT_FOUND", "Session not found");
        return this.#panel(sessionId, panel as SessionPanelName);
    });
    if (this.options.hand) add("hand.tools", async (params) => {
        fields(params, []); return this.#hand().tools();
    });
    if (this.options.hand) add("hand.evaluate", async (params, context) => {
        fields(params, ["sessionId", "toolName", "arguments", "permissionMode"]);
        const input: HandEvaluateParams = { sessionId: stringParam(params, "sessionId", 128), toolName: stringParam(params, "toolName", 128), arguments: handArguments(params), permissionMode: permissionMode(params) };
        return this.#hand().evaluate(context.deviceId, input);
    });
    if (this.options.hand) add("hand.call", async (params, context) => {
        fields(params, ["sessionId", "callId", "turnId", "stepId", "agentRunId", "toolName", "arguments", "permissionMode", "approved", "sessionGrant"]);
        if (typeof params.approved !== "boolean") throw new HostRequestError("Invalid approved");
        let sessionGrant: HandCallParams["sessionGrant"];
        if (params.sessionGrant !== undefined) {
          if (!isRecord(params.sessionGrant)) throw new HostRequestError("Invalid sessionGrant");
          fields(params.sessionGrant, ["suggestionId"]);
          sessionGrant = { suggestionId: stringParam(params.sessionGrant, "suggestionId", 128) };
          if (!params.approved) throw new HostRequestError("A session grant needs approved");
        }
        const input: HandCallParams = {
          sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128), turnId: stringParam(params, "turnId", 128), stepId: stringParam(params, "stepId", 128),
          ...(params.agentRunId === undefined ? {} : { agentRunId: stringParam(params, "agentRunId", 128) }),
          toolName: stringParam(params, "toolName", 128), arguments: handArguments(params), permissionMode: permissionMode(params), approved: params.approved,
          ...(sessionGrant ? { sessionGrant } : {}),
        };
        return this.#hand().call(context.deviceId, input);
    });
    if (this.options.hand) add("hand.cancel", async (params, context) => {
        fields(params, ["sessionId", "callId"]); return this.#hand().cancel(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) });
    });
    if (this.options.hand) add("hand.result", async (params, context) => {
        fields(params, ["sessionId", "callId"]);
        const controller = new AbortController();
        context.onClose(() => controller.abort());
        return this.#hand().result(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) }, controller.signal);
    });
  }
  #desk(): HostDesk {
    if (!this.options.desk) throw new HostError("FORBIDDEN", "This Host does not serve Space members");
    return this.options.desk;
  }
  /** 电脑发来的文件：把上传完成的暂存复制进成员会话工作区的 `actspace-received/<Space 名>/`，删暂存，返回路径。 */
  async #place(input: ReturnType<typeof parseFilesPlaceParams>, deviceId: string): Promise<FilesPlaceResult> {
    const { application: app, config, uploads } = this.options;
    this.#desk();
    const snapshot = await app.inspectSession(input.sessionId);
    if (!snapshot.space || !snapshot.workspaceRoot || !config.workspaces.some(workspace => workspace.path === snapshot.workspaceRoot) && !await this.options.workspace?.registered(snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Not a Space member session in a published workspace");
    const member = await this.options.spaceMembers?.get(input.sessionId);
    if (!member) throw new HostError("FORBIDDEN", "Space of this member session is unknown");
    const path = await uploads.take(deviceId, input.sessionId, input.uploadId, source => placeReceivedFile({ workspaceRoot: snapshot.workspaceRoot!, spaceName: member.spaceName, name: input.name, source }));
    return { path };
  }
  #hand(): HostHandPort {
    if (!this.options.hand) throw new HostError("FORBIDDEN", "This Host does not provide hand tools");
    return this.options.hand;
  }
  /** 手会话是服务器内部的，不出现在会话列表里。 */
  #visible<T extends { readonly sessionId: string; readonly space?: unknown }>(items: readonly T[]): readonly T[] {
    const hand = this.options.hand;
    return items.filter(item => !item.space && !hand?.isHandSession(item.sessionId));
  }
  async #panel(sessionId: string, panel: SessionPanelName): Promise<SessionPanelResult> {
    const app = this.options.application;
    await app.inspectSession(sessionId);
    switch (panel) {
      case "subagents": {
        // Folded once per session, then only the events after the last one seen: the panel is re-read on every session change.
        const known = this.#subagentTrees.get(sessionId) ?? { lastSeq: 0, tree: EMPTY_SUBAGENT_TREE };
        let batch = await app.inspectSessionEventsAfter(sessionId, known.lastSeq), tree = known.tree;
        // The journal got shorter than what was folded (a rewind): start over.
        if (batch.lastSeq < known.lastSeq) { tree = EMPTY_SUBAGENT_TREE; batch = await app.inspectSessionEventsAfter(sessionId, 0); }
        for (const event of batch.events) if (event.type.startsWith("subagent/") || event.type.startsWith("delegation/")) tree = reduceSubagentTree(tree, { type: event.type, time: event.time, data: event.data as RuntimeJsonValue });
        this.#subagentTrees.delete(sessionId);
        this.#subagentTrees.set(sessionId, { lastSeq: batch.lastSeq, tree });
        if (this.#subagentTrees.size > 32) this.#subagentTrees.delete(this.#subagentTrees.keys().next().value as string);
        return { panel, sessionId, tree, runningCount: Object.values(tree.agents).filter(agent => agent.status === "running").length };
      }
      case "background-tasks": return { panel, sessionId, tasks: app.listBackgroundTasks(sessionId) };
      case "context": return { panel, sessionId, projection: await app.readContextProjection(sessionId) };
    }
  }
}
