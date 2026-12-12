import { createCallExecutor } from "./call-executor.js";
import type { PeerIdentity, PeerPolicy, CallExecutor, HandOperation } from "@actspace/shared/host-protocol";
import { mountGlobalPlugins } from "./plugins/index.js";
import { missing, type Params } from "./plugins/plugin.js";
import type { AgentApplicationContract } from "@actspace/agent-service";
import { HostError, HostRequestError, HOST_METHOD_SPECS, isHostMethod, isHostForwardMethod, type HostMethodRegistration, type HostParams, type HostCapabilities, isRecord, stringParam, type HandEvaluateParams, type HostMethod } from "@actspace/shared/host-protocol";
import type { HostHandPort } from "./hand-port.js";
import type { HostConfig } from "./config.js";
import type { HostRequestContext } from "./server.js";
import type { HostApprovalBroker } from "./approval.js";
import type { HostObservations } from "./observation.js";
import type { HostUploads } from "./uploads.js";
import type { HostDesk } from "./desk.js";
import type { HostSpaceMembers } from "./received.js";

type Published = readonly { id: string; path: string }[];
type Run = (params: Params, context: HostRequestContext) => Promise<unknown>;
type Installed = { version: number; run: Run };
type Registration<M extends HostMethod> = HostMethodRegistration<M, HostRequestContext>;

