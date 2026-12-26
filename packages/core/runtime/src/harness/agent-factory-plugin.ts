import { realpathSync } from "node:fs";
import * as nodePath from "node:path";
import { stricter } from "./model-selection.js";
import { serviceKey } from "@actspace/cordis-adapter";
import { sessionAgentOwner, isLexicallyInside, BUILTIN_ENGINE_AGENT_IDS, CONTEXT_TEXTS_SERVICE_ID, type ContextTextsService, type SpaceSessionContext } from "@actspace/shared";
import { AUTO_REVIEW_SERVICE } from "@actspace/auto-review";
import { reviewSessionAction } from "./review-session-action.js";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { CONTEXT_ASSEMBLY_SERVICE, CONTEXT_ASSEMBLY_SERVICE_ID, type ContextAgentRole } from "@actspace/context-assembly";
import type { ContributorRegistry, PromptContributor } from "@actspace/prompt";
import { PROMPT_HOST_PORT, PROMPT_RUNTIME_SERVICE, type ScriptingFacts } from "@actspace/prompt";
import type { RUN_FACTORY, RunFactory } from "@actspace/agent-service";
import { AgentLoop } from "@actspace/agent-loop";
import { buildEnginePrompt, canReadEngineRecord, createEnginePromptState, createEngineChildLoop, runEngineTurn, type EngineApprovalPort, type EngineEntrance, type EngineLiveEvent, type EngineSupplementPort, type EngineTurnInput } from "@actspace/engine-runner";
import { createEngineDetector, startEngine, type EngineId } from "@actspace/engine-driver";
import { REMOTE_HAND_SERVICE, type RemoteHandViewer } from "@actspace/tool-remote-hand";
import { LOCAL_ENTRANCE_SERVICE } from "@actspace/local-entrance";
import { TOOL_SPACE_BOARD_VIEW, TOOL_SPACE_ENGINE_AVAILABILITY, TOOL_SPACE_SPACE_VIEW } from "@actspace/tool-space";
import type { AgentLoopAssembly } from "@actspace/agent-loop";
import { AGENT_REGISTRY_SERVICE, MAIN_AGENT_DESCRIPTOR, MainAgentInbox, resolveMainAgentPreset, activateAgentFormTools, agentFormForRegisteredTools, allowedAgentModeTools, isCustomPluginId } from "@actspace/agent";
import type { AgentForm, AgentSubject } from "@actspace/agent";
import { type AgentScope, scopeContext } from "@actspace/scope";
import { LLM_SERVICE } from "@actspace/llm-service";
// 引 `/plugin` 这个入口：从包的根入口引，会把内核用不到的清单定义一起带进来。
import { COMPACTION_RUNTIME_SERVICE } from "@actspace/context-compaction/plugin";
import { getService, provideService, requireService, type CordisContext, type ServiceOf } from "@actspace/cordis-adapter";
import { resolveSessionWorkspaceRoot } from "@actspace/session-journal";
import { isBashLogReadPath, isSessionTranscriptReadPath, type TranscriptReadAccess } from "@actspace/session-transcript";
import type { SessionHandle } from "@actspace/session-persistence";
import { PROCESS_HOST_PORT, type ProcessHostGrant, HOST_READABLE_FILES_SERVICE, HOST_WRITABLE_ROOTS_SERVICE, HostReadableFiles, TOOL_RUNTIME_SERVICE, type ToolRuntimeContract } from "@actspace/tool-runtime";
import { projectPermissionMode, applySessionGrantEvent } from "@actspace/session-projection";
import { isBackgroundWake } from "@actspace/shared/runtime-v2";
import { AGENT_FACTORY_SERVICE, AGENT_RUNTIME_HOST_PORT, FACTORY_ROSTER_SERVICE, SESSION_RUNTIME_HOST_PORT, SESSION_RUNTIME_SERVICE } from "../service-keys.js";
import { createSubagentMessages, isExternalRecordPath, isSubagentBlockedTool, type ChildLoop, type ChildLoopInput } from "@actspace/subagent";

const PURPOSE_ROUTE_IDS = new Set(["utility", "auto-review"]);
const CONSUMER = "Agent factory plugin";
type AgentRole = ContextAgentRole;

export type AgentFactoryService = {
  readonly runFactory: RunFactory;
  readonly activeSessions: ReadonlyMap<string, import("@actspace/session-persistence").SessionHandle>;
  readonly createSubagentLoop: (input: ChildLoopInput) => ChildLoop | Promise<ChildLoop>;
};

export const inject = Object.freeze([
  "actspace.host.agent",
  "agent.registry",
  "session.runtime",
  "llm.service",
  "tools.runtime",
  "prompt.runtime",
  "context.engine",
  "context.texts",
  CONTEXT_ASSEMBLY_SERVICE_ID,
]);

/** A path check that can also take the reading Session and the roster: an Agent's Session reads only transcripts of Sessions its own Agent owns. */
export type HostReadablePath = (canonicalPath: string, access?: TranscriptReadAccess) => boolean;

/**
 * Files an agent may read without a workspace-scope approval: Session transcripts,
 * background Bash logs, and the exact files another plugin added (external subagent records).
 * Journals and the directories around these files stay gated.
 * With `access`, a transcript is free to read only when the reading Session is a base Session (it has no owner) or
 * the transcript's Session has the same owner; another Agent's transcript goes back to the normal approval.
 */
