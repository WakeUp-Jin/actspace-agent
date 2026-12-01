import type { RuntimeHostDescriptor } from "@actspace/shared/runtime-v2";
import { FILESYSTEM_HOST_PORT_ID, PROCESS_HOST_PORT_ID, type HostResourceOwner, type ToolCapabilitySet, type ToolPreparedEnvironment } from "@actspace/tool-runtime";

/**
 * Host-owned capabilities that may cross the Bootstrap → Cordis Context
 * boundary. Domain services (Session, LLM, Tools and AgentLoop) deliberately
 * do not belong in this object; later phases publish those from plugin
 * Behaviors instead.
 */
export type RuntimeHostServices = {
  readonly dispose: () => Promise<void>;
  readonly descriptor: RuntimeHostDescriptor;
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly capabilityCeiling: ReadonlySet<string>;
  readonly capabilitySet: ToolCapabilitySet;
  readonly services: Readonly<Record<string, unknown>>;
};

export type RuntimeHostServicesInput = {
  readonly descriptor: RuntimeHostDescriptor;
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly toolEnvironment: Pick<ToolPreparedEnvironment, "hostCapabilities" | "capabilitySet">;
  readonly services?: Readonly<Record<string, unknown>>;
};

/**
 * Normalize the CLI/Desktop Host inputs once, before a Cordis config tree is
 * mounted. The capability Set is copied so a Host cannot mutate the runtime's
 * admission facts after Loader settlement begins.
 */
export function createRuntimeHostServices(input: RuntimeHostServicesInput): RuntimeHostServices {
  const capabilityCeiling = freezeSet(input.toolEnvironment.hostCapabilities);
  const resources = new Map<symbol, unknown>();
  const finalizers: (() => Promise<void>)[] = [];
  let closed = false;
  const lifetime: HostResourceOwner = {
    use: (key, create) => {
      if (closed) throw new Error("Host resources are closed.");
      if (!resources.has(key)) {
        const resource = create();
        resources.set(key, resource.value);
        if (resource.dispose) finalizers.push(resource.dispose);
      }
      return resources.get(key) as ReturnType<typeof create>["value"];
    },
  };
  const services = { ...(input.services ?? {}) };
  for (const id of [FILESYSTEM_HOST_PORT_ID, PROCESS_HOST_PORT_ID]) {
    const grant = services[id];
    if (grant && typeof grant === "object") services[id] = Object.freeze({ ...grant, lifetime });
  }
  const dispose = async () => {
    if (closed) return;
    closed = true;
    const results = await Promise.allSettled(finalizers.reverse().map(finalize => finalize()));
    resources.clear();
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Host resource cleanup failed.");
  };
  return Object.freeze({
    dispose,
    descriptor: input.descriptor,
    dataRoot: input.dataRoot,
    workspaceRoot: input.workspaceRoot,
    capabilityCeiling,
    capabilitySet: input.toolEnvironment.capabilitySet,
    services: Object.freeze(services),
  });
}

function freezeSet(values: Iterable<string>): ReadonlySet<string> {
  const source = new Set(values);
  let view: ReadonlySet<string>;
  view = Object.freeze({
    get size() { return source.size; },
    has: (value: string) => source.has(value),
    entries: () => source.entries(),
    keys: () => source.keys(),
    values: () => source.values(),
    forEach: (callback: (value: string, value2: string, set: ReadonlySet<string>) => void, thisArg?: unknown) => source.forEach((value) => { callback.call(thisArg, value, value, view); }),
    [Symbol.iterator]: () => source[Symbol.iterator](),
  } as ReadonlySet<string>);
  return view;
}
