import type { SessionCreateInput } from "../ipc/sessions";
import type {
  PermissionMode, RuntimeAgentMode, RuntimeSessionSnapshot, SessionEventEnvelopeV1, SubmitTaskInput,
} from "../runtime-v2";
import type { SessionSpaceMember, SpaceTurnContext } from "./desk";

export type HostSessionParams = { readonly sessionId: string };
export type HostSessionCreateParams = Omit<SessionCreateInput, "hostId" | "agentId"> & {
  readonly sessionId?: string;
  /** With spaceMember this is the invited instance on the receiving Host. Omitted selects DEFAULT_AGENT_ID. */
  readonly agentId?: string;
  readonly spaceMember?: SessionSpaceMember;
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
  readonly snapshot: RuntimeSessionSnapshot;
  readonly journal: readonly SessionEventEnvelopeV1[];
  readonly history: { readonly before: number | null; readonly throughJournalSeq: number };
  readonly deferredToolCalls?: readonly string[];
};
export type HostTaskSubmitParams = Omit<SubmitTaskInput, "userInput" | "attachments"> & {
  readonly content: string;
  readonly uploadIds?: readonly string[];
  readonly spaceContext?: SpaceTurnContext;
};
export type HostApprovalDecideParams = HostSessionParams & { readonly requestId: string } & (
  | { readonly kind: "once" }
  | { readonly kind: "full-access" }
  | { readonly kind: "session"; readonly suggestionId: string }
  | { readonly kind: "deny"; readonly reason?: string }
);

export type HostTaskCommand = import("../runtime-v2").TaskCommand;
