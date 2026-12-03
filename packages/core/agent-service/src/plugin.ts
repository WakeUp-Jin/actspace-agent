import { getService, provideService, serviceKey, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { SPACE_SERVICE_ID } from "@actspace/shared";
import type { SessionAdmissionProvider } from "./admission.js";
import { AgentService, type AgentServicePorts } from "./service.js";
/** Optional: the Space service decides whether a Space session accepts user writes. Absent (CLI, Space off) admits all. */
export const AGENT_SESSION_ADMISSION_VIEW = serviceView<SessionAdmissionProvider>(SPACE_SERVICE_ID);
export const AGENT_SERVICE_HOST_PORT = serviceKey<AgentServicePorts>("actspace.host.agent-service");
export const AGENT_SERVICE = serviceKey<AgentService>("agent.service");
export const inject = Object.freeze(["actspace.host.agent-service"]);
export function activate(ports: AgentServicePorts) {
  const service = new AgentService(ports);
  return { services: { "agent.service": service }, dispose: () => service.dispose() };
}
export function apply(ctx: CordisContext): void {
  const ports = getService(ctx, AGENT_SERVICE_HOST_PORT);
  if (!ports) throw new Error("Agent service requires actspace.host.agent-service");
  const admission: AgentServicePorts["admission"] = ports.admission ?? ((sessionId, header) => {
    // Resolved per call: the Space service mounts after this one, and its absence is a normal Host.
    const provider = header.space ? getService(ctx, AGENT_SESSION_ADMISSION_VIEW) : undefined;
    return provider && header.space ? provider.admission(sessionId, header.space) : { ok: true };
  });
  const instance = activate({ ...ports, admission });
  provideService(ctx, AGENT_SERVICE, instance.services["agent.service"]);
  ctx.effect?.(() => () => instance.dispose());
}
