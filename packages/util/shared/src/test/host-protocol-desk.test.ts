import { describe, expect, it } from "vitest";
import {
  HOST_METHODS, HostRequestError, parseHostRequest,
  parseDeskReplyParams, parseFilesPlaceParams, parseSessionSpaceMember, parseSpaceTurnContext,
} from "../host-protocol";
import { hostIdOfServerAgent, SERVER_AGENT_ID_PREFIX, serverAgentId } from "../space";

describe("server Agent identity", () => {
  it("maps a host to a stable Agent id and only decodes server ids", () => {
    expect(SERVER_AGENT_ID_PREFIX).toBe("agt_srv_");
    expect(serverAgentId("h1")).toBe("agt_srv_h1");
    expect(hostIdOfServerAgent("agt_srv_h1")).toBe("h1");
    expect(hostIdOfServerAgent("agt_x")).toBeNull();
  });
});

describe("Space Host protocol", () => {
  it.each(["desk.reply", "desk.pending", "files.place"])("accepts method %s", method => {
    expect(HOST_METHODS).toContain(method);
    expect(parseHostRequest({ jsonrpc: "2.0", id: 1, method }).method).toBe(method);
  });

  it("preserves valid inputs for all four parsers", () => {
    const reply = { callId: "call-1", result: { ok: true } };
    const error = { callId: "call-1", error: { code: "NOT_FOUND", message: "No board" } };
    const file = { uploadId: "upload-1", sessionId: "session-1", name: "结果.txt" };
    const member = { spaceId: "space-1", spaceName: "Space 一" };
    const context = { system: "Space instructions", notices: "New mail" };
    expect(parseDeskReplyParams(reply)).toEqual(reply);
    expect(parseDeskReplyParams(error)).toEqual(error);
    expect(parseDeskReplyParams({ callId: "call-1", result: null })).toEqual({ callId: "call-1", result: null });
    expect(parseFilesPlaceParams(file)).toEqual(file);
    expect(parseSessionSpaceMember(member)).toEqual(member);
    expect(parseSpaceTurnContext(context)).toEqual(context);
    expect(parseSpaceTurnContext({ system: "Space instructions" })).toEqual({ system: "Space instructions" });
  });

  it.each([{}, { result: null }, { callId: "call-1" }, { callId: "call-1", error: null },
    { callId: "call-1", error: { code: "FAIL" } },
    { callId: "call-1", result: null, error: { code: "FAIL", message: "Failed" } },
  ])("rejects malformed desk replies: %j", value => {
    expect(() => parseDeskReplyParams(value)).toThrow(HostRequestError);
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
    for (const parse of [parseDeskReplyParams, parseFilesPlaceParams, parseSessionSpaceMember, parseSpaceTurnContext]) {
      for (const value of [null, [], "bad", 1]) expect(() => parse(value)).toThrow(HostRequestError);
    }
    expect(() => parseFilesPlaceParams({ sessionId: "session-1", name: "file" })).toThrow(HostRequestError);
    expect(() => parseSessionSpaceMember({ spaceId: "space-1" })).toThrow(HostRequestError);
    expect(() => parseSessionSpaceMember({ spaceId: 1, spaceName: "Space" })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ system: "ok", notices: 1 })).toThrow(HostRequestError);
    expect(() => parseSpaceTurnContext({ notices: "mail" })).toThrow(HostRequestError);
  });
});
