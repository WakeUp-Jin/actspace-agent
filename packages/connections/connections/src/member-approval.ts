import type { ApprovalReceipt, HostParams, MemberBinding } from "@actspace/shared/host-protocol";
import type { ApprovalDecision, PermissionMode, SessionGrant } from "@actspace/shared/runtime-v2";

/** Private executor-side replay data. Only the public receipt crosses the link. */
export type ApprovalEffects = { decision: ApprovalDecision; grant?: SessionGrant; afterSeq: number };
export type PendingApproval = ApprovalEffects & { receipt: ApprovalReceipt };
export type MemberAnswer = {
  binding: MemberBinding;
  answer: HostParams<"approvals.decide">;
  current: PermissionMode;
  prepare(): ApprovalEffects;
};
export type ApplyApproval = (pending: PendingApproval) => Promise<void>;
