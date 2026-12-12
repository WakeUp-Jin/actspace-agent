import type { AgentDetail, AgentRecord, RosterChange } from "../space/agent";

/** The storage record omits runnable. Every Host roster read supplies it, even when false. */
export type HostAgentRecord = AgentRecord & { readonly runnable: boolean };
export type HostAgentDetail = Omit<AgentDetail, "agent"> & { readonly agent: HostAgentRecord };
export type HostAgentsPush =
  | { readonly type: "resync" }
  | { readonly type: "change"; readonly change:
      | Extract<RosterChange, { type: "removed" }>
      | { readonly type: Exclude<RosterChange["type"], "removed">; readonly agent: HostAgentRecord } };

export type HostEngineDetection = {
  readonly available: boolean;
  readonly reason?: string;
  readonly runnable: boolean;
  /** Tool names exposed to a Space member by this engine, independently of approval support. */
  readonly memberTools: readonly string[];
  readonly approvals: boolean;
};

/** Check the service's resolved record, never a caller-supplied claim about scope or availability. */
export function isInvitableAgent(agent: AgentRecord | null | undefined, requestedId: string): boolean {
  return !!agent && agent.id === requestedId && agent.scope === "global" && agent.runnable === true
    && !agent.engine && !agent.server && agent.origin !== "server";
}
