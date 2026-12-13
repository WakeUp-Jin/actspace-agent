import {
  HOST_METHOD_SPECS,
  HostError,
  HostRequestError,
  isRecord,
  type CallExecutor, type PeerIdentity, type PeerRequest, type PeerPolicy, type HandOperation,
  type HostMethod,
  type HostParams,
  type HostResult,
  type HostTopicEvent,
} from "@actspace/shared/host-protocol";

export const METHODS = "actspace.host.methods";
export interface Caller {
  readonly peer?: PeerIdentity;
  readonly reverse?: (request: PeerRequest) => Promise<unknown>;
  readonly connectionId: string;
  readonly deviceId: string;
  onClose(cleanup: () => void): void;
  afterReply(operation: () => void): void;
}
type ModelInput = HostParams<"modelConnections.applyRemote">;
type ModelRoute = (input: ModelInput, caller: Caller) => Promise<HostResult<"modelConnections.applyRemote">>;
/** The model plugin owns the parser and the target write. Only the entry service needs a route. */
export function bindModelRoute(registry: Registry, route: ModelRoute) {
  if (registry.modelRoute) throw new Error("Duplicate model route");
  registry.modelRoute = route;
  return () => {
    if (registry.modelRoute === route) delete registry.modelRoute;
  };
}
export interface Registry {
  capabilities?(): import("@actspace/shared/host-protocol").HostCapabilities;
  peerDevices?(): PeerIdentity[];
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
  forward?: (input: Readonly<Record<string, unknown>>, caller: Caller) => Promise<unknown>;
  readonly hostId?: string;
  /** Owned by this Host even if two plugins use independently bundled copies of this library. */
  modelRoute?: ModelRoute;
  readonly evolution?: {
    read(): import("@actspace/shared").HarnessEvolutionSettings;
    update(patch: import("@actspace/shared").HarnessEvolutionSettingsPatch,
      published: (value: import("@actspace/shared").HarnessEvolutionSettings) => Promise<void>): Promise<import("@actspace/shared").HarnessEvolutionSettings>;
  };
  readonly pendingBundle?: { bundle: string; enabled: boolean; expectedRevision: string };
  commitDomain?<T>(expected: string, write: () => Promise<T>, bundle?: {bundle:string; enabled:boolean}): Promise<T>;
  onProfileReady?(listener: (published: readonly { id: string; path: string }[]) => void): () => void;
  add(
    method: HostMethod,
    version: number,
    run: (raw: Readonly<Record<string, unknown>>, caller: Caller) => Promise<unknown>,
  ): () => void;
  publish(event: HostTopicEvent, connectionId?: string): void;
}
type Rule = "s" | "b" | "n" | "a" | "o" | "text" | "nullable" | ((value: unknown) => boolean);
type Schema = Record<string, Rule>;
function valid(value: unknown, rule: Rule): boolean {
  switch (rule) {
    case "s":
      return typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");
    case "text":
      return typeof value === "string";
    case "b":
      return typeof value === "boolean";
    case "n":
      return Number.isSafeInteger(value) && Number(value) >= 0;
    case "a":
      return Array.isArray(value);
    case "o":
      return isRecord(value);
    case "nullable":
      return value === null || valid(value, "s");
    default:
      return rule(value);
  }
}
/** Field names suffixed with ? are optional. Reject foreign fields even for empty methods. */
export function check(raw: unknown, schema: Schema): boolean {
  if (!isRecord(raw)) return false;
  const keys = new Set<string>();
  for (const [name, rule] of Object.entries(schema)) {
    const key = name.replace(/\?$/, "");
    keys.add(key);
    if (!(name !== key && raw[key] === undefined) && !valid(raw[key], rule)) return false;
  }
  return Object.keys(raw).every((k) => keys.has(k));
}
export function choice(...values: string[]) {
  return (v: unknown) => typeof v === "string" && values.includes(v);
}
type On = <M extends HostMethod>(
  method: M,
  fields: Schema,
  handler: (input: HostParams<M>, caller: Caller) => HostResult<M> | Promise<HostResult<M>>,
) => void;
class Declined extends Error {
  constructor(readonly result: unknown) { super("Domain change was declined"); }
}
export function install(registry: Registry, setup: (on: On) => void,
  serialize: <T>(operation: () => Promise<T>) => Promise<T> = operation => operation()) {
  const cleanup: (() => void)[] = [];
  const dispose = () => {
    for (const remove of cleanup.splice(0).reverse()) remove();
  };
  const on: On = <M extends HostMethod>(method: M, fields: Schema, handler: Parameters<typeof on<M>>[2]) => {
    const schema = HOST_METHOD_SPECS[method].revision ? { ...fields, expectedRevision: "s" as const } : fields;
    function accepts(input: unknown): input is HostParams<M> {
      return check(input, schema);
    }
    cleanup.push(
      registry.add(method, 1, async (input, caller) => {
        if (!accepts(input)) throw new HostRequestError(`Invalid parameters for ${method}`);
        if (method === "modelConnections.applyRemote" && registry.hostId && input.hostId !== registry.hostId) {
          if (caller.deviceId !== "local-desktop")
            throw new HostError("FORBIDDEN", "Remote model requests require a local caller");
          const route = registry.modelRoute;
          if (!route) throw new HostError("MISSING_CAPABILITY", "没有远程连接能力");
          // The method-specific schema above has checked the source union and target.
          function modelInput(value: unknown): value is ModelInput {
            return method === "modelConnections.applyRemote" && accepts(value);
          }
          if (!modelInput(input)) throw new HostRequestError("Invalid model target");
          return route(input, caller);
        }
        if (
          HOST_METHOD_SPECS[method].revision &&
          typeof input.expectedRevision === "string" &&
          (method.startsWith("subscriptions.") ||
            method === "harnessEvolution.setSettings" ||
            method === "peers.setPolicy" || method === "hosts.setHandEnabled" || method === "hosts.remove" ||
            method === "plugins.setBundleEnabled")
        ) {
          if (!registry.commitDomain) throw new HostError("MISSING_CAPABILITY", "配置写入服务不可用");
          try {
            const expected = input.expectedRevision, commit = registry.commitDomain.bind(registry);
            const change = method === "plugins.setBundleEnabled" && typeof input.bundle === "string" && typeof input.enabled === "boolean"
              ? { bundle: input.bundle, enabled: input.enabled } : undefined;
            return await serialize(() => commit(expected, async () => {
              const result: unknown = await handler(input, caller);
              if (isRecord(result) && (result.ok === false ||
                (method === "plugins.setBundleEnabled" && !["applied", "pending-idle", "restart-required"].includes(String(result.application)))))
                throw new Declined(result);
              return result;
            }, change));
          } catch (error) {
            if (error instanceof Declined) return error.result;
            throw error;
          }
        }
        return handler(input, caller);
      }),
    );
  };
  try {
    setup(on);
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

type SpaceFailure = Extract<HostResult<"spaces.board">, { ok: false }>;
export async function spaceCall<T>(run: () => T | Promise<T>): Promise<{ ok: true; value: T } | SpaceFailure> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    const kind = isRecord(error) ? error.kind : undefined;
    const code = kind === "CONFLICT" ? "CONFLICT" :
      kind === "MAINTENANCE" || (error instanceof Error && error.name === "HostDisconnectedError") ? "UNAVAILABLE" :
      isRecord(error) ? error.code : undefined;
    const allowed: readonly SpaceFailure["code"][] = [
      "NOT_IMPLEMENTED",
      "NOT_FOUND",
      "INVALID_ARGUMENT",
      "CONFLICT",
      "ARCHIVED",
      "NOT_MEMBER",
      "NOT_GLOBAL",
      "BUILTIN_READONLY",
      "SERVER_READONLY",
      "SERVER_TOO_OLD",
      "SERVER_IS_HAND",
      "DELIVERY_FAILED",
      "SOURCE_UNKNOWN",
      "REPLY_NOT_ALLOWED",
      "BOARD_PERMISSION_DENIED",
      "UNAVAILABLE",
      "INTERNAL",
    ];
    return {
      ok: false,
      code: allowed.find((c) => c === code) ?? "INTERNAL",
      message: error instanceof Error ? error.message : "操作失败。",
    };
  }
}