export function composeHostReadablePath(dataRoot: string | undefined, files: HostReadableFiles): HostReadablePath {
  return (canonicalPath, access) => (dataRoot !== undefined && (isSessionTranscriptReadPath(dataRoot, canonicalPath, access) || isBashLogReadPath(dataRoot, canonicalPath))) || files.has(canonicalPath);
}

/**
 * Per Session: the Host-readable files plus the session logs of the external subagents in its tree,
 * read from the main Session's subagent records (a subagent's own Session has none), so they survive
 * a Harness reload or an app restart.
 */
export function composeSessionReadablePath(
  isHostReadablePath: HostReadablePath,
  getOpen: (sessionId: string) => SessionHandle | undefined,
  isRecordPath: (root: SessionHandle, canonicalPath: string) => boolean = isExternalRecordPath,
  /** The roster, read per check (it may not be provided on every Host): without it every Session keeps the base behavior. */
  owners?: () => TranscriptReadAccess["owners"] | undefined,
): (session: SessionHandle) => (canonicalPath: string) => boolean {
  return session => canonicalPath => {
    const lineage = session.header.lineage;
    const roster = owners?.();
    // A subagent reads as the Agent of the Session it was delegated from.
    const rootId = lineage?.origin === "delegation" ? lineage.parentSessionId : session.header.sessionId;
    if (isHostReadablePath(canonicalPath, roster === undefined ? undefined : { sessionId: rootId, owners: roster })) return true;
    const root = lineage?.origin === "delegation" ? getOpen(lineage.parentSessionId) : session;
    if (root !== undefined && isRecordPath(root, canonicalPath)) return true;
    // 外部引擎的记录文件：只放运行器登记过的精确路径，读的会话是它自己、同一个 Space 的成员，或派出插件任务的主会话（规范第 8 节）。
    return canReadEngineRecord(canonicalPath, { sessionId: session.header.sessionId, ...(session.header.space ? { spaceId: session.header.space.spaceId } : {}) });
  };
}

/**
 * The coordinator keeps its Space's AGENTS.md up to date (its prompt gives it the path), and that file is outside the
 * workspace: reading and writing this one file need no scope approval. Only the coordinator's own session of a Space
 * that is not archived; never a delete, never another file of the Space directory, never a member or a child session.
 */
export function coordinatorInstructionsPath(
  session: Pick<SessionHandle, "header">,
  contextOf: (sessionId: string) => Pick<SpaceSessionContext, "role" | "archived" | "instructionsPath"> | undefined,
): (canonicalPath: string, access: "read" | "write" | "delete") => boolean {
  let known: { readonly path: string; readonly canonical: string } | undefined;
  return (canonicalPath, access) => {
    if (access === "delete" || session.header.lineage) return false;
    const info = contextOf(session.header.sessionId);
    if (info?.role !== "coordinator" || info.archived || info.instructionsPath === undefined) return false;
    if (known?.path !== info.instructionsPath) {
      // The file may not exist yet; the Space directory does. A link in place of the file never matches: file tools resolve it first.
      try { known = { path: info.instructionsPath, canonical: nodePath.join(realpathSync(nodePath.dirname(info.instructionsPath)), nodePath.basename(info.instructionsPath)) }; }
      catch { return false; }
    }
    return canonicalPath === known.canonical;
  };
}

const REMOTE_HAND_PLUGIN_ID = "actspace.tool-remote-hand";
/** The plugins whose tools start or message subagents. */
const SUBAGENT_PLUGIN_IDS: ReadonlySet<string> = new Set(["actspace.subagent-tools", "actspace.subagent-codex", "actspace.subagent-claude-code"]);

/**
 * The part of the form a main Session gets for its Space role. The coordinator has no subagent tools (it dispatches to
 * Space members); leaving them out of its scope removes them from the model's tool list and refuses calls by name.
 * Background task tools are a different plugin and stay.
 */
export function mainAgentFormFor(form: AgentForm, viewer: RemoteHandViewer, remoteHandVisible: boolean): AgentForm {
  const members = form.members.filter(member =>
    (remoteHandVisible || member.id !== REMOTE_HAND_PLUGIN_ID) && (viewer.kind !== "coordinator" || !SUBAGENT_PLUGIN_IDS.has(member.id)));
  return members.length === form.members.length ? form : { ...form, members };
}

export type MainToolVisibility = {
  readonly visible: (definition: { readonly name: string; readonly pluginId: string }) => boolean;
  /** 筛选依据变了（总开关、成员进出）：再同步一次，下一步生效。返回取消函数。 */
  readonly onChange?: (listener: () => void) => () => void;
};

/**
 * The main agent's tools in its scope: the Host-declared form members, custom plugins' tools, and the tools of
 * members that register at run time. Only dynamic and custom tools follow registry changes.
 */
