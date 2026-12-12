import { serviceKey } from "@actspace/cordis-adapter";
import type { AgentApplicationContract } from "@actspace/agent-service";

/** The minimal Host can refer to this service without evaluating the application plugin. */
export const HOST_APPLICATION_SERVICE = serviceKey<AgentApplicationContract>("host.application");
