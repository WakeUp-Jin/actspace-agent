import { describe, expect, it } from "vitest";
import {
  HOST_METHODS, HostRequestError, parseHostRequest,
  type DeskCall, parseDeskOperation, parseDeskReplyParams, parseFilesPlaceParams, parseSessionSpaceMember, parseSpaceTurnContext,
} from "../host-protocol";
import { hostIdOfServerAgent, SERVER_AGENT_ID_PREFIX, serverAgentAddress, serverAgentId } from "../space";

describe("server Agent identity", () => {
  it("maps a host to a stable Agent id and only decodes server ids", () => {
    expect(SERVER_AGENT_ID_PREFIX).toBe("agt_peer_");
    expect(serverAgentId("h1")).toBe("agt_peer_2_h1_agt_main");
    expect(hostIdOfServerAgent("agt_peer_2_h1_agt_main")).toBe("h1");
    expect(serverAgentAddress(serverAgentId("h_agt_a", "agt_x"))).toEqual({hostId:"h_agt_a",agentId:"agt_x"});
    expect(serverAgentId("h", "agt_a_agt_x")).not.toBe(serverAgentId("h_agt_a", "agt_x"));
    expect(serverAgentAddress("agt_peer_1_h1_agt_main")).toBeNull();
    expect(serverAgentAddress("agt_srv_h1")).toBeNull();
    expect(hostIdOfServerAgent("agt_x")).toBeNull();
  });
});

const base = { callId: "call-1", taskId: "task", sessionId: "session", createdAt: "start", expiresAt: "expiry" };
const fileCall: DeskCall<"space.receiveFile"> = {
  ...base, method: "space.receiveFile", params: { artifactId: "file", name: "out", size: 10, sha256: "a".repeat(64) },
};
const lookup = (id: string) => id === base.callId ? fileCall : undefined;

describe("Space Host protocol", () => {
  it.each(["desk.reply", "desk.pending", "files.place"])("accepts method %s", method => {
    expect(HOST_METHODS).toContain(method);
    expect(parseHostRequest({ jsonrpc: "2.0", id: 1, method }).method).toBe(method);
  });

  it("preserves valid inputs for all four parsers", () => {
    const reply = { callId: "call-1", result: { path: "out" } };
    const error = { callId: "call-1", error: { code: "NOT_FOUND", message: "No board" } };
    const file = { uploadId: "upload-1", sessionId: "session-1", name: "结果.txt" };
    const member = { spaceId: "space-1", spaceName: "Space 一" };
    const context = { system: "Space instructions", notices: "New mail" };
    expect(parseDeskReplyParams(reply, lookup)).toEqual(reply);
    expect(parseDeskReplyParams(error, lookup)).toEqual(error);
    expect(() => parseDeskReplyParams({ callId: "call-1", result: null }, lookup)).toThrow(HostRequestError);
    expect(() => parseDeskReplyParams({ callId: "call-1", result: { ok: true } }, lookup)).toThrow(HostRequestError);
    expect(parseFilesPlaceParams(file)).toEqual(file);
    expect(parseSessionSpaceMember(member)).toEqual(member);
    expect(parseSpaceTurnContext(context)).toEqual(context);
    expect(parseSpaceTurnContext({ system: "Space instructions" })).toEqual({ system: "Space instructions" });
  });

  it.each([{}, { result: null }, { callId: "call-1" }, { callId: "call-1", error: null },
    { callId: "call-1", error: { code: "FAIL" } },
    { callId: "call-1", result: null, error: { code: "FAIL", message: "Failed" } },
  ])("rejects malformed desk replies: %j", value => {
    expect(() => parseDeskReplyParams(value, lookup)).toThrow(HostRequestError);
  });

  it.each([".", "..", "dir/file", "dir\\file", "nul\0file", ""])("rejects unsafe file name %j", name => {
    expect(() => parseFilesPlaceParams({ uploadId: "upload-1", sessionId: "session-1", name })).toThrow(HostRequestError);
  });

  it("checks the context limits in UTF-8 bytes, including exact boundaries", () => {
    const boundary = { system: "a".repeat(64 * 1024), notices: "a".repeat(16 * 1024) };
    expect(parseSpaceTurnContext(boundary)).toEqual(boundary);
    expect(() => parseSpaceTurnContext({ system: `${boundary.system}a` })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ system: "ok", notices: `${boundary.notices}a` })).toThrow(HostRequestError);
    const unicode = { system: `${"中".repeat(21845)}a`, notices: "😀".repeat(4096) };
    expect(parseSpaceTurnContext(unicode)).toEqual(unicode);
    expect(() => parseSpaceTurnContext({ ...unicode, system: `${unicode.system}a` })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ ...unicode, notices: `${unicode.notices}a` })).toThrow(HostRequestError);
  });

  it("rejects non-record inputs and missing or wrongly typed fields", () => {
    for (const parse of [(value: unknown) => parseDeskReplyParams(value, lookup), parseFilesPlaceParams, parseSessionSpaceMember, parseSpaceTurnContext]) {
      for (const value of [null, [], "bad", 1]) expect(() => parse(value)).toThrow(HostRequestError);
    }
    expect(() => parseFilesPlaceParams({ sessionId: "session-1", name: "file" })).toThrow(HostRequestError);
    expect(() => parseSessionSpaceMember({ spaceId: "space-1" })).toThrow(HostRequestError);
    expect(() => parseSessionSpaceMember({ spaceId: 1, spaceName: "Space" })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ system: "ok", notices: 1 })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ notices: "mail" })).toThrow(HostRequestError);
  });
});

