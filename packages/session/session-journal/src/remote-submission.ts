export const REMOTE_SUBMISSION_OWNER = "actspace.agent-service";
export const REMOTE_SUBMISSION_EVENT = `plugin/${REMOTE_SUBMISSION_OWNER}/remote-submission`;

/** A remote submission is owned and registered by agent-service. No route or credential is persisted. */
export type RemoteSubmission = {
  turnId: string; hostId: string; sessionId: string; submissionId: string; content: string; cursor: number;
  spaceContext?: { system: string; notices?: string };
};
export function isRemoteSubmission(data: unknown): data is RemoteSubmission {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const context = Reflect.get(data, "spaceContext");
  return ["turnId", "hostId", "sessionId", "submissionId", "content"].every(key => typeof Reflect.get(data, key) === "string" && Reflect.get(data, key).length)
    && Number.isSafeInteger(Reflect.get(data, "cursor"))
    && (context === undefined || (context && typeof context.system === "string" && (context.notices === undefined || typeof context.notices === "string")));
}
