import { TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { getService, provideService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { REMOTE_HAND_HOST_PORT_ID } from "./manifest.js";
import { RemoteHandSync } from "./sync.js";
import type { HostPort } from "./types.js";

export { REMOTE_HAND_HOST_PORT_ID } from "./manifest.js";
export const REMOTE_HAND_HOST_PORT = serviceKey<HostPort>(REMOTE_HAND_HOST_PORT_ID);
export type RemoteHandService = { readonly available: boolean; readonly sync?: RemoteHandSync };
export const REMOTE_HAND_SERVICE = serviceKey<RemoteHandService>("tools.remote-hand");

/**
 * The desktop owns the Host connections, so the server list comes through the Host port. Without the port (any Host that
 * is not the desktop) nothing is registered and the service is marked unavailable.
 */
export async function apply(ctx: CordisContext): Promise<void> {
  const runtime = getService(ctx, TOOL_RUNTIME_SERVICE);
  if (!runtime) throw new Error("tool-remote-hand requires tools.runtime.");
  const host = getService(ctx, REMOTE_HAND_HOST_PORT);
  if (!host || !host.available()) {
    provideService(ctx, REMOTE_HAND_SERVICE, Object.freeze({ available: false }));
    return;
  }
  const ports = await host.createPorts();
  const sync = new RemoteHandSync({ runtime, ports });
  sync.start();
  provideService(ctx, REMOTE_HAND_SERVICE, Object.freeze({ available: true, sync }));
  ctx.effect?.(() => async () => {
    const results = await Promise.allSettled([sync.dispose()]);
    if (ports.dispose) results.push(...await Promise.allSettled([ports.dispose()]));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map(item => item.reason), "tool-remote-hand cleanup failed.");
  }, "tool-remote-hand");
}
