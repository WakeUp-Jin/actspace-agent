import { expect, it } from "vitest";
import { binding, change, decision, member, receipt, status, submit, tray } from "../../contract-tests/service-calls";
import { isPeerRequest, peerRequestTimeout } from "../host-protocol";
import { serverAgentAddress } from "../space";

it("resolves a member before first use and distinguishes approval, progress and permission versions", () => {
  expect(serverAgentAddress(member.agentId)).toEqual(member.address);
  expect(member.address).not.toHaveProperty("sessionId");
  expect(isPeerRequest(submit)).toBe(true);
  expect(isPeerRequest({ method: "call.progress", receipt })).toBe(true);
  expect(isPeerRequest({ method: "permission.sync", receipt: decision })).toBe(true);
  expect(tray.receipt.permissionMode).toBe("default");
  expect([status.version, receipt.version, decision.version]).toEqual([4,3,1]);
});
it("keeps the reverse route restricted to scoped peer operations", () => {
  const write = { method: "permission.set", ...change };
  expect(isPeerRequest(write)).toBe(true);
  for (const invalid of [{decision:"once"}, {kind:"full-access"}, {payload:{}}, {version:-1}, {binding:{...binding,sessionId:"x"}},
    {binding:{...binding,memberId:""}}, {method:"approvals.decide"}, {method:"sessions.page"}, {method:"hosts.call"}])
    expect(isPeerRequest({...write,...invalid})).toBe(false);
});
it("bounds exchange time independently of the durable call", () => {
  const file = { method: "file.send", binding, requestId: "f", sessionId: "s", callId: "c" } as const;
  expect(peerRequestTimeout(submit)).toBe(60_000);
  expect(peerRequestTimeout({ ...file, payload: { size: 1048577 } })).toBe(70_000);
  expect(peerRequestTimeout({ ...file, payload: { size: 2000 * 1048576 } })).toBe(600_000);
});
