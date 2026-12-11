// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostConnectionState, HostDescribeResult, HostEvent } from "@actspace/shared/host-protocol";
import { ServerAgents, serverModelRef, type ServerAgentRoster, type ServerAgentServices, type ServerAgentSpaces } from "../remote-hosts/server-agents";
import type { RemoteHandDirectory } from "../remote-hosts/hand-directory";
import type { RemoteHostRegistry } from "../remote-hosts/registry";

type Conn = { hostId: string; name: string; state: HostConnectionState };
type Call = { hostId: string; method: string; params: Record<string, unknown> };

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

function fakeRegistry(connections: Conn[], respond: (call: Call) => unknown = () => ({})) {
  const calls: Call[] = [];
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(hostId: string, event: HostEvent) => void>();
  const registry = {
    list: () => connections.map(connection => ({ ...connection })),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    subscribeEvents: (listener: (hostId: string, event: HostEvent) => void) => { eventListeners.add(listener); return () => { eventListeners.delete(listener); }; },
    call: async (hostId: string, method: string, params: Record<string, unknown>) => { const call = { hostId, method, params }; calls.push(call); return respond(call); },
  };
  return {
    registry: registry as unknown as RemoteHostRegistry,
    calls,
    setState(hostId: string, state: HostConnectionState) { connections.find(connection => connection.hostId === hostId)!.state = state; for (const listener of [...listeners]) listener(); },
    emit(hostId: string, value: unknown) { for (const listener of [...eventListeners]) listener(hostId, { type: "event", topic: "activity", value } as unknown as HostEvent); },
    replies: () => calls.filter(call => call.method === "desk.reply").map(call => call.params),
  };
}

function fakeDirectory(described: Record<string, Partial<HostDescribeResult>>) {
  let provider: ((hostId: string) => readonly string[]) | undefined;
  const touched = vi.fn();
  const directory = {
    describe: (hostId: string) => described[hostId] as HostDescribeResult | undefined,
    setHandSpaces: (next: typeof provider) => { provider = next; },
    touch: touched,
    subscribe: () => () => undefined,
  };
  return { directory: directory as unknown as RemoteHandDirectory, touched, handSpaces: (hostId: string) => provider?.(hostId) };
}

const describeAgent: Partial<HostDescribeResult> = { role: "agent", models: [{ provider: "relay:one", id: "m1" }] as never, defaultModel: "m1", capabilities: { spaceMember: true } as never };
const memberContext = (agentId: string) => ({ self: { agentId } }) as never;

