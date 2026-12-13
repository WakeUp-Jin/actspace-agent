import type { SessionHeaderV1 } from "@actspace/session-journal";
import type { SessionSpaceRef } from "@actspace/shared";

/**
 * A session's owner may refuse user writes (submit, resume, configure, wake). A Space's work records are read-only
 * once the Space is archived, deleted, or the session is no longer a current member. The agent service cannot depend
 * on the Space package, so it asks this port; a Host with no provider admits everything.
 */
export type SessionAdmission = { readonly ok: true } | { readonly ok: false; readonly code: SessionAdmissionCode; readonly message: string };
export type SessionAdmissionCode = "SPACE_ARCHIVED" | "SPACE_GONE" | "SPACE_NOT_MEMBER";
/** The slice of the Space service the agent service reads. Provider: `space.service` (`SpaceManager.admission`). */
export interface SessionAdmissionProvider {
  recoverMember?(session: import("@actspace/session-persistence").SessionHandle): Promise<void>;
  admission(sessionId: string, space: SessionSpaceRef): Promise<SessionAdmission>;
}
export type SessionAdmissionCheck = (sessionId: string, header: SessionHeaderV1) => SessionAdmission | Promise<SessionAdmission>;

export class SessionAdmissionError extends Error {
  constructor(readonly code: SessionAdmissionCode, message: string) { super(message); this.name = "SessionAdmissionError"; }
}
