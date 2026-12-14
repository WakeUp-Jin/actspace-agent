import { getService, type CordisContext } from "@actspace/cordis-adapter";
import { SANDBOX_HOST_PORT, SANDBOX_SERVICE } from "@actspace/sandbox/types";
import { createAppContainerBackend } from "./backend.js";

export function apply(ctx: CordisContext): void {
  const sandbox = getService(ctx, SANDBOX_SERVICE);
  const host = getService(ctx, SANDBOX_HOST_PORT);
  if (!sandbox || !host) throw new Error("sandbox-appcontainer requires sandbox and actspace.host.sandbox.");
  if (host.platform === "win32") ctx.effect?.(() => {
    const unregister = sandbox.register(createAppContainerBackend(host));
    // Warm the same capability check used at admission without delaying the session.
    void sandbox.status("tool", "pwsh").catch(() => undefined);
    return unregister;
  }, "sandbox-appcontainer");
}