function spaces(overrides: Partial<ServerAgentSpaces> = {}): ServerAgentSpaces {
  return {
    list: async () => [],
    get: async () => null,
    observe: () => () => undefined,
    observeAll: () => () => undefined,
    sessionContext: () => undefined,
    wakeServerMembers: vi.fn(async () => 0),
    receiveServerFile: vi.fn(async () => ({ path: "/x" })),
    ...overrides,
  };
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function setup(options: { connections?: Conn[]; respond?: (call: Call) => unknown; described?: Record<string, Partial<HostDescribeResult>>; services?: ServerAgentServices } = {}) {
  const connections = options.connections ?? [{ hostId: "h1", name: "Box", state: "connected" as const }];
  const reg = fakeRegistry(connections, options.respond);
  const dir = fakeDirectory(options.described ?? { h1: describeAgent });
  const services: ServerAgentServices = options.services ?? {};
  const agents = new ServerAgents({ services: () => services });
  agents.attach(reg.registry, dir.directory);
  cleanups.push(() => agents.dispose());
  return { agents, reg, dir, services };
}

describe("serverModelRef", () => {
  it("is null for a hand and for a server without models, otherwise the default model", () => {
    expect(serverModelRef({ role: "hand", models: [], defaultModel: undefined } as never)).toBeNull();
    expect(serverModelRef({ role: "agent", models: [], defaultModel: undefined } as never)).toBeNull();
    expect(serverModelRef(describeAgent as HostDescribeResult)).toEqual({ model: "relay-one:m1", thinking: null });
  });
});

describe("roster sync", () => {
  it("syncs the server list then upserts only servers whose description is known", async () => {
    const roster: ServerAgentRoster = { syncServerAgents: vi.fn(async () => undefined), upsertServerAgent: vi.fn(async () => ({})) };
    const { agents } = setup({
      connections: [{ hostId: "h1", name: "Box", state: "connected" }, { hostId: "h2", name: "Other", state: "disconnected" }],
      services: { roster, space: spaces() },
    });
    agents.profileReady();
    await flush();
    expect(roster.syncServerAgents).toHaveBeenCalledWith([{ hostId: "h1", name: "Box", model: { model: "relay-one:m1", thinking: null } }, { hostId: "h2", name: "Other", model: null }]);
    expect(roster.upsertServerAgent).toHaveBeenCalledTimes(1);
    expect(roster.upsertServerAgent).toHaveBeenCalledWith(expect.objectContaining({ hostId: "h1" }));
  });
});

describe("connection", () => {
  it("pulls desk.pending and wakes the server members on connect and on reconnect, not on a plain disconnect", async () => {
    const space = spaces();
    const { agents, reg } = setup({ services: { space }, respond: call => call.method === "desk.pending" ? { calls: [] } : {} });
    const seen: string[] = [];
    agents.remoteServerPort().onStatusChange(hostId => seen.push(hostId));
    agents.profileReady();
    await flush();
    expect(reg.calls.filter(call => call.method === "desk.pending")).toHaveLength(1);
    expect(space.wakeServerMembers).toHaveBeenCalledTimes(1);
    expect(space.wakeServerMembers).toHaveBeenLastCalledWith("h1");
    reg.setState("h1", "disconnected");
    await flush();
    expect(space.wakeServerMembers).toHaveBeenCalledTimes(1);
    expect(agents.remoteServerPort().status("h1")).toBe("disconnected");
    reg.setState("h1", "connected");
    await flush();
    expect(space.wakeServerMembers).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(["h1", "h1"]);
  });

  it("answers calls that were left unanswered during the disconnect, once", async () => {
    const call = { callId: "c1", sessionId: "spm-local1", method: "space.nope", params: {} };
    const { agents, reg } = setup({
      services: { space: spaces({ sessionContext: () => memberContext("agt_srv_h1") }) },
      respond: request => request.method === "desk.pending" ? { calls: [call] } : {},
    });
    agents.profileReady();
    await flush();
    reg.emit("h1", { kind: "desk-calls", calls: [call] });
    await flush();
    expect(reg.replies()).toEqual([{ callId: "c1", error: { code: "UNKNOWN_METHOD", message: expect.any(String) } }]);
  });

  it("reports the member state to Space from the connection and the description", () => {
    const { agents } = setup();
    expect(agents.spaceServerPort().status("h1")).toEqual({ state: "connected", spaceMember: true });
    expect(agents.spaceServerPort().status("nope")).toBeUndefined();
  });
});

describe("desk calls", () => {
  it("refuses a session that is not this server's own member", async () => {
    const { agents, reg } = setup({ services: { space: spaces({ sessionContext: id => id === "mine" ? memberContext("agt_srv_h1") : id === "other" ? memberContext("agt_srv_h2") : undefined }) } });
    agents.profileReady();
    await flush();
    for (const [callId, sessionId] of [["a", "plain"], ["b", "spm-other"], ["c", "spm-unknown"]] as const) reg.emit("h1", { kind: "desk-calls", calls: [{ callId, sessionId, method: "space.message", params: {} }] });
    await flush();
    expect(reg.replies().map(reply => (reply.error as { code: string }).code)).toEqual(["NOT_MEMBER", "NOT_MEMBER", "NOT_MEMBER"]);
  });

  it("runs a call once even when it arrives both live and from desk.pending", async () => {
    const { agents, reg } = setup({ services: { space: spaces({ sessionContext: () => memberContext("agt_srv_h1") }) } });
    agents.profileReady();
    await flush();
    const call = { callId: "dup", sessionId: "spm-mine", method: "space.boardUpdate", params: { op: "bogus" } };
    reg.emit("h1", { kind: "desk-calls", calls: [call, call] });
    reg.emit("h1", { kind: "desk-calls", calls: [call] });
    await flush();
    expect(reg.replies()).toEqual([{ callId: "dup", error: { code: "INVALID_ARGUMENT", message: expect.any(String) } }]);
  });

  describe("through the local entrance", () => {
    let server: Server | undefined;
    afterEach(() => { server?.close(); server = undefined; });

    it("maps message and board calls onto entrance methods with a token for the member session", async () => {
      const directory = await mkdtemp(join(tmpdir(), "server-agents-"));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      const address = join(directory, "e.sock");
      const received: { method: string; params: unknown; token: string }[] = [];
      server = createServer(socket => {
        let buffer = "";
        socket.on("data", chunk => {
          buffer += chunk.toString();
          if (!buffer.includes("\n")) return;
          const request = JSON.parse(buffer.split("\n")[0]!);
          received.push({ method: request.method, params: request.params, token: request.token });
          socket.write(`${JSON.stringify({ id: request.id, ok: true, result: { echoed: request.method } })}\n`);
        });
      });
      await new Promise<void>(resolve => server!.listen(address, resolve));
      const issued: string[] = [];
      const revoked = vi.fn();
      const { agents, reg } = setup({
        services: {
          space: spaces({ sessionContext: () => memberContext("agt_srv_h1") }),
          entrance: { address, issueToken: sessionId => { issued.push(sessionId); return { token: `t-${sessionId}`, revoke: revoked }; } },
        },
      });
      agents.profileReady();
      await flush();
      reg.emit("h1", { kind: "desk-calls", calls: [
        { callId: "m", sessionId: "spm-local9", method: "space.message", params: { to: "x" } },
        { callId: "b", sessionId: "spm-local9", method: "space.board", params: {} },
        { callId: "u", sessionId: "spm-local9", method: "space.boardUpdate", params: { op: "post_notice", text: "hi" } },
      ] });
      await vi.waitFor(() => expect(reg.replies()).toHaveLength(3));
      expect(received.map(item => item.method).sort()).toEqual(["space.board.post-notice", "space.board.read", "space.message"]);
      expect(received.every(item => item.token === "t-local9")).toBe(true);
      expect(received.find(item => item.method === "space.board.post-notice")!.params).toEqual({ text: "hi" });
      expect(issued).toEqual(["local9", "local9", "local9"]);
      expect(revoked).toHaveBeenCalledTimes(3);
      expect(reg.replies()).toContainEqual({ callId: "m", result: { echoed: "space.message" } });
    });
  });

  it("reads a file back from the server in verified chunks and hands it to Space", async () => {
    const content = Buffer.from("hello server file");
    const received: Buffer[] = [];
    const receiveServerFile = vi.fn(async (input: Parameters<ServerAgentSpaces["receiveServerFile"]>[0]) => { for await (const chunk of input.chunks) received.push(Buffer.from(chunk)); return { path: "/space/lib/a.txt" }; });
    const { agents, reg } = setup({
      services: { space: spaces({ sessionContext: () => memberContext("agt_srv_h1"), receiveServerFile }) },
      respond: call => call.method === "artifacts.read" ? { data: content.toString("base64"), sha256: digest(content) } : {},
    });
    agents.profileReady();
    await flush();
    reg.emit("h1", { kind: "desk-calls", calls: [{ callId: "f", sessionId: "spm-local1", method: "space.receiveFile", params: { artifactId: "art", name: "a.txt", size: content.length, sha256: digest(content) } }] });
    await vi.waitFor(() => expect(reg.replies()).toHaveLength(1));
    expect(reg.replies()[0]).toEqual({ callId: "f", result: { path: "/space/lib/a.txt" } });
    expect(Buffer.concat(received).toString()).toBe("hello server file");
    expect(receiveServerFile).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "local1", name: "a.txt" }));
    expect(reg.calls.find(call => call.method === "artifacts.read")!.params).toMatchObject({ sessionId: "spm-local1", artifactId: "art", offset: 0 });
  });

  it("fails the file call when a chunk does not match its checksum", async () => {
    const content = Buffer.from("abc");
    const { agents, reg } = setup({
      services: { space: spaces({ sessionContext: () => memberContext("agt_srv_h1"), receiveServerFile: async input => { for await (const chunk of input.chunks) void chunk; return { path: "/x" }; } }) },
      respond: call => call.method === "artifacts.read" ? { data: content.toString("base64"), sha256: "bad" } : {},
    });
    agents.profileReady();
    await flush();
    reg.emit("h1", { kind: "desk-calls", calls: [{ callId: "f", sessionId: "spm-local1", method: "space.receiveFile", params: { artifactId: "art", name: "a.txt", size: 3, sha256: digest(content) } }] });
    await vi.waitFor(() => expect(reg.replies()).toHaveLength(1));
    expect(reg.replies()[0]).toEqual({ callId: "f", error: { code: "INTEGRITY", message: expect.any(String) } });
  });
});