/** A global plugin gets a registrar, never the resolver or the administration surface. */
export class HostMethodRegistry {
  peerDevices?: () => PeerIdentity[];
  peerHand?: {
    dispatch(peer: PeerIdentity, request: HandOperation, signal: AbortSignal): Promise<unknown>;
    connected(id: string, online: boolean): void;
  };
  peerAccess?: {
    policy(id: string): PeerPolicy;
    remove(id: string): void;
    setExecutor(executor: CallExecutor): void;
    toolsChanged(): void;
  };
  forward?: (params: Params, caller: Pick<HostRequestContext,
    "connectionId" | "deviceId" | "afterReply" | "onClose" | "peer"
  >) => Promise<unknown>;
  #hub?: HostObservations;
  constructor(hub?: HostObservations, private readonly settings?: {readonly revision:string} &
    Partial<Pick<import("@actspace/settings").ServiceSettings, "commitDomain" | "pendingBundle" | "evolution">>) { this.#hub = hub; }
  get pendingBundle() { return this.settings?.pendingBundle; }
  get evolution() { return this.settings?.evolution; }
  get hostId() { return this.#hub?.hostId; }
  commitDomain<T>(expected: string, write: () => Promise<T>, bundle?: {bundle:string; enabled:boolean}) {
    if (!this.settings?.commitDomain) throw new HostError("MISSING_CAPABILITY", "配置写入服务不可用");
    return this.settings.commitDomain(expected, write, bundle);
  }
  #profile?: import("@actspace/cordis-adapter").CordisContext;
  /** The global application mounts before the Host has its full set of ports. */
  bindProfile(ctx: import("@actspace/cordis-adapter").CordisContext) {
    if (this.#profile) throw new Error("Duplicate Host application profile");
    this.#profile = ctx;
    ctx.effect?.(() => () => {
      if (this.#profile === ctx) this.#profile = undefined;
    }, "host.profile");
  }
  ownMethods(name: string, remove: () => void) {
    this.#profile?.effect?.(() => remove, "host.methods." + name);
  }
  readonly #ready = new Set<(roots: Published) => void>();
  onProfileReady(listener: (roots: Published) => void) {
    this.#ready.add(listener);
    return () => { this.#ready.delete(listener); };
  }
  profileReady(roots: Published) { for (const listener of this.#ready) listener(roots); }
  attach(hub: HostObservations) { this.#hub = hub; }
  publish(value: import("@actspace/shared/host-protocol").HostTopicEvent, connectionId?: string) {
    if (connectionId) this.#hub?.publishTo(connectionId, value);
    else this.#hub?.publish("host", value);
  }
  readonly #methods = new Map<HostMethod, Installed>();
  register<M extends HostMethod>(entry: Registration<M>): () => void {
    return this.#install(entry, async (params, context) => entry.handle(entry.parse(params), context));
  }
  add<M extends HostMethod>(method: M, version: number, run: Run) {
    return this.#install({ method, version, capability: method, policy: HOST_METHOD_SPECS[method], callers: ["device"] }, run);
  }
  #install(entry: { method: HostMethod; version: number; capability: HostMethod; policy: typeof HOST_METHOD_SPECS[HostMethod]; callers: readonly string[] }, run: Run) {
    const { method, version, capability, policy, callers } = entry;
    if (method !== capability || policy !== HOST_METHOD_SPECS[method] || callers.length !== 1 || callers[0] !== "device")
      throw new Error(`Invalid method policy: ${method}`);
    if (!isHostMethod(method) || !Number.isSafeInteger(version) || version < 1 ||
        method === "host.hello" || method.startsWith("auth.") || method === "payloads.read") throw new Error(`Invalid method: ${method}`);
    if (this.#methods.has(method)) throw new Error(`Duplicate Host method: ${method}`);
    const record = { version, run: async (raw:Params,caller:HostRequestContext) => {
      if (!caller.deviceId || !caller.connectionId) throw new HostError("UNAUTHENTICATED", "Authenticate first");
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
type SessionLease = { getService(name: string): unknown; release(): void | Promise<void> };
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
  contextHistory?: import("./plugins/context-panel-service.js").ContextPanelHistorySource;
  defaultPermissionMode?(): HandEvaluateParams["permissionMode"];
}
function sessionService(method: HostMethod, params: Params) {
  switch (method) {
    case "sessions.openSideChat": case "sessions.listSideChats": return "side-chat";
    case "tasks.readBackgroundOutput": case "tasks.stopBackground": return "tools.background-tasks";
    case "sessions.interruptSubagent": case "sessions.subagentRecordPath": return "tools.subagents";
    case "sessions.describeContextPanel": case "sessions.listContextPaths":
    case "sessions.listContextEntries": case "sessions.readContextEntry": return "context.engine";
    case "sessions.panel":
      if (params.panel === "context") return "context.engine";
      if (params.panel === "subagents") return "tools.subagents";
      if (params.panel === "background-tasks") return "tools.background-tasks";
  }
  return "actspace.agent.factory";
}

/** The dispatcher can be used with an empty registry, including during recovery. */
export class HostRpc {
  readonly registry: HostMethodRegistry;
  constructor(private readonly options: HostRpcOptions, private readonly unmount?: () => void) {
    this.registry = options.registry ?? new HostMethodRegistry();
    if (options.observations) this.registry.attach(options.observations);
  }
  dispose() { this.unmount?.(); }
  capabilities() { return this.registry.capabilities(); }
  async dispatch(method: HostMethod, params: Params, context: HostRequestContext): Promise<unknown> {
    if (!context.deviceId || !context.connectionId) throw new HostError("UNAUTHENTICATED", "Authenticate first");
    if (!isRecord(params)) throw new HostRequestError("Named parameters required");
    const policy = HOST_METHOD_SPECS[method];
    const write = policy.access === "write" || (policy.access === "command" && params.op !== "snapshot");
    const state = this.options.state();
    if (state !== "ready" && write && !method.startsWith("recovery.") && !["host.restart", "host.shutdown"].includes(method))
      throw new HostError(state === "blocked" ? "RECOVERY_BLOCKED" : "MAINTENANCE", "Host is not accepting new work");
    if (context.targetHostId !== undefined) {
      if (context.peer || context.forwarded || !isHostForwardMethod(method))
        throw new HostError("FORBIDDEN", "Invalid forwarding target");
      if (!this.registry.forward) throw missing(method);
      return this.registry.forward({ hostId: context.targetHostId, method, params }, context);
    }
    const run = this.registry.resolve(method);
    if (policy.revision) stringParam(params, "expectedRevision", 256);
    if (method.startsWith("hand.") && method !== "hand.cancel" && context.peer &&
        !this.registry.peerAccess?.policy(context.deviceId).tools)
      throw new HostError("FORBIDDEN", "Tool sharing disabled");
    if (method === "hand.call" && context.peer?.direction === "acceptor" &&
        (params.approved !== false || params.sessionGrant !== undefined))
      throw new HostError("FORBIDDEN", "A reverse request cannot grant approval");
    if (method === "sessions.archiveMany" && Array.isArray(params.sessionIds)) {
      for (const sessionId of new Set(params.sessionIds))
        await this.#allowWrite(stringParam({ sessionId }, "sessionId", 128));
    }
    if (policy.scope !== "session") return run(params, context);
    const id = stringParam(params, "sessionField" in policy ? policy.sessionField : "sessionId", 128);
    const lease = await this.options.acquireSession?.(id, method);
    if (!lease) throw missing(method);
    try {
      if (!lease.getService?.(sessionService(method, params))) throw missing(method);
      if (write && method !== "approvals.decide") await this.#allowWrite(id);
      return await run(params, context);
    } finally { await lease.release(); }
  }
  async #allowWrite(id: string) {
    const snapshot = await this.options.application?.inspectSession?.(id);
    if (snapshot?.space?.binding) throw new HostError("FORBIDDEN", "Write through the owning Space");
  }
}

export function createHostRpc(options: HostRpcOptions) {
  const registry = options.registry ?? new HostMethodRegistry(options.observations);
  if (typeof options.observations?.onOffline === "function" && options.desk) options.desk.bind(options.observations);
  registry.peerAccess?.setExecutor(createCallExecutor({ ...options, registry }));
  const unmount = mountGlobalPlugins(options, registry);
  const rpc = new HostRpc({ ...options, registry }, () => {
    delete registry.peerHand;
    unmount();
  });
  if (options.hand) registry.peerHand = {
    connected(id, online) {
      if (online) options.hand?.deviceConnected(id);
      else options.hand?.deviceDisconnected(id);
    },
    async dispatch(peer, request, signal) {
      if (peer.direction !== "acceptor" || request.method === "hand.changed")
        throw new HostError("FORBIDDEN", "Invalid reverse tool request");
      const cleanups = new Set<() => void>();
      const close = () => { for (const fn of cleanups) fn(); };
      signal.addEventListener("abort", close, { once: true });
      try {
        return await rpc.dispatch(request.method, request.params, {
          peer, deviceId: peer.pairingId, connectionId: peer.pairingId,
          onClose: fn => cleanups.add(fn), afterReply() {}, notify() {},
        });
      } finally { signal.removeEventListener("abort", close); }
    },
  };
  return rpc;
}
