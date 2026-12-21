import { ACTSPACE_SERVICE_IDS, getService, type ServiceKey } from "@actspace/cordis-adapter";
import { HostRequestError, HostError, type HostMethod, type HostResult } from "@actspace/shared/host-protocol";
import type { HostMethodRegistry, HostRpcOptions } from "../rpc.js";
import type { HostRequestContext } from "../server.js";

export type Params = Readonly<Record<string, unknown>>;
export function fields(input: Params, allowed: readonly string[]) {
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new HostRequestError("Unexpected Host parameter");
}
export function missing(method: HostMethod) { return new HostError("MISSING_CAPABILITY", `没有这个能力: ${method}`); }
export function isHandSession(options: HostRpcOptions, id: string) {
  return options.hand?.isHandSession(id) ?? /^hand_[0-9a-f]{32}$/u.test(id);
}
export function workspace(options: HostRpcOptions) {
  if (!options.workspace) throw missing("workspaces.list");
  return options.workspace;
}

function sessionService(method: HostMethod, params: Params) {
  switch (method) {
    case "sessions.openSideChat": case "sessions.listSideChats": return "side-chat";
    case "tasks.readBackgroundOutput": case "tasks.stopBackground": return "tools.background-tasks";
    case "sessions.interruptSubagent": case "sessions.subagentRecordPath": return "tools.subagents";
    case "sessions.describeContextPanel": case "sessions.listContextPaths":
    case "sessions.listContextEntries": case "sessions.readContextEntry": return ACTSPACE_SERVICE_IDS.contextEngine;
    case "sessions.panel":
      if (params.panel === "context") return ACTSPACE_SERVICE_IDS.contextEngine;
      if (params.panel === "subagents") return "tools.subagents";
      if (params.panel === "background-tasks") return "tools.background-tasks";
  }
  return ACTSPACE_SERVICE_IDS.agentFactory;
}

/** Check presence only. Host RPC leases expose an untyped reader, not a generic Harness lease. */
export async function withSessionService<T>(
  options: HostRpcOptions, sessionId: string, method: HostMethod, params: Params, run: () => Promise<T>, signal?: AbortSignal,
): Promise<T> {
  const lease = await options.acquireSession?.(sessionId, method);
  if (!lease) throw missing(method);
  try {
    signal?.throwIfAborted();
    const key: ServiceKey<unknown> = { id: sessionService(method, params) };
    if (!getService({ get: lease.getService?.bind(lease) }, key)) throw missing(method);
    return await run();
  } finally { await lease.release(); }
}

type Install = {
  options: HostRpcOptions;
  registry: HostMethodRegistry;
  onDispose(cleanup: () => void): void;
  add<M extends HostMethod>(method: M, run: (params: Params, context: HostRequestContext) => Promise<HostResult<M>>): void;
};
/** 每个全局插件独立持有登记。装配中断时仅撤销本插件已装上的方法。 */
export function defineHostPlugin(name: string, install: (context: Install) => void) {
  return {
    name,
    apply(options: HostRpcOptions, registry: HostMethodRegistry) {
      const removals: (() => void)[] = [];
      const dispose = () => { for (const remove of removals.splice(0).reverse()) remove(); };
      try {
        install({ options, registry, onDispose(cleanup) { removals.push(cleanup); },
          add(method, run) { removals.push(registry.add(method, 1, run)); } });
        registry.ownMethods(name, dispose);
      } catch (error) { dispose(); throw error; }
      return dispose;
    },
  };
}