describe("hand Space index", () => {
  const summary = (id: string) => ({ id, state: "active" }) as never;
  const detail = (...members: { agentId: string; serverMode?: string }[]) => ({ members: members.map(member => ({ location: "server", ...member })) }) as never;

  it("finds the Spaces that use a server as a hand and tells the directory when it changes", async () => {
    let members = detail({ agentId: "agt_srv_h1", serverMode: "hand" }, { agentId: "agt_srv_h2", serverMode: "agent" });
    const { agents, dir } = setup({ services: { space: spaces({ list: async () => [summary("s1")], get: async () => members }) } });
    agents.profileReady();
    await flush();
    expect(dir.handSpaces("h1")).toEqual(["s1"]);
    expect(dir.handSpaces("h2")).toEqual([]);
    expect(dir.touched).toHaveBeenCalledTimes(1);
    members = detail({ agentId: "agt_srv_h1", serverMode: "agent" });
    agents.profileReady();
    await flush();
    expect(dir.handSpaces("h1")).toEqual([]);
    expect(dir.touched).toHaveBeenCalledTimes(2);
  });
});

describe("sendFile", () => {
  it("creates the member session if needed, uploads in verified chunks and places the file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "server-agents-file-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const filePath = join(directory, "note.txt");
    await writeFile(filePath, "from the desktop");
    const { agents, reg } = setup({
      respond: call => call.method === "host.describe" ? { workspaces: [{ id: "w1" }] }
        : call.method === "uploads.begin" ? { id: "up1", offset: 0, complete: false }
        : call.method === "files.place" ? { path: "/srv/in/note.txt" } : {},
    });
    const result = await agents.spaceServerPort().sendFile({ hostId: "h1", spaceId: "s1", spaceName: "Space", memberSessionId: "local1", filePath, name: "note.txt" });
    expect(result).toEqual({ path: "/srv/in/note.txt" });
    expect(reg.calls.map(call => call.method)).toEqual(["host.describe", "sessions.create", "uploads.begin", "uploads.write", "uploads.finish", "files.place"]);
    expect(reg.calls[1]!.params).toMatchObject({ sessionId: "spm-local1", workspaceId: "w1", spaceMember: { spaceId: "s1", spaceName: "Space" } });
    expect(reg.calls[3]!.params).toMatchObject({ uploadId: "up1", offset: 0, sha256: digest(Buffer.from("from the desktop")) });
  });

  it("keeps going when the member session already exists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "server-agents-file-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const filePath = join(directory, "n.txt");
    await writeFile(filePath, "x");
    const { agents, reg } = setup({
      respond: call => {
        if (call.method === "sessions.create") throw new Error("exists");
        return call.method === "host.describe" ? { workspaces: [{ id: "w1" }] } : call.method === "uploads.begin" ? { id: "u", offset: 1, complete: true } : call.method === "files.place" ? { path: "/p" } : {};
      },
    });
    await expect(agents.spaceServerPort().sendFile({ hostId: "h1", spaceId: "s", spaceName: "S", memberSessionId: "l", filePath, name: "n.txt" })).resolves.toEqual({ path: "/p" });
    expect(reg.calls.some(call => call.method === "uploads.write")).toBe(false);
  });
});
