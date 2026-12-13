import { describe, expect, it } from "vitest";
import { registerRemoteHand } from "../actions.js";
import { completed, context, FakePorts, FakeRuntime, server, tool } from "./fixtures.js";

function setup(ports = new FakePorts()) {
  const runtime = new FakeRuntime();
  registerRemoteHand(runtime, ports);
  const executor = runtime.executor("remote_hand");
  return { runtime, ports, execute: executor.execute };
}

describe("fixed remote_hand", () => {
  it("preserves the exact registered definition across every directory change", () => {
    const { runtime, ports } = setup(new FakePorts([]));
    const entry = runtime.tools.get("remote_hand");
    expect(entry?.definition).toMatchObject({ concurrency: "exclusive", modes: ["agent"], sensitiveArgumentPaths: ["/args"] });
    const serialized = JSON.stringify(entry?.definition);
    expect(serialized).toContain("first UTF-8 character");
    expect(serialized).toContain("whole character");
    for (const directory of [[server()], [server({ online: false })], [server({ enabled: false })], [server({ tools: [] })], []]) {
      ports.set(directory);
      expect(runtime.names).toEqual(["remote_hand"]);
      expect(runtime.tools.get("remote_hand")).toBe(entry);
      expect(JSON.stringify(entry?.definition)).toBe(serialized);
    }
    expect(ports.listeners.size).toBe(0);
  });

  it("requires short IDs for equal names and accepts unique names in Chinese", async () => {
    const { execute, ports } = setup(new FakePorts([
      server({ serverName: "EV2" }), server({ serverName: "EV2", serverId: "host-2", pairingId: "pair-2", shortId: "srv-b", online: false }),
    ]));
    expect((await execute({ action: "list" }, context())).modelOutput).toMatchObject([{ value: [
      { name: "EV2", shortId: "srv-a", platform: { os: "linux" }, online: true },
      { name: "EV2", shortId: "srv-b", online: false },
    ] }]);
    for (const input of [{ action: "list" }, { action: "call", tool: "read", args: {} }, { action: "read_output", id: "out" }]) {
      expect((await execute({ ...input, server: "EV2" }, context())).failure).toMatchObject({ code: "AMBIGUOUS_SERVER", message: expect.stringMatching(/srv-a.*srv-b/) });
    }
    expect((await execute({ action: "list", server: "srv-b" }, context())).failure?.code).toBe("SERVER_OFFLINE");
    ports.patch("host-1", { serverName: "测试机" });
    for (const name of ["srv-a", "测试机"]) expect((await execute({ action: "list", server: name }, context())).status).toBe("completed");
    expect(ports.calls).toEqual([]);
  });

  it("prefers the listed short ID over another service's name for every route, regardless of order", async () => {
    const { execute, ports } = setup(new FakePorts([
      server({ serverName: "srv-a", shortId: "srv-c", serverId: "host-3", pairingId: "pair-3", tools: [] }),
      server({ serverName: "EV2", shortId: "srv-b", serverId: "host-2", pairingId: "pair-2", tools: [] }),
      server({ serverName: "EV2" }),
    ]));
    ports.handler = async (_, method) => method === "hand.evaluate"
      ? { decision: "allow", evaluationId: "eval", digest: "digest" }
      : method === "hand.call" ? completed() : { data: "page" };
    expect((await execute({ action: "list", server: "EV2" }, context())).failure?.code).toBe("AMBIGUOUS_SERVER");
    expect((await execute({ action: "list", server: "srv-a" }, context())).modelOutput).toMatchObject([{ value: { total: 2 } }]);
    expect((await execute({ action: "call", server: "srv-a", tool: "read", args: {} }, context())).status).toBe("completed");
    expect((await execute({ action: "read_output", server: "srv-a", id: "out" }, context())).status).toBe("completed");
    expect(ports.calls.map(c => [c.serverId, c.method])).toEqual([
      ["pair-1", "hand.evaluate"], ["pair-1", "hand.call"], ["pair-1", "hand.readOutput"],
    ]);
    expect((await execute({ action: "list", server: "srv-c" }, context())).modelOutput).toMatchObject([{ value: { total: 0 } }]);
  });

  it("paginates arbitrary tool names and does not advertise or dispatch a second hop", async () => {
    const long = "t".repeat(95);
    const { execute, ports } = setup(new FakePorts([server({ tools: [tool("read"), tool("web", { modes: ["chat"] }), tool("remote_hand"), tool(long)] })]));
    const input = { action: "list", server: "srv-a", limit: 1 };
    expect((await execute(input, context())).modelOutput).toMatchObject([{ value: {
      workspaceRoot: "/srv/app", tools: [{ name: "read", description: "read tool", inputSchema: { type: "object" } }], nextOffset: 1, total: 2,
    } }]);
    expect((await execute({ ...input, offset: 1 }, context())).modelOutput).toMatchObject([{ value: { tools: [{ name: long }], nextOffset: null } }]);
    for (const name of ["missing", "web", "remote_hand"]) {
      const result = await execute({ action: "call", server: "srv-a", tool: name, args: {} }, context());
      expect(result.failure).toMatchObject({ code: "TOOL_UNAVAILABLE", message: expect.stringContaining("read, " + long) });
    }
    expect(ports.calls).toEqual([]);
  });

  it("does not expose the directory to members, subagents or other Spaces", async () => {
    const { execute, ports } = setup(new FakePorts([server({ enabled: false, handSpaces: ["A"] })]));
    const list = { action: "list" };
    const coordinator = (spaceId: string) => context({ remoteHandViewer: () => ({ kind: "coordinator", spaceId }) });
    for (const ctx of [context({ remoteHandViewer: () => ({ kind: "none" }) }), context({ backgroundAllowed: false }), context({ remoteHandViewer: undefined })]) {
      expect((await execute(list, ctx)).failure?.code).toBe("FORBIDDEN");
    }
    for (const ctx of [context(), coordinator("B")]) expect((await execute(list, ctx)).modelOutput).toEqual([{ type: "json", value: [] }]);
    expect((await execute(list, coordinator("A"))).modelOutput).toMatchObject([{ value: [{ shortId: "srv-a" }] }]);
    ports.patch("host-1", { sharing: false, enabled: true });
    for (const ctx of [context(), coordinator("A")]) {
      expect((await execute(list, ctx)).modelOutput).toEqual([{ type: "json", value: [] }]);
      expect((await execute({ action: "read_output", server: "srv-a", id: "out" }, ctx)).failure?.code).toBe("SERVER_UNAVAILABLE");
    }
    expect(ports.calls).toEqual([]);
  });

  it("rejects incorrect action-specific arguments before any RPC", async () => {
    const { execute, ports } = setup();
    for (const args of [
      { action: "list", limit: 2 }, { action: "list", server: "srv-a", limit: 0 }, { action: "list", server: "srv-a", offset: -1 },
      { action: "call", server: "srv-a", tool: "bash" }, { action: "call", server: "srv-a", tool: "bash", args: [], id: "a" },
      { action: "read_output", id: "out" }, { action: "read_output", server: "srv-a", id: "out", length: 65537 },
    ]) expect((await execute(args, context())).failure?.code).toBe("INVALID_ARGUMENTS");
    expect(ports.calls).toEqual([]);
  });

  it("reads only the specified page on the original pairing and current session", async () => {
    const { execute, ports } = setup();
    const page = { offset: 4, nextOffset: 6, eof: false, text: "xy" };
    ports.handler = async () => page;
    const result = await execute({ action: "read_output", server: "srv-a", id: "out", offset: 4, length: 2 }, context());
    expect(ports.calls).toEqual([{ serverId: "pair-1", method: "hand.readOutput", params: { sessionId: "session-1", id: "out", offset: 4, length: 2 } }]);
    expect(result.modelOutput).toEqual([{ type: "json", value: page }]);
    expect(result.detail).toBeUndefined();
  });
});
