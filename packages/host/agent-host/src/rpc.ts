import { paginateSessionSummaries } from "@actspace/shared/session-list-page";
import { fileReferenceBlocks, responseExcerptBlocks } from "@actspace/shared";
import { validateRunReferences } from "@actspace/shared/composer-reference-validation";
import { resolveWorkspaceFileReference } from "./node-ports/workspace-file-reference.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { AgentApplicationContract } from "@actspace/agent-service";
import type { RuntimeJsonValue, TaskCommand, TaskConfiguration } from "@actspace/shared/runtime-v2";
import { hostname } from "node:os";
import { EMPTY_SUBAGENT_TREE, reduceSubagentTree, type SubagentTree } from "@actspace/shared/runtime-v2";
import { HostError, HostRequestError, SESSION_PANELS, parseFilesPlaceParams, parseDeskReplyParams, parseSessionSpaceMember, parseSpaceTurnContext, type FilesPlaceResult, formatHostBusyMessage, integerParam, isRecord, stringParam, type HandCallParams, type HandEvaluateParams, type HostBusyCounts, type HostDescribeResult, type HostMethod, type HostSetModelInput, type HostSetModelResult, type SessionPanelName, type SessionPanelResult } from "@actspace/shared/host-protocol";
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
  const code = isRecord(error) && typeof error.code === "string" ? error.code : error instanceof Error ? error.message : undefined;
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
  fields(input, ["model", "durationMs", "deadline", "thinkingEnabled", "reasoningEffort", "selectedSkillIds"]);
  if (input.model !== undefined && (typeof input.model !== "string" || !config.providers.some(p => p.models.some(model => `${p.id}/${model}` === input.model)))) throw new HostRequestError("Model is not published by this Host");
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
/**
 * `host.setModel` 写配置的实现。Host 核心拿不到配置文件路径，由启动它的一方（`host-command.ts`）提供。
 * 它整体校验新配置并写入配置文件和 env 文件（key 只进 env 文件）：校验不过返回 `ok: false` 和原因，什么都没改；写入失败直接抛出。
 */
