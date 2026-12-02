import { ACTSPACE_SERVICE_IDS, getLeasedService, getService, provideService, requireService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { HARNESS_CONTROL_SERVICE } from "@actspace/harness-control";
import { SANDBOX_SERVICE } from "@actspace/sandbox/types";
import { HOST_READABLE_FILES_SERVICE, HOST_WRITABLE_ROOTS_SERVICE, TOOL_RUNTIME_SERVICE } from "@actspace/tool-runtime";
import { HAND_HOST_PORT_ID, type HandHostPort } from "./port.js";
import { HandService, type HandHarness, type HandSessions } from "./service.js";

export const HAND_SERVICE = serviceKey<HandService>("hand.service");
/** Host 给手服务的端口（`actspace.host.hand`）。桌面端的 Host 不发布它。 */
export const HAND_HOST_PORT = serviceKey<HandHostPort>(HAND_HOST_PORT_ID);
export const HAND_SESSIONS_VIEW = serviceView<HandSessions>(ACTSPACE_SERVICE_IDS.sessionRuntime);
export const inject = Object.freeze(["session.runtime", "agent.runtime"]);

const CONSUMER = "Hand service";

/** 取主 Harness 的租约，从里面拿 Tool Runtime、沙箱和文件访问规则。 */
function acquireMainHarness(ctx: CordisContext): () => Promise<HandHarness> {
  return async () => {
    const control = getService(ctx, HARNESS_CONTROL_SERVICE);
    if (control === undefined) throw new Error("The main Harness is not available yet.");
    const lease = await control.acquire("main");
    try {
      const tools = getLeasedService(lease, TOOL_RUNTIME_SERVICE);
      if (tools === undefined) throw new Error("The main Harness has no Tool Runtime.");
      return {
        tools,
        sandbox: getLeasedService(lease, SANDBOX_SERVICE),
        writableRoots: getLeasedService(lease, HOST_WRITABLE_ROOTS_SERVICE),
        readableFiles: getLeasedService(lease, HOST_READABLE_FILES_SERVICE),
        release: async () => { await lease.release(); },
      };
    } catch (error) {
      await lease.release();
      throw error;
    }
  };
}

/** 只有 Host 给了 `actspace.host.hand` 端口才提供手服务（桌面端没有这个端口）。 */
export function apply(ctx: CordisContext): void {
  const port = getService(ctx, HAND_HOST_PORT);
  if (port === undefined) return;
  const service = new HandService({ port, sessions: requireService(ctx, HAND_SESSIONS_VIEW, CONSUMER), acquire: acquireMainHarness(ctx) });
  provideService(ctx, HAND_SERVICE, service);
  ctx.effect?.(() => () => service.dispose(), "hand-service");
}