describe("desk operation schemas and pending task correlation", () => {
  const notice = { id: "N1", text: "done", author: "member", createdAt: "today" };
  const task = {
    id: "T1", title: "test", detail: "", assignee: { id: "a", name: "member" },
    status: "done", createdAt: "today", updatedAt: "today",
  };
  const cases: readonly [DeskCall, unknown, unknown][] = [
    [{ ...base, method: "space.message", params: { to: ["agent"], text: "done" } },
      { messageId: "m", delivered: [{ kind: "agent", agentId: "a" }], at: "now" },
      { messageId: "m", delivered: [{ kind: "agent" }], at: "now" }],
    [{ ...base, method: "space.board", params: {} }, { version: 1, tasks: [task], notices: [notice] }, { version: 1, tasks: [task] }],
    [{ ...base, method: "space.board", params: { section: "tasks" } }, { version: 1, tasks: [] }, { version: 1, tasks: [{}] }],
    [{ ...base, method: "space.board", params: { section: "notices" } }, { version: 1, notices: [] }, { version: 1, notices: [task] }],
    [{ ...base, method: "space.boardUpdate", params: { op: "update_task", taskId: "T1", status: "done" } }, task, { ...task, id: "T2" }],
    [{ ...base, method: "space.boardUpdate", params: { op: "post_notice", text: "done" } }, notice, task],
    [{ ...base, method: "space.boardUpdate", params: { op: "withdraw_notice", noticeId: "N1" } }, { ...notice, withdrawnAt: "now" }, notice],
    [fileCall, { path: "library/out" }, { path: 1 }],
  ];
  for (const [call, result, invalid] of cases) {
    it(`checks ${call.method} ${JSON.stringify(call.params)} against the recorded operation`, () => {
      expect(parseDeskOperation(call.method, call.params)).toEqual({ method: call.method, params: call.params });
      const reply = { callId: call.callId, result };
      expect(parseDeskReplyParams(reply, id => id === call.callId ? call : undefined)).toEqual(reply);
      expect(() => parseDeskReplyParams({ ...reply, result: invalid }, () => call)).toThrow(HostRequestError);
    });
  }
  it.each([
    ["space.message", { text: "missing recipients" }],
    ["space.board", { section: "secret" }],
    ["space.boardUpdate", { op: "update_task", taskId: "T1", assignee: "x" }],
    ["space.receiveFile", {}],
    ["space.receiveFile", { ...fileCall.params, name: "../file" }],
    ["space.receiveFile", { ...fileCall.params, sha256: "bad" }],
  ])("rejects malformed %s parameters", (method, params) => {
    expect(() => parseDeskOperation(method, params)).toThrow(HostRequestError);
  });
  it("rejects a missing, mismatched or unscoped pending call and a reply for a different method", () => {
    const reply = { callId: base.callId, result: { path: "out" } };
    expect(() => parseDeskReplyParams(reply, () => undefined)).toThrow(HostRequestError);
    expect(() => parseDeskReplyParams(reply, () => ({ ...fileCall, callId: "different" }))).toThrow(HostRequestError);
    expect(() => parseDeskReplyParams(reply, () => ({ ...fileCall, taskId: "" }))).toThrow(HostRequestError);
    expect(() => parseDeskReplyParams(reply, () => cases[0][0])).toThrow(HostRequestError);
  });
});
