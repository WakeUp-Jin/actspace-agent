import { getService, type CordisContext } from "@actspace/cordis-adapter";
import { SANDBOX_HOST_PORT, SANDBOX_SERVICE } from "@actspace/sandbox/types";
import { createWindowsBackend } from "./backend.js";

export function apply(ctx: CordisContext): void {
  const sandbox = getService(ctx, SANDBOX_SERVICE);
  const host = getService(ctx, SANDBOX_HOST_PORT);
  if (!sandbox || !host) throw new Error("sandbox-windows requires sandbox and actspace.host.sandbox.");
  if (host.platform === "win32") ctx.effect?.(() => sandbox.register(createWindowsBackend(host)), "sandbox-windows");
}
