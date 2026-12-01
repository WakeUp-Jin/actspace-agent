import type { ApprovalBroker, ApprovalDecision, ApprovalRequest } from "@actspace/approval";

/**
 * CLI 没有交互式审批面：stdin 整段作为提示词读完即关闭，默认直接拒绝需要人工审批的调用，
 * 并把请求记在 `approvalRequired` 上，由 run 结果以 `APPROVAL_REQUIRED` 报告给调用方。
 * 一次性评估容器可显式开启逐次自动批准；启动入口保证已经继承外层沙箱。
 */
export class CliApprovalBroker implements ApprovalBroker {
  approvalRequired: ApprovalRequest | undefined;
  constructor(private readonly approveAll = false) {}

  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.approveAll) return Object.freeze({ requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() });
    this.approvalRequired = request;
    return Object.freeze({ requestId: request.requestId, kind: "deny", code: "broker-unavailable", decidedAt: new Date().toISOString() });
  }
}
