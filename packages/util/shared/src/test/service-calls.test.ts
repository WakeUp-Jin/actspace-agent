import { expect, it } from "vitest";
import {
  applied, binding, change, decision, ensured, localViewed, member, memberFiles, permission, receipt,
  send, sent, status, stop, stopped, submit, tray, userActions, viewed,
} from "../../contract-tests/service-calls";
import { isPeerRequest, isSpacePanelInput, peerRequestTimeout } from "../host-protocol";
import { serverAgentAddress } from "../space";

it("addresses panel actions at the Space and returns the original call or effective permission", () => {
  expect(isSpacePanelInput("spaces.sendMember", send)).toBe(true);
  expect(isSpacePanelInput("spaces.stopMember", stop)).toBe(true);
  expect(isSpacePanelInput("spaces.setMemberPermission", permission)).toBe(true);
  for (const input of [viewed, localViewed]) expect(isSpacePanelInput("spaces.markViewed", input)).toBe(true);
  expect(stopped.value.callIds).toEqual([sent.value.callId]);
  expect(applied.value).toEqual({ permissionMode: permission.permissionMode, version: permission.version + 1 });
  expect(isSpacePanelInput("spaces.markViewed", { ...viewed, sessionId: viewed.viewId })).toBe(false);
  expect(isSpacePanelInput("spaces.stopMember", { ...stop, callId: "" })).toBe(false);
  expect(isSpacePanelInput("spaces.sendMember", { ...send, requestId: undefined })).toBe(false);
  for (const input of ["a\0b", "x".repeat(4097)]) expect(isSpacePanelInput("spaces.sendMember", { ...send, input })).toBe(false);
  for (const version of [-1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1])
    expect(isSpacePanelInput("spaces.setMemberPermission", { ...permission, version })).toBe(false);
});
it("uses scoped peer operations for file delivery in either direction", () => {
  for (const op of memberFiles) {
    expect(isPeerRequest(op)).toBe(true);
    expect(isPeerRequest({ ...op, requestId: "" })).toBe(false);
    expect(isPeerRequest({ ...op, sessionId: undefined })).toBe(false);
  }
});
it("distinguishes calls-only access from independent user capabilities", () => {
  const caps = { calls: true, memberTools: true, approvals: true, output: true, userForwarding: false };
  expect(userActions(caps)).toEqual({ canView: false, canAnswer: false });
  expect(userActions({ ...caps, userForwarding: true, output: false })).toEqual({ canView: false, canAnswer: true });
  expect(userActions({ ...caps, userForwarding: true, approvals: false })).toEqual({ canView: true, canAnswer: false });
});
it("only carries workDir as receipt metadata for an existing session", () => {
  expect(receipt.workDir).toBe(ensured.workDir);
  expect(isPeerRequest({ ...submit, call: { ...submit.call, target: ensured } })).toBe(false);
  for (const invalid of [{ workDir: "" }, { workDir: "/bad\0path" }, { workDir: 1 }, { sessionId: undefined }])
    expect(isPeerRequest({ method: "call.progress", receipt: { ...receipt, ...invalid } })).toBe(false);
});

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