export interface HostModelWriter {
  write(model: HostSetModelInput | null): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
}
const PROVIDER_TYPES = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
function setModelInput(params: Params): HostSetModelInput | null {
  fields(params, ["model"]);
  if (params.model === null) return null;
  const input = params.model;
  if (!isRecord(input)) throw new HostRequestError("Invalid model");
  fields(input, ["providerId", "type", "baseUrl", "authScheme", "model", "key"]);
  if (!(PROVIDER_TYPES as readonly unknown[]).includes(input.type)) throw new HostRequestError("Invalid type");
  if (input.authScheme !== undefined && input.authScheme !== "bearer" && input.authScheme !== "x-api-key") throw new HostRequestError("Invalid authScheme");
  const key = stringParam(input, "key", 4096);
  if (/[\r\n]/.test(key)) throw new HostRequestError("Invalid key");
  return {
    providerId: stringParam(input, "providerId", 128), type: input.type as HostSetModelInput["type"], baseUrl: stringParam(input, "baseUrl", 2048),
    ...(input.authScheme === undefined ? {} : { authScheme: input.authScheme }), model: stringParam(input, "model", 512), key,
  };
}
export interface HostRpcOptions {
  application: AgentApplicationContract;
  config: HostConfig;
  approvals: HostApprovalBroker;
  observations: HostObservations;
  uploads: HostUploads;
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
  /** `host.setModel` 的实现；没有就不回应它，`host.describe` 也不声明 `capabilities.setModel`。 */
  modelWriter?: HostModelWriter;
  /** 进行中的 run、子 Agent、有后台命令的会话个数（手的工具调用由这里自己数）。 */
  busy?(): Promise<Omit<HostBusyCounts, "tools">>;
  /** 回复发出后让服务器正常停机（由服务管理器拉起）。 */
  scheduleStop?(): void;
  /** 读 `INVOCATION_ID` 用，测试可替换。 */
  env?: NodeJS.ProcessEnv;
}
const PERMISSION_MODES = ["default", "full-access", "auto-review"] as const;
function permissionMode(params: Params): HandEvaluateParams["permissionMode"] {
  if (!(PERMISSION_MODES as readonly unknown[]).includes(params.permissionMode)) throw new HostRequestError("Invalid permissionMode");
  return params.permissionMode as HandEvaluateParams["permissionMode"];
}
function handArguments(params: Params): Readonly<Record<string, unknown>> {
  if (!isRecord(params.arguments)) throw new HostRequestError("Invalid arguments");
  return params.arguments;
}
function noModel(): HostError {
  return new HostError("FORBIDDEN", "NO_MODEL_CONFIGURED: this server has no model configured, so it only offers its tools. Run `actspace-agent model add` on the server to make it a full Agent.");
}
/** Wire validation and Host policy only; durable task ownership stays in AgentService. */
export class HostRpc {
  /** 子 Agent 面板的折叠结果，按会话缓存，只往后追加。 */
  readonly #subagentTrees = new Map<string, { lastSeq: number; tree: SubagentTree }>();
  #handCalls = 0;
  #changingModel = false;
  constructor(private readonly options: HostRpcOptions) {}
  async dispatch(method: HostMethod, params: Params, context: HostRequestContext): Promise<unknown> {
    const { application: app, config, approvals, observations, uploads } = this.options;
    const state = this.options.state();
    const mutating = ["sessions.create", "sessions.fork", "sessions.update", "tasks.submit", "uploads.begin", "uploads.write", "uploads.finish", "files.reference", "files.place", "hand.call", "host.setModel"].includes(method)
      || (method === "tasks.command" && !["snapshot", "stop", "cancel"].includes(String(params.op)));
    if (state !== "ready" && mutating) throw new HostError(state === "blocked" ? "RECOVERY_BLOCKED" : "MAINTENANCE", "Host is not accepting new work");
    switch (method) {
      case "host.describe": {
        fields(params, []);
        const described: HostDescribeResult = {
          state, workspaces: config.workspaces,
          models: config.providers.flatMap(provider => provider.models.map(model => ({ id: `${provider.id}/${model}`, provider: provider.id, name: model }))),
          ...(config.defaultModel === undefined ? {} : { defaultModel: config.defaultModel }),
          role: config.providers.length ? "agent" : "hand",
          hostName: this.options.hostName ?? config.hostName ?? hostname(),
          platform: { os: process.platform, arch: process.arch },
          capabilities: { terminal: false, gitReview: false, browser: false, ...(this.options.hand ? { hand: true } : {}), panels: true, ...(this.options.modelWriter ? { setModel: true } : {}), ...(this.options.desk ? { spaceMember: true } : {}) },
        };
        return described;
      }
      case "host.setModel": return this.#setModel(setModelInput(params), context);
      case "sessions.list": fields(params, []); return this.#visible(await app.listSessions());
      case "sessions.browse": {
        fields(params, ["workspaceRoot", "pinned", "after"]);
        if (params.workspaceRoot !== undefined && typeof params.workspaceRoot !== "string" || params.pinned !== undefined && typeof params.pinned !== "boolean" || params.after !== undefined && typeof params.after !== "string") throw new HostRequestError("Invalid list cursor");
        return paginateSessionSummaries({ items: this.#visible(await app.listSessions()), indexing: false, failed: 0 }, params);
      }
      case "host.observe": fields(params, []); return observations.observe("host", async () => ({ approvals: approvals.list(), state: this.options.state(), running: this.options.runningSessions?.() ?? [] }), context);
      case "sessions.observe": {
        fields(params, ["sessionId"]); const sessionId = stringParam(params, "sessionId", 128);
        return observations.observe(sessionId, async () => ({ observation: await app.readSessionObservation({ sessionId, maxWindowEvents: 100, maxWindowBytes: 262144 }), tasks: (await app.taskCommand({ sessionId, op: "snapshot" })).snapshot, approvals: approvals.list(sessionId), output: this.options.output.describe(sessionId) }), context);
      }
      case "host.unobserve": case "sessions.unobserve": fields(params, ["subscriptionId"]); observations.unobserve(stringParam(params, "subscriptionId", 128), context.connectionId); return null;
      case "sessions.create": {
        fields(params, ["sessionId", "workspaceId", "agentForm", "agentId", "spaceMember"]);
        if (config.defaultModel === undefined) throw noModel();
        const workspace = config.workspaces.find(item => item.id === stringParam(params, "workspaceId", 128));
        if (!workspace) throw new HostError("NOT_FOUND", "Workspace not published by Host");
        if (params.agentForm !== undefined && params.agentForm !== "agent" && params.agentForm !== "chat") throw new HostRequestError("Invalid agent form");
        // 不带 agentId 就是底座会话；带了就在名册里查，查不到明确报错，不悄悄建成底座会话。
        let ownership: { readonly agentId?: string; readonly space?: { readonly spaceId: string; readonly role: "worker" } } | undefined;
        const member = params.spaceMember === undefined ? undefined : parseSpaceMember(params.spaceMember);
        if (member && (params.agentId !== undefined || !this.options.desk || !this.options.spaceMembers)) throw new HostRequestError(params.agentId !== undefined ? "A Space member session cannot also name an Agent" : "This Host cannot serve Space members");
        if (params.agentId !== undefined) {
          const agentId = stringParam(params, "agentId", 128);
          if (!this.options.agents) throw new HostError("NOT_FOUND", `Agent ${agentId} cannot be used: this Host has no Agent roster`);
          const refused = await this.options.agents.refuseNewSession(agentId);
          if (refused !== null) throw new HostError("NOT_FOUND", refused);
          ownership = { agentId };
        }
        if (member) ownership = { space: { spaceId: member.spaceId, role: "worker" } };
        const result = await app.createMainSession(params.sessionId === undefined ? randomUUID() : stringParam(params, "sessionId", 128), workspace.path, params.agentForm ?? "agent", undefined, undefined, ownership);
        if (member) await this.options.spaceMembers!.record(result.sessionId, member);
        await app.taskCommand({ sessionId: result.sessionId, op: "configure", configuration: { model: config.defaultModel } });
        observations.publish("host", { kind: "sessions-changed" }); return result;
      }
      case "sessions.fork": {
        // 整个会话按 Journal 位置分叉；从助手回复分叉则给 turnId，由 Host 解析成该轮结束的边界。
        fields(params, ["sessionId", "boundarySeq", "turnId", "newSessionId"]);
        if ((params.boundarySeq === undefined) === (params.turnId === undefined)) throw new HostRequestError("sessions.fork needs exactly one of boundarySeq or turnId");
        const boundary = params.turnId !== undefined ? { turnId: stringParam(params, "turnId", 128) } : integerParam(params, "boundarySeq", Number.MAX_SAFE_INTEGER);
        return app.forkMainSession(stringParam(params, "sessionId", 128), boundary, stringParam(params, "newSessionId", 128));
      }
      case "sessions.revokeGrant": {
        fields(params, ["sessionId", "grantId"]);
        const sessionId = stringParam(params, "sessionId", 128);
        await app.revokeSessionGrant(sessionId, stringParam(params, "grantId", 128));
        observations.publish(sessionId, { kind: "session-changed" });
        return { ok: true };
      }
      case "sessions.tool": fields(params, ["sessionId", "callId"]); return app.browseToolDetail(stringParam(params, "sessionId", 128), stringParam(params, "callId", 128));
      case "sessions.page": {
        fields(params, ["sessionId", "beforeSeq"]);
        return app.readSessionObservation({ sessionId: stringParam(params, "sessionId", 128), ...(params.beforeSeq === undefined ? {} : { beforeSeq: integerParam(params, "beforeSeq", Number.MAX_SAFE_INTEGER) }), maxWindowEvents: 100, maxWindowBytes: 262144 });
      }
      case "sessions.update": {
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
      }
      case "sessions.output": fields(params, ["sessionId", "runId", "afterRevision"]); return this.options.output.page(stringParam(params, "sessionId", 128), stringParam(params, "runId", 128), integerParam(params, "afterRevision", Number.MAX_SAFE_INTEGER));
      case "tasks.submit": {
        fields(params, ["sessionId", "submissionId", "content", "uploadIds", "fileReferences", "responseAnnotations", "rewind", "agentRunId", "spaceContext"]);
        if (config.defaultModel === undefined) throw noModel();
        if (typeof params.content !== "string") throw new HostRequestError("Task content must be text");
        const sessionId = stringParam(params, "sessionId", 128), submissionId = stringParam(params, "submissionId", 128);
        const agentRunId = params.agentRunId === undefined ? undefined : stringParam(params, "agentRunId", 128);
        // 每轮的上下文跟着任务走，不进任务的原始内容（否则每轮不同的上下文会让重复提交判成冲突）；记在内存里，服务器上的上下文源取用。
        if (params.spaceContext !== undefined) {
          const desk = this.options.desk;
          if (!desk) throw new HostRequestError("This Host cannot serve Space members");
          const context = parseSpaceTurnContext(params.spaceContext);
          if (!(await app.inspectSession(sessionId)).space) throw new HostError("FORBIDDEN", "Not a Space member session");
          desk.setTurnContext(sessionId, context);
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
        if (!ids.length && !referenceBlocks.length) return admit(params.content);
        const references = ids.length ? await uploads.pin(context.deviceId, sessionId, ids as string[], submissionId) : [];
        const blocks: RuntimeJsonValue[] = params.content ? [{ type: "text", text: params.content }, ...referenceBlocks] : [...referenceBlocks];
        for (const ref of references) {
          const stored = await uploads.resolve(sessionId, ref.id);
          blocks.push({ type: "artifact", artifact: { artifactId: ref.id, mediaType: stored.mediaType }, label: ref.name });
        }
        return admit({ kind: "composer-task", original: JSON.parse(JSON.stringify(original)), prepared: blocks });
      }
      case "tasks.lookup": {
        fields(params, ["sessionId", "submissionId"]); const submissionId = stringParam(params, "submissionId", 128);
        const result = await app.taskCommand({ sessionId: stringParam(params, "sessionId", 128), op: "snapshot" });
        return { task: result.snapshot.tasks.find(task => task.submissionId === submissionId) ?? null, revision: result.snapshot.revision };
      }
      case "tasks.command": return app.taskCommand(taskCommand(params, config));
      case "approvals.list": fields(params, ["sessionId"]); return approvals.list(params.sessionId === undefined ? undefined : stringParam(params, "sessionId", 128));
      case "approvals.decide": {
        fields(params, ["sessionId", "requestId", "kind", "suggestionId", "reason"]);
        if (params.kind !== "once" && params.kind !== "session" && params.kind !== "deny") throw new HostRequestError("Invalid approval decision");
        approvals.decide(stringParam(params, "sessionId", 128), stringParam(params, "requestId", 128), params.kind, params.suggestionId === undefined ? undefined : stringParam(params, "suggestionId", 128), params.reason === undefined ? undefined : stringParam(params, "reason", 4000)); return null;
      }
      case "uploads.begin": {
        fields(params, ["sessionId", "name", "size", "sha256"]); const sessionId = stringParam(params, "sessionId", 128); await app.inspectSession(sessionId);
        return uploads.begin({ deviceId: context.deviceId, sessionId, name: stringParam(params, "name", 255), size: integerParam(params, "size", 20 * 1024 * 1024), sha256: stringParam(params, "sha256", 64) });
      }
      case "uploads.status": fields(params, ["sessionId", "uploadId"]); return uploads.status(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
      case "uploads.write": fields(params, ["sessionId", "uploadId", "offset", "data", "sha256"]); return uploads.write(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128), integerParam(params, "offset", 20 * 1024 * 1024), stringParam(params, "data", 350000), stringParam(params, "sha256", 64));
      case "uploads.finish": fields(params, ["sessionId", "uploadId"]); return uploads.finish(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
      case "uploads.abort": fields(params, ["sessionId", "uploadId"]); return uploads.abort(context.deviceId, stringParam(params, "sessionId", 128), stringParam(params, "uploadId", 128));
      case "files.reference": {
        fields(params, ["sessionId", "path"]);
        const sessionId = stringParam(params, "sessionId", 128), snapshot = await app.inspectSession(sessionId);
        if (!this.options.artifacts || !snapshot.workspaceRoot || !config.workspaces.some(workspace => workspace.path === snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Session workspace is not published");
        return this.options.artifacts.reference(sessionId, snapshot.workspaceRoot, stringParam(params, "path", 4096));
      }
      case "artifacts.describe": fields(params, ["sessionId", "artifactId"]); return (this.options.artifacts ?? uploads).describe(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128));
      case "artifacts.read": fields(params, ["sessionId", "artifactId", "offset", "length"]); return (this.options.artifacts ?? uploads).read(stringParam(params, "sessionId", 128), stringParam(params, "artifactId", 128), integerParam(params, "offset", Number.MAX_SAFE_INTEGER), integerParam(params, "length", 262144));
      case "files.place": return this.#place(parseFilesPlaceParamsStrict(params), context.deviceId);
      case "desk.reply": this.#desk().reply(parseDeskReplyParams(deskReplyInput(params))); return null;
      case "desk.pending": fields(params, []); return this.#desk().pending();
      case "sessions.panel": {
        fields(params, ["sessionId", "panel"]);
        const sessionId = stringParam(params, "sessionId", 128), panel = stringParam(params, "panel", 32);
        if (!(SESSION_PANELS as readonly string[]).includes(panel)) throw new HostRequestError("Invalid panel");
        if (this.options.hand?.isHandSession(sessionId)) throw new HostError("NOT_FOUND", "Session not found");
        return this.#panel(sessionId, panel as SessionPanelName);
      }
      case "hand.tools": fields(params, []); return this.#hand().tools();
      case "hand.evaluate": {
        fields(params, ["sessionId", "toolName", "arguments", "permissionMode"]);
        const input: HandEvaluateParams = { sessionId: stringParam(params, "sessionId", 128), toolName: stringParam(params, "toolName", 128), arguments: handArguments(params), permissionMode: permissionMode(params) };
        return this.#hand().evaluate(context.deviceId, input);
      }
      case "hand.call": {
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
        this.#handCalls++;
        try { return await this.#hand().call(context.deviceId, input); } finally { this.#handCalls--; }
      }
      case "hand.cancel": fields(params, ["sessionId", "callId"]); return this.#hand().cancel(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) });
      case "hand.result": {
        fields(params, ["sessionId", "callId"]);
        const controller = new AbortController();
        context.onClose(() => controller.abort());
        return this.#hand().result(context.deviceId, { sessionId: stringParam(params, "sessionId", 128), callId: stringParam(params, "callId", 128) }, controller.signal);
      }
      default: throw new HostRequestError("Host method is not implemented");
    }
  }
  /**
   * 只在空闲时接受；先整体校验再写（`modelWriter` 负责）；回复发出后正常停机，不在 systemd 下（没有 `INVOCATION_ID`）就只写配置。
   * 参数里有 key：这个方法的参数不写进任何日志，错误消息也不含 key。
   */
  async #setModel(model: HostSetModelInput | null, context: HostRequestContext): Promise<HostSetModelResult> {
    const { modelWriter, busy } = this.options;
    if (!modelWriter) throw new HostError("FORBIDDEN", "This Host cannot change its model");
    if (this.#changingModel) throw new HostError("CONFLICT", "Another model change is in progress", true);
    this.#changingModel = true;
    try {
      const counts = { ...(await busy?.() ?? { runs: 0, subagents: 0, background: 0 }), tools: this.#handCalls };
      if (counts.runs + counts.subagents + counts.background + counts.tools > 0) throw new HostError("CONFLICT", formatHostBusyMessage(counts), true);
      const written = await modelWriter.write(model);
      if (!written.ok) throw new HostRequestError(`Invalid model configuration: ${written.reason}`);
    } finally { this.#changingModel = false; }
    if ((this.options.env ?? process.env).INVOCATION_ID === undefined || !this.options.scheduleStop) return { restart: "manual" };
    context.afterReply(() => this.options.scheduleStop!());
    return { restart: "scheduled" };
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
    if (!snapshot.space || !snapshot.workspaceRoot || !config.workspaces.some(workspace => workspace.path === snapshot.workspaceRoot)) throw new HostError("FORBIDDEN", "Not a Space member session in a published workspace");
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