export function registerMainAgentTools(form: AgentForm, scope: AgentScope, tools: ToolRuntimeContract, visibility?: MainToolVisibility): void {
  // The Host form lists every plugin the Host knows; this Harness fills the part of it that it actually loaded.
  activateAgentFormTools(agentFormForRegisteredTools(form, tools), scope, tools);
  const dynamicOwners = new Set(form.members.filter(member => member.dynamicTools === true).map(member => member.id));
  const custom = new Map<string, { pluginId: string; remove: () => void }>();
  const sync = () => {
    if (scope.disposer.state !== "active") return;
    const present = new Map(tools.registry.listRegisteredDefinitions()
      .filter(definition => isCustomPluginId(definition.pluginId) || (dynamicOwners.has(definition.pluginId) && (visibility?.visible(definition) ?? true)))
      .map(definition => [definition.name, definition.pluginId]));
    for (const [name, entry] of custom) {
      if (present.get(name) === entry.pluginId) continue;
      entry.remove();
      custom.delete(name);
    }
    for (const [name, pluginId] of present) {
      if (custom.has(name) || scope.tools.localEntries().some(entry => entry.id === name)) continue;
      custom.set(name, { pluginId, remove: scope.tools.register({ id: name, owner: pluginId, value: pluginId }) });
    }
  };
  sync();
  scope.disposer.add(tools.registry.onChange(sync));
  const stopVisibility = visibility?.onChange?.(sync);
  if (stopVisibility !== undefined) scope.disposer.add(stopVisibility);
}

