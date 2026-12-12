export type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";
import type { ApprovalDecision, ApprovalRequest } from "@actspace/shared/runtime-v2";

export interface ApprovalBroker {
  /** The service already journaled this exact response and any selected grant. */
  isRecorded?(decision: ApprovalDecision): boolean;
  requestApproval(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>;
}
