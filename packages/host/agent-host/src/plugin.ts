import { getService, provideService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { AgentApplication } from "@actspace/agent-service";
import { HOST_APPLICATION_SERVICE } from "./application-key.js";
export { HOST_APPLICATION_SERVICE };
export const inject = Object.freeze(["session.runtime", "agent.runtime"]);
export function apply(ctx: CordisContext): void {
  if (ctx.get?.("actspace.host.remote") === undefined) return;
  const application = new AgentApplication(ctx, "host");
  provideService(ctx, HOST_APPLICATION_SERVICE, application);
  const methods = serviceKey<Pick<import("./rpc.js").HostMethodRegistry, "bindProfile">>("actspace.host.methods");
  getService(ctx, methods)?.bindProfile(ctx);
}
