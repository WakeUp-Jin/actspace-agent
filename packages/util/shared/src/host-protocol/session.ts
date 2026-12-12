import type { SessionCreateInput } from "../ipc/sessions";
import type {
  PermissionMode, RuntimeAgentMode, RuntimeSessionObservation, RuntimeSessionSnapshot, SessionEventEnvelopeV1, SubmitTaskInput,
} from "../runtime-v2";

/** Compare only within one (sourceHostId, sessionId). Rewind advances this even if journal positions repeat. */
export type HostSessionSnapshot = RuntimeSessionSnapshot & { readonly historyGeneration: number };
export type HostSessionPage = RuntimeSessionObservation & { readonly snapshot: HostSessionSnapshot };
export type HostSessionParams = { readonly sessionId: string };
export type HostSessionCreateParams = Omit<SessionCreateInput, "hostId" | "agentId"> & {
  readonly sessionId?: string;
  /** Omitted selects DEFAULT_AGENT_ID. */
  readonly agentId?: string;
};
export type HostSessionForkParams = HostSessionParams & { readonly newSessionId: string } & (
  | { readonly boundarySeq: number; readonly turnId?: never }
  | { readonly turnId: string; readonly boundarySeq?: never }
);
type MetadataPatch = { title?: string | null; pinned?: boolean; archived?: boolean };
export type HostSessionUpdateParams = HostSessionParams & {
  readonly patch:
    | (MetadataPatch & { mode?: never; permissionMode?: never; expectedRevision?: never })
    | (Partial<Record<keyof MetadataPatch, never>> & (
      | { mode: RuntimeAgentMode; expectedRevision: number; permissionMode?: never }
      | { permissionMode: PermissionMode; mode?: never; expectedRevision?: never }
    ));
};
export type HostToolDetail = {
  readonly snapshot: HostSessionSnapshot;
  readonly journal: readonly SessionEventEnvelopeV1[];
  readonly history: { readonly before: number | null; readonly throughJournalSeq: number };
  readonly deferredToolCalls?: readonly string[];
};
export type HostTaskSubmitParams = Omit<SubmitTaskInput, "userInput" | "attachments"> & {
  readonly content: string;
  readonly uploadIds?: readonly string[];
};
export type HostApprovalDecideParams = HostSessionParams & { readonly requestId: string } & (
  | { readonly kind: "once" }
  | { readonly kind: "full-access" }
  | { readonly kind: "session"; readonly suggestionId: string }
  | { readonly kind: "deny"; readonly reason?: string }
);

export type HostTaskCommand = import("../runtime-v2").TaskCommand;