function createAgentFactory(ctx: CordisContext, hostReadableFiles: HostReadableFiles, harnessId?: string): AgentFactoryService {
  const host = requireService(ctx, AGENT_RUNTIME_HOST_PORT, CONSUMER);
  const registry = requireService(ctx, AGENT_REGISTRY_SERVICE, CONSUMER);
  const sessions = requireService(ctx, SESSION_RUNTIME_SERVICE, CONSUMER);
  const llm = requireService(ctx, LLM_SERVICE, CONSUMER);
  const tools = requireService(ctx, TOOL_RUNTIME_SERVICE, CONSUMER);
  const prompt = requireService(ctx, PROMPT_RUNTIME_SERVICE, CONSUMER);

  const texts = requireService(ctx, serviceKey<ContextTextsService>(CONTEXT_TEXTS_SERVICE_ID), CONSUMER);
  const engine = requireService(ctx, CONTEXT_ENGINE_SERVICE, CONSUMER);
  const assembly = requireService(ctx, CONTEXT_ASSEMBLY_SERVICE, CONSUMER);
  const activeSessions = new Map<string, import("@actspace/session-persistence").SessionHandle>();

  // Which sources an agent gets, and which tool results feed context state, is what the context plugins registered for its role.
  const createSources = (scope: AgentScope, agent: import("@actspace/agent").AgentDescriptor, workspaceRoot: string, role: AgentRole) => {
    const commands = tools.registry.listDefinitions().filter(tool => tool.name === "pwsh" || tool.name === "bash");
    const scripting = commands.length ? scriptingFacts(getService(ctx, PROCESS_HOST_PORT), commands.some(tool => tool.name === "pwsh")) : undefined;
    return assembly.sourcesFor(role, { scope, scopeId: scope.identity.scopeId, agent, host: host.host, workspaceRoot, prompt, ...(scripting === undefined ? {} : { scripting }) });
  };
  const observeContextToolResult = (session: SessionHandle, event: import("@actspace/session-journal").SessionEventEnvelopeV1) => assembly.observeToolResult(session, event);
  const extensions = (sessionId: string, scopeId: string, kind: "main" | "subagent") => () => getService(ctx, PROMPT_HOST_PORT)?.extensions?.list(sessionId, scopeId, kind) ?? [];
  // A fork keeps its parent's system prompt (agent-subagent-runtime.md「Fork」): the sections plugins registered for the parent main session,
  // plus whatever is registered for the fork's own scope.
  const forkExtensions = (session: import("@actspace/session-persistence").SessionHandle, scopeId: string) => {
    const parentId = session.header.lineage?.parentSessionId ?? session.header.sessionId;
    const parent = extensions(parentId, scopeId, "main"), own = extensions(session.header.sessionId, scopeId, "subagent");
    return () => [...parent(), ...own()];
  };

  const sessionDataRoot = getService(ctx, SESSION_RUNTIME_HOST_PORT)?.dataRoot;
  const isHostReadablePath = composeHostReadablePath(sessionDataRoot, hostReadableFiles);
  // The roster is a Host service every Harness shares; read it per check, after it started (it cannot inject `agent.runtime`, so it is not read at construction).
  const readableFor = composeSessionReadablePath(isHostReadablePath, id => sessions.getOpen(id), undefined, () => getService(ctx, FACTORY_ROSTER_SERVICE));
  // Plugin edits keep their original delegation owner. Only forks share script directories.
  const writableFor = (session: SessionHandle) => {
    const { sessionId, lineage } = session.header;
    const owner = lineage?.origin === "delegation" ? lineage.parentSessionId : sessionId;
    const isSpaceInstructions = coordinatorInstructionsPath(session, id => getService(ctx, TOOL_SPACE_SPACE_VIEW)?.sessionContext(id));
    return (canonicalPath: string, access: "read" | "write" | "delete") =>
      getService(ctx, HOST_WRITABLE_ROOTS_SERVICE)?.has(canonicalPath, access, owner) === true ||
      isSessionScriptPath(getService(ctx, PROCESS_HOST_PORT)?.scratch, sessionId, canonicalPath, access) ||
      isSpaceInstructions(canonicalPath, access);
  };
  const limits = new WeakMap<SessionHandle, import("@actspace/shared/runtime-v2").PermissionMode>();
  const toolEnvironmentFor = (session: import("@actspace/session-persistence").SessionHandle) => {
    activeSessions.set(session.header.sessionId, session);
    const configuredMode = host.toolEnvironment.permissionMode;
    const parent = session.header.lineage?.origin === "delegation" ? sessions.getOpen(session.header.lineage.parentSessionId) : session;
    const binding = parent?.header.space?.binding;
    return Object.freeze({
      ...host.toolEnvironment,
      remoteHandViewer: () => handViewerOf(session),
      isHostReadablePath: readableFor(session),
      isHostWritablePath: writableFor(session),
      autoReview: async (input: import("@actspace/tool-runtime").AutoReviewInput) => {
        const reviewer = getService(ctx, AUTO_REVIEW_SERVICE);
        if (!reviewer) throw new Error("Auto reviewer unavailable");
        return reviewSessionAction(session, reviewer, input);
      },
      contextGeneration: session.journal.surface.replaceGeneration,
      // Read when an approval request is built: the Agent that owns this Session (none for a base session).
      ownerAgentId: () => sessionAgentOwner(ownerOfSession(session)),
      workspaceRoot: resolveSessionWorkspaceRoot(session.header, session.journal, host.workspaceRoot),
      permissionMode: () => {
        const mode = stricter(limits.get(session) ?? "full-access", host.toolEnvironment.permissionModeExplicit
          ? (typeof configuredMode === "function" ? configuredMode() : configuredMode ?? "default")
          : projectPermissionMode(session.journal.latestEvents(["permission/mode-set"])));
        if (!binding || !parent) return mode;
        // One header and the latest permission event, independent of transcript size.
        const memberMode = projectPermissionMode(parent.journal.latestEvents(["permission/mode-set"]));
        return stricter(mode, stricter(memberMode, sessions.memberPolicy?.()?.ceiling(binding) ?? "default"));
      },
      subscribePermissionMode: (listener: () => void) => host.toolEnvironment.permissionModeExplicit
        ? (host.toolEnvironment.subscribePermissionMode?.(listener) ?? (() => undefined))
        : sessions.subscribeProjection(update => {
          if (update.sessionId === session.header.sessionId && update.event.type === "permission/mode-set") listener();
        }),
      memberApproval: !!binding,
      sessionGrants: () => host.toolEnvironment.sessionGrantCapability ? activeGrants(session) : [],
    });
  };

  if (host.agentForm === undefined) throw new Error("Agent factory plugin requires actspace.host.agent.agentForm.");
  // Only inspect the current session header and the active Space index, never the transcript.
  const handViewerOf = (session: SessionHandle): RemoteHandViewer => {
    if (session.header.lineage?.origin === "delegation" || session.header.space?.binding) return { kind: "none" };
    const info = getService(ctx, TOOL_SPACE_SPACE_VIEW)?.sessionContext(session.header.sessionId) ?? session.header.space;
    if (!info) return { kind: "ordinary" };
    return info.role === "coordinator" ? { kind: "coordinator", spaceId: info.spaceId } : { kind: "none" };
  };
  const registerMainTools = (scope: AgentScope, session: SessionHandle, child = false) => {
    const viewer = handViewerOf(session);
    const remoteHandVisible = !child && getService(ctx, REMOTE_HAND_SERVICE)?.visibleTo(viewer) === true;
    registerMainAgentTools(mainAgentFormFor(host.agentForm!, viewer, remoteHandVisible), scope, tools);
  };

  /**
   * A child Loop. `subagent`: its own descriptor, child prompt extensions and every allowed tool.
   * `fork`: the main agent's descriptor, prompt extensions and tool scope, limited to the parent's
   * visible tools except remote_hand. Both run without approval.
   */
  const createLoop = async ({ session, scope, descriptor, role, allowedToolNames, signal, agentId }: {
    readonly session: import("@actspace/session-persistence").SessionHandle;
    readonly scope: AgentScope;
    readonly descriptor: import("@actspace/agent").AgentDescriptor;
    readonly role: "subagent" | "fork";
    readonly allowedToolNames?: readonly string[];
    readonly signal?: AbortSignal;
    readonly agentId?: string;
  }): Promise<AgentLoop> => {
    allowedToolNames = allowedToolNames?.filter(name => name !== "remote_hand");
    scope.disposer.add(sessions.registerExternal(session));
    scope.disposer.add(() => { activeSessions.delete(session.header.sessionId); });
    const workspaceRoot = resolveSessionWorkspaceRoot(session.header, session.journal, host.workspaceRoot);
    const subject: AgentSubject = Object.freeze({ agentId: agentId ?? scope.agentId, scopeId: scope.identity.scopeId, descriptorId: descriptor.id });
    // A subagent cannot ask for approval or start background work; it reuses its parent's session grants without adding any.
    // A fork inherits the parent's local tools; the ones a subagent may not run fail when called.
    const scopedToolEnvironment = (activeSession: import("@actspace/session-persistence").SessionHandle) => {
      const { approvalBroker: _approvalBroker, ...environment } = toolEnvironmentFor(activeSession);
      const parentId = activeSession.header.lineage?.parentSessionId;
      return {
        ...environment,
        remoteHandViewer: (): RemoteHandViewer => ({ kind: "none" }),
        approvalUnavailableMessage: createSubagentMessages((id, variables) => texts.get(id, variables)).SUBAGENT_APPROVAL_UNAVAILABLE,
        backgroundAllowed: false,
        blockedToolMessage: (name: string) => isSubagentBlockedTool(name) ? createSubagentMessages((id, variables) => texts.get(id, variables)).blockedTool(name) : undefined,
        sessionGrantCapability: false,
        ...(parentId === undefined || !host.toolEnvironment.sessionGrantCapability ? {} : { sessionGrantOwner: { sessionId: parentId, agentId: `main:${parentId}` } }),
        sessionGrants: () => {
          const parent = parentId === undefined ? undefined : sessions.getOpen(parentId);
          return parent && host.toolEnvironment.sessionGrantCapability ? activeGrants(parent) : [];
        },
      };
    };
    if (role === "fork") {
      registerMainTools(scope, session, true);
      // The parent's system prompt and conversation name the parent's scratch directory; the fork keeps both, so it works there.
      const parentId = session.header.lineage?.parentSessionId;
      const shared = parentId === undefined ? undefined : getService(ctx, PROCESS_HOST_PORT)?.scratch?.share(session.header.sessionId, parentId);
      if (shared !== undefined) scope.disposer.add(shared);
    }
    const binding = tools.bindAgentScope(session.header.sessionId, subject.agentId, () => new Set(allowedToolNames ?? []));
    scope.disposer.add(binding.dispose);
    const loop = new AgentLoop({ contextSources: createSources(scope, descriptor, workspaceRoot, role), contextExtensions: role === "fork" ? forkExtensions(session, scope.identity.scopeId) : extensions(session.header.sessionId, scope.identity.scopeId, "subagent"), observeContextToolResult, createContextEngine: options => engine.create({ ...options, texts }), getText: (id, variables) => texts.get(id, variables), descriptor, scope, agentSubject: subject, session, inbox: new MainAgentInbox(session), llm, tools, toolEnvironment: scopedToolEnvironment, toolScopeToken: binding.token, compositionDigest: host.compositionDigest, hostCapabilityDigest: host.hostCapabilityDigest, host: host.host, ...(allowedToolNames === undefined ? {} : { allowedToolNames: new Set(allowedToolNames) }), compaction: engine.compaction, onLiveEvent: host.onLiveEvent, context: scopeContext(ctx, scope.scopeKey, scope.disposer) });
    if (signal !== undefined) {
      const abort = () => loop.abort(typeof signal.reason === "string" ? signal.reason : "parent-abort");
      if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
      scope.disposer.add(() => signal.removeEventListener("abort", abort));
    }
    return loop;
  };

  // 用途路由（轻量任务、自动审批、探索）不能拿来跑主 Agent。
  const mainRouteId = (): string => {
    const routes = llm.routes.list();
    const route = routes.find(route => route.routeId === MAIN_AGENT_DESCRIPTOR.routeId)
      ?? routes.find(route => !PURPOSE_ROUTE_IDS.has(route.routeId));
    return route?.routeId ?? MAIN_AGENT_DESCRIPTOR.routeId;
  };

  const createMainAgent = async (session: import("@actspace/session-persistence").SessionHandle, run: {
    readonly scope: AgentScope;
    readonly budget?: Parameters<RunFactory["create"]>[0]["budget"];
    readonly inputSource: import("@actspace/agent-loop").LoopInputSource;
    readonly mode: import("@actspace/shared/runtime-v2").RuntimeAgentMode;
  }): Promise<AgentLoopAssembly> => {
    resolveMainAgentPreset(session.header.createdWith.presetId);
    const descriptor = Object.freeze({ ...MAIN_AGENT_DESCRIPTOR, routeId: mainRouteId() });
    const agentId = `main:${session.header.sessionId}`;
    const scope = run.scope.child(agentId);
    try {
      registerMainTools(scope, session);
      const binding = tools.bindAgentScope(session.header.sessionId, agentId, () => {
        const scoped = new Set(scope.tools.entries().map(entry => entry.id));
        return allowedAgentModeTools(run.mode, tools.registry.listDefinitions().filter(definition => scoped.has(definition.name)));
      });
      scope.disposer.add(binding.dispose);
      const subject: AgentSubject = Object.freeze({ agentId, scopeId: scope.identity.scopeId, descriptorId: descriptor.id });
      const inbox = new MainAgentInbox(session);
      const workspaceRoot = resolveSessionWorkspaceRoot(session.header, session.journal, host.workspaceRoot);
      const loop = new AgentLoop({ contextSources: createSources(scope, descriptor, workspaceRoot, "main"), contextExtensions: extensions(session.header.sessionId, scope.identity.scopeId, "main"), observeContextToolResult, createContextEngine: options => engine.create({ ...options, texts }), getText: (id, variables) => texts.get(id, variables), descriptor, scope, agentSubject: subject, session, inbox, inputSource: run.inputSource, modeRuntime: async mode => { const compaction = getService(ctx, COMPACTION_RUNTIME_SERVICE); return { compaction: mode === "chat" && compaction ? engine.compaction.withStrategy(compaction.withTriggerRatio(host.chatCompactionTriggerRatio ?? (() => 0.8))) : engine.compaction }; }, llm, tools, toolEnvironment: activeSession => {
        const environment = toolEnvironmentFor(activeSession);
        const broker = environment.approvalBroker;
        return !broker || (!run.budget && !environment.memberApproval) ? environment : { ...environment, approvalBroker: {
          isRecorded: broker.isRecorded?.bind(broker),
          requestApproval: async (request, signal) => {
            // The decision transaction can outlive this process. Persist the
            // matching question before making it visible to either device.
            if (environment.memberApproval) await activeSession.flush();
            run.budget?.waitForApproval(request.requestId);
            try { return await broker.requestApproval(request, signal); }
            finally { run.budget?.settleApproval(request.requestId); }
          },
        } };
      }, toolScopeToken: binding.token, compositionDigest: host.compositionDigest, hostCapabilityDigest: host.hostCapabilityDigest, host: host.host, onLiveEvent: host.onLiveEvent, context: scopeContext(ctx, scope.scopeKey, scope.disposer) });
      activeSessions.set(session.header.sessionId, session);
      const unpublish = registry.publish({ agentId: `main:${session.header.sessionId}`, descriptor, scope, session, dispose: async () => { loop.quiesce(); activeSessions.delete(session.header.sessionId); await scope.dispose(); } }, harnessId === undefined ? undefined : { harnessId });
      return Object.freeze({ descriptor, scope, subject, session, inbox, loop, dispose: async () => { unpublish(); loop.quiesce(); activeSessions.delete(session.header.sessionId); await scope.dispose(); } });
    } catch (error) {
      activeSessions.delete(session.header.sessionId);
      await scope.dispose().catch(() => undefined);
      throw error;
    }
  };

  const ownerOfSession = (session: SessionHandle): string | undefined => { try { return sessions.snapshot(session).ownerAgentId; } catch { return undefined; } };

  /** 引擎一轮用到的权限和审批：按会话的权限模式，审批走现有的审批通道，「替我审批」先交自动审批（规范第 11 节）。 */
  const enginePorts = (session: SessionHandle, budget: Parameters<RunFactory["create"]>[0]["budget"] | undefined, approvalSessionId?: string): Pick<EngineTurnInput, "permissionMode" | "subscribePermissionMode" | "memberApproval"> & { readonly approval: EngineApprovalPort } => {
    const environment = toolEnvironmentFor(session);
    const broker = environment.approvalBroker;
    // 子会话的权限模式只在派出时抄一次；审批卡在主会话里，中途切换也要读主会话的。
    const parent = approvalSessionId === undefined ? undefined : sessions.getOpen(approvalSessionId);
    const permission = parent === undefined ? environment : toolEnvironmentFor(parent);
    return {
      permissionMode: () => { const mode = typeof permission.permissionMode === "function" ? permission.permissionMode() : permission.permissionMode; return mode === "auto-review" || mode === "full-access" ? mode : "default"; },
      subscribePermissionMode: permission.subscribePermissionMode,
      memberApproval: permission.memberApproval,
      approval: {
        ...(broker === undefined ? {} : { broker: async (request, signal) => {
          budget?.waitForApproval(request.requestId);
          try { return await broker.requestApproval(approvalSessionId === undefined ? request : { ...request, sessionId: approvalSessionId }, signal); } finally { budget?.settleApproval(request.requestId); }
        } }),
        autoReview: async review => { const outcome = await environment.autoReview!({ callId: review.callId, ...(review.model === undefined ? {} : { model: review.model }), workspaceRoot: review.workspaceRoot, action: review.action, signal: review.signal }); return { approved: outcome.approved, ...(outcome.reason ? { reason: outcome.reason } : {}) }; },
      },
    };
  };

  /**
   * 外部引擎 Agent 的一轮（规范第 5 节）：不开 ActSpace 的循环，交给运行器；引擎不可用时这一轮失败并写明原因，不退回 ActSpace 的循环。
   */
  // 引擎检测缓存和「给过什么提示」的记录由这个插件持有，不放在包的模块里（插件副本里模块是另一份）。
  const engineDetector = createEngineDetector();
  const enginePromptState = createEnginePromptState();
  const createEngineRun = (input: Parameters<RunFactory["create"]>[0], agentId: string, engineId: EngineId, engineModel: { readonly model?: string; readonly effort?: string } | undefined): ReturnType<RunFactory["create"]> => {
    const session = input.session;
    const workspaceRoot = resolveSessionWorkspaceRoot(session.header, session.journal, host.workspaceRoot);
    const ports = enginePorts(session, input.budget);
    const supplements: EngineSupplementPort = {
      has: () => input.hasPendingSupplements(),
      claim: async () => (await input.claimSupplements()).tasks.map(task => ({ id: task.taskId, content: taskContent(task.content) })),
    };
    const entranceService = getService(ctx, LOCAL_ENTRANCE_SERVICE);
    const entrance: EngineEntrance | undefined = entranceService === undefined ? undefined : { address: entranceService.address, cliBinDir: entranceService.cliBinDir, issueToken: sessionId => entranceService.issueToken(sessionId) };
    const spaces = getService(ctx, TOOL_SPACE_SPACE_VIEW), board = getService(ctx, TOOL_SPACE_BOARD_VIEW);
    return Promise.resolve({
      execute: async () => {
        input.signal.throwIfAborted();
        const result = await runEngineTurn({
          session, engine: engineId, ...(engineModel === undefined ? {} : { engineModel }), agentId, mode: input.configuration.mode,
          agentRunId: input.runId, messageId: input.initial.taskId, content: taskContent(input.initial.content), wake: isBackgroundWake(input.initial.content),
          signal: input.signal, cwd: workspaceRoot, supplements, ...ports,
          driver: { detect: engine => engineDetector.detect(engine), start: startEngine },
          prompt: async () => spaces === undefined || board === undefined ? undefined : buildEnginePrompt(session.header.sessionId, { spaces, board, state: enginePromptState, getText: (id, variables) => texts.get(id, variables) }),
          ...(entrance === undefined ? {} : { entrance }),
          live: (event: EngineLiveEvent) => { host.onLiveEvent?.({ ...event, workspaceRoot } as never); },
        });
        return { outcome: result.reason === "aborted" ? "cancelled" : result.reason === "completed" ? "completed" : "failed", value: result };
      },
      dispose: async () => { activeSessions.delete(session.header.sessionId); },
    });
  };

  /**
   * 插件形式（`agent_claude_code`、`agent_codex`）的子会话：包成子智能体管理器要的四个方法。
   * 模型用名册里同一个 Agent 的 `engineModel`；权限跟会话，审批请求挂在派出它的主会话上，用户在主会话里看到。
   */
  const createEngineChild = async (input: Extract<ChildLoopInput, { readonly role: "engine" }>): Promise<ChildLoop> => {
    const { session, scope, signal } = input;
    scope.disposer.add(sessions.registerExternal(session));
    scope.disposer.add(() => { activeSessions.delete(session.header.sessionId); });
    const agentId = BUILTIN_ENGINE_AGENT_IDS[input.engine];
    const record = await getService(ctx, FACTORY_ROSTER_SERVICE)?.get(agentId).catch(() => null);
    const ports = enginePorts(session, undefined, session.header.lineage?.parentSessionId);
    const loop = createEngineChildLoop({
      session, engine: input.engine, agentId, cwd: input.cwd, mode: "agent", signal, ...ports,
      ...(record?.engineModel === undefined ? {} : { engineModel: record.engineModel }),
      live: (event: EngineLiveEvent) => { host.onLiveEvent?.({ ...event, workspaceRoot: input.cwd } as never); },
    });
    return loop;
  };

  const runFactory: RunFactory = {
    create: async input => {
      if (!input.session.header.space?.binding && input.initial.submissionId?.startsWith("restart:") && input.configuration.permissionMode) limits.set(input.session, input.configuration.permissionMode);
      else limits.delete(input.session);
      const owner = ownerOfSession(input.session);
      const record = owner === undefined ? undefined : await getService(ctx, FACTORY_ROSTER_SERVICE)?.get(owner).catch(() => null);
      if (owner !== undefined && record?.engine !== undefined) return createEngineRun(input, owner, record.engine, record.engineModel);
      if (record?.server) throw new Error("远程成员必须通过所属 Space 发起调用。");
      const assembly = await createMainAgent(input.session, { scope: input.scope, mode: input.configuration.mode, budget: input.budget, inputSource: {
        hasPending: () => input.hasPendingSupplements(),
        claim: async () => {
          const consumed = await input.claimSupplements();
          if (consumed.tasks.length) host.toolEnvironment.runScope?.supplement(consumed.tasks.map(task => task.taskId));
          return { messageIds: consumed.tasks.map(task => task.taskId), configuration: consumed.configuration };
        },
      } });
      const abort = () => assembly.loop.abort(typeof input.signal.reason === "string" ? input.signal.reason : "host-abort");
      input.signal.addEventListener("abort", abort);
      return {
        execute: async () => {
          input.signal.throwIfAborted();
          const run = () => assembly.loop.runTurn({ ...input.configuration, content: taskContent(input.initial.content), messageId: input.initial.taskId, agentRunId: input.runId, ...(isBackgroundWake(input.initial.content) ? { wake: true } : {}) });
          const scope = host.toolEnvironment.runScope;
          const result = !scope ? await run() : await scope.run({
            sessionId: input.session.header.sessionId, taskId: input.initial.taskId, agentRunId: input.runId, signal: input.signal,
            main: sessionAgentOwner(owner) === undefined && !input.session.header.lineage && !input.session.header.space && !isBackgroundWake(input.initial.content),
          }, run);
          return { outcome: result.reason === "aborted" ? "cancelled" : result.reason === "completed" ? "completed" : "failed", value: result };
        },
        dispose: async () => {
          input.signal.removeEventListener("abort", abort);
          assembly.loop.quiesce();
          await assembly.loop.waitForIdle();
          await assembly.dispose();
        },
      };
    },
  };

  const service: AgentFactoryService = Object.freeze({
    runFactory,
    activeSessions,
    // Subagents run on the main route; the model of each activation comes from runTurn.
    // A fork keeps the main descriptor: it is part of the system prompt (the `core/agent-descriptor` model fact).
    createSubagentLoop: input => {
      if (input.role === "engine") return createEngineChild(input);
      const { session, scope, description, allowedToolNames, maxSteps, signal, agentId } = input;
      if (input.role === "fork") return createLoop({ session, scope, signal, agentId, allowedToolNames, role: "fork", descriptor: Object.freeze({ ...MAIN_AGENT_DESCRIPTOR, routeId: mainRouteId() }) });
      const { preset } = input;
      return createLoop({ session, scope, signal, agentId, allowedToolNames, role: "subagent", descriptor: Object.freeze({ id: `actspace.subagent.${preset}`, version: 2, kind: "subagent", description: `Subagent (${preset}): ${description}`, presetId: `actspace.subagent.${preset}`, routeId: mainRouteId(), model: MAIN_AGENT_DESCRIPTOR.model, maxSteps }) });
    },
  });
  provideService(ctx, AGENT_FACTORY_SERVICE, service);
  // 「拉外部引擎 Agent 进 Space」前问它在这台电脑上能不能用（tool-space 的 `add_member` 读）。
  provideService(ctx, TOOL_SPACE_ENGINE_AVAILABILITY, {
    availability: async engine => {
      if (engine !== "claude-code" && engine !== "codex") return { available: false, reason: `不认识的引擎 ${engine}` };
      const status = await engineDetector.detect(engine);
      return { available: status.available, ...(status.reason === undefined ? {} : { reason: status.reason }) };
    },
  });
  return service;
}

