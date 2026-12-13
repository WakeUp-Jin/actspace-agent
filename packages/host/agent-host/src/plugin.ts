import { getService, provideService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { AgentApplication } from "@actspace/agent-service";
import { HOST_APPLICATION_SERVICE } from "./application-key.js";
export { HOST_APPLICATION_SERVICE };
export const HOST_METHOD_REGISTRY = serviceKey<import("./rpc.js").HostMethodRegistry>("actspace.host.methods");
export const inject = Object.freeze(["session.runtime", "agent.runtime"]);
export function apply(ctx: CordisContext): void {
  if (ctx.get?.("actspace.host.remote") === undefined) return;
  const application = new AgentApplication(ctx, "host");
  provideService(ctx, HOST_APPLICATION_SERVICE, application);
  getService(ctx, HOST_METHOD_REGISTRY)?.bindProfile(ctx);
}
