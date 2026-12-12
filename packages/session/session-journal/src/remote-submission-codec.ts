import type { EventCodec } from "./codec-registry.js";
import { isRemoteSubmission, REMOTE_SUBMISSION_EVENT, REMOTE_SUBMISSION_OWNER } from "./remote-submission.js";

export const remoteSubmissionCodec: EventCodec = {
  type: REMOTE_SUBMISSION_EVENT, ownerPluginId: REMOTE_SUBMISSION_OWNER, currentVersion: 1, criticality: "required",
  validate(data) { if (!isRemoteSubmission(data)) throw new Error("Invalid remote submission"); },
};