export function createModeContributorActivation(
  scope: AgentScope,
  registry: ContributorRegistry,
  resolve: (key: "chat" | "workspace") => Promise<readonly PromptContributor[]>,
): (mode: "chat" | "plan" | "agent") => Promise<void> {
  let active: { key: "chat" | "workspace"; remove: readonly (() => void)[]; values: readonly PromptContributor[] } | undefined;
  return async mode => {
    const key = mode === "chat" ? "chat" : "workspace";
    if (active?.key === key) return;
    const values = await resolve(key);
    const previous = active;
    for (const remove of previous?.remove ?? []) remove();
    const remove: Array<() => void> = [];
    try {
      for (const contributor of values) remove.push(registry.register(scope, contributor));
      active = { key, remove, values };
    } catch (error) {
      for (const undo of remove.reverse()) undo();
      if (previous !== undefined) active = { ...previous, remove: previous.values.map(value => registry.register(scope, value)) };
      throw error;
    }
  };
}

/** Harness entry: publish the structural one-Run factory from this isolated service tree. */
export type AgentFactoryConfig = {
  /** Set by the Host for each Harness copy: the Harness this factory belongs to; recorded on the Agents it publishes. */
  readonly harnessId?: string;
};

export function apply(ctx: CordisContext, config: AgentFactoryConfig = {}): void {
  const hostReadableFiles = new HostReadableFiles();
  provideService(ctx, HOST_READABLE_FILES_SERVICE, hostReadableFiles);
  const factory = createAgentFactory(ctx, hostReadableFiles, config.harnessId);
  // 这一处按 id 注册：`RUN_FACTORY` 的定义在 Host 一侧的 `@actspace/agent-service`，值引用会把那个包打进 Harness 内核。
  // 类型仍然按定义检查（`typeof RUN_FACTORY` 只用到类型）；id 写错时 Host 取不到工厂，任何一次 Run 都起不来。
  ctx.provide?.("agent.run-factory", factory.runFactory satisfies ServiceOf<typeof RUN_FACTORY>);
}

