import { expect, it } from "vitest";
import { CliApprovalBroker } from "../runtime-v2/approval";

it("默认立即拒绝 ask；容器自动审批按次允许且不标记 approval_required", async () => {
  const request = { requestId: "delete", toolName: "delete_file" } as Parameters<CliApprovalBroker["requestApproval"]>[0];
  const normal = new CliApprovalBroker();
  expect(await normal.requestApproval(request)).toMatchObject({ kind: "deny", code: "broker-unavailable" });
  expect(normal.approvalRequired).toBe(request);
  const container = new CliApprovalBroker(true);
  expect(await container.requestApproval(request)).toMatchObject({ kind: "once" });
  expect(container.approvalRequired).toBeUndefined();
});