function taskContent(content: import("@actspace/shared/runtime-v2").RuntimeJsonValue) {
  return content && typeof content === "object" && !Array.isArray(content) && "kind" in content && content.kind === "composer-task" ? content.prepared : content;
}

const SESSION_GRANTS = Symbol.for("actspace.session-grants");
function activeGrants(session: import("@actspace/session-persistence").SessionHandle) {
  return session.journal.project(SESSION_GRANTS, () => [], applySessionGrantEvent).flatMap(item => item.grant && item.revokedAt === null ? [item.grant] : []);
}

/** The file permission engine has already resolved the target or its nearest existing ancestor. */
export function isSessionScriptPath(scratch: ProcessHostGrant["scratch"], sessionId: string, canonicalPath: string, access: "read" | "write" | "delete"): boolean {
  if (!scratch || access === "delete" || !isLexicallyInside(nodePath, scratch.root, canonicalPath, { includeRoot: false })) return false;
  try {
    return isLexicallyInside(nodePath, scratch.directory(sessionId), canonicalPath, { includeRoot: true });
  } catch { return false; }
}

/** Both command tools share the Host scratch directory and Python installation. */
function scriptingFacts(shell: ProcessHostGrant | undefined, powerShell: boolean): ScriptingFacts | undefined {
  const scratchDirectory = shell?.scratch?.directory;
  if (scratchDirectory === undefined) return undefined;
  const python = shell?.python;
  return Object.freeze({
    scratchDirectory, powerShell,
    ...(python === undefined ? {} : { python: Object.freeze({ version: python.version, corePackages: python.corePackages, extensionPackages: python.extensionPackages, extensionInstalled: () => python.extensionSitePackages?.() !== undefined }) }),
  });
}
