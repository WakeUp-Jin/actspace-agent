import { expect, it, vi } from "vitest";
import { SEND_FILE_RESULTS } from "@actspace/tool-space/definitions";
import { HostError, peerRequestTimeout } from "@actspace/shared/host-protocol";
import { NOT_MEMBER_MESSAGE, createSpaceRemoteTools } from "../tools.js";
import { SPACE_REMOTE_TOOL_NAMES } from "../gate.js";
import type { SpaceRemoteHostPort } from "../port.js";

const binding = {ownerHostId:"a",hostId:"b",spaceId:"sp",memberId:"m",agentId:"agt_main",pairingId:"p"};
const sessions = {getOpen: (id:string) => id === "member" ? {header:{space:{spaceId:"sp",role:"worker" as const,binding}}} : undefined,
  memberCall: (_id:string,run:string) => run === "running" ? {binding,callId:"a"} : undefined, activeMemberCall:()=>undefined};
function setup(port: Partial<SpaceRemoteHostPort> = {}) {
  const full: SpaceRemoteHostPort = { online: () => true, call: vi.fn(async () => ({ ok: true })), snapshot: vi.fn(async () => ({ id: "art", name: "r.pdf", size: 3 * 1024 * 1024, sha256: "h", mediaType: "application/pdf" })), ...port };
  const registrations = createSpaceRemoteTools(sessions, full);
  const run = (name: string, args: unknown, sessionId = "member", agentRunId = "running") => registrations.find(item => item.definition.name === name)!.executor.execute(args, { sessionId, agentRunId, callId:name, workspaceRoot: "/ws", signal: new AbortController().signal });
  return { registrations, run, port: full };
}

it("registers the four tools with the names, descriptions and schemas of the shared definitions", async () => {
  const { registrations } = setup();
  expect(registrations.map(item => item.definition.name)).toEqual(["message_agents", "board_read", "board_update", "send_file"]);
  const definitions = (await import("@actspace/tool-space/definitions")).SERVER_WORKER_TOOL_DEFINITIONS;
  for (const [index, definition] of definitions.entries()) {
    expect(registrations[index]!.definition.description).toBe(definition.description);
    expect(registrations[index]!.definition.inputSchema).toEqual(definition.inputSchema);
  }
  expect(registrations.find(item => item.definition.name === "board_read")!.definition.concurrency).toBe("read-only");
});
it("forwards message_agents, board_read and board_update to the computer with the calling session", async () => {
  const { run, port } = setup({ call: vi.fn(async () => ({ delivered: ["a"] })) });
  const sent = await run("message_agents", { to: ["a"], text: "hi" });
  expect(sent).toMatchObject({ status: "completed" }); expect(sent.modelOutput[0]!.text).toBe(JSON.stringify({ delivered: ["a"] }));
  await run("board_read", { section: "tasks" });
  await run("board_update", { op: "post_notice", text: "n" });
  expect((port.call as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => [input.method, input.sessionId])).toEqual([["member.message", "member"], ["board.read", "member"], ["board.update", "member"]]);
});
it("refuses every tool on a session without the worker space header, and checks arguments", async () => {
  const { run, port } = setup();
  for (const name of SPACE_REMOTE_TOOL_NAMES) expect(await run(name, { to: ["a"], text: "t", op: "x", path: "p" }, "plain")).toMatchObject({ status: "failed", failure: { code: "NOT_MEMBER" }, modelOutput: [{ text: NOT_MEMBER_MESSAGE }] });
  expect(await run("message_agents", { to: [], text: "x" })).toMatchObject({ failure: { code: "INVALID_ARGUMENT" } });
  expect(await run("board_update", {})).toMatchObject({ failure: { code: "INVALID_ARGUMENT" } });
  expect(await run("board_read",{}, "member","queued")).toMatchObject({failure:{code:"NOT_MEMBER"}});
  expect(port.call).not.toHaveBeenCalled();
});
it("returns the fixed sentences when the computer is offline or does not answer, and relays the computer's own error", async () => {
  const offline = setup({ call: vi.fn(async () => { throw Object.assign(new Error("x"), { code: "OFFLINE" }); }) });
  expect(await offline.run("board_read", {})).toMatchObject({ status: "failed", modelOutput: [{ text: SEND_FILE_RESULTS.computerOffline }] });
  const disconnected = setup({ call: async () => { throw new HostError("MAINTENANCE", "Peer disconnected", true); } });
  expect(await disconnected.run("board_read", {})).toMatchObject({failure:{code:"OFFLINE"}});
  const malformed = setup({call: async () => null});
  expect(await malformed.run("send_file",{path:"r.pdf"})).toMatchObject({failure:{code:"INVALID_RECEIPT"}});
  const slow = setup({ call: vi.fn(async () => { throw Object.assign(new Error("x"), { code: "TIMEOUT" }); }) });
  expect(await slow.run("message_agents", { to: ["a"], text: "t" })).toMatchObject({ modelOutput: [{ text: SEND_FILE_RESULTS.computerTimeout }] });
  const denied = setup({ call: vi.fn(async () => { throw Object.assign(new Error("Space 已归档"), { code: "ARCHIVED" }); }) });
  expect(await denied.run("board_update", { op: "post_notice" })).toMatchObject({ failure: { code: "ARCHIVED" }, modelOutput: [{ text: "Space 已归档" }] });
});
it("send_file snapshots in the workspace, asks the computer to receive it with a size-scaled wait and reports the library path", async () => {
  const { run, port } = setup({ call: vi.fn(async () => ({ path: "/home/lib/r.pdf" })) });
  const result = await run("send_file", { path: "out/r.pdf", description: "报告" });
  expect(port.snapshot).toHaveBeenCalledWith({ sessionId: "member", workspaceRoot: "/ws", path: "out/r.pdf" });
  expect((port.call as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({ method: "file.send", binding, callId:"a", payload: { artifactId: "art", name: "r.pdf", size: 3 * 1024 * 1024, sha256: "h", description: "报告" } });
  expect(peerRequestTimeout((port.call as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toBe(75_000);
  expect(result.modelOutput[0]!.text).toBe(`${SEND_FILE_RESULTS.sentToComputer} /home/lib/r.pdf`);
  // 结果详情带字节数：卡片标题「· 3.0 MB」从 `result.size` 读；模型文字不含它。
  expect(result.detail).toEqual([{ label: "result", value: { size: 3 * 1024 * 1024, path: "/home/lib/r.pdf" } }]);
});
it("send_file does not even snapshot when the computer is offline, and surfaces a refused file", async () => {
  const offline = setup({ online: () => false });
  expect(await offline.run("send_file", { path: "a" })).toMatchObject({ status: "failed", failure: { code: "OFFLINE" }, modelOutput: [{ text: SEND_FILE_RESULTS.computerOffline }] });
  expect(offline.port.snapshot).not.toHaveBeenCalled();
  const bad = setup({ snapshot: vi.fn(async () => { throw Object.assign(new Error("File is outside the Session workspace"), { code: "FORBIDDEN" }); }) });
  expect(await bad.run("send_file", { path: "../x" })).toMatchObject({ status: "failed", modelOutput: [{ text: "File is outside the Session workspace" }] });
  expect(bad.port.call).not.toHaveBeenCalled();
});

it("queues only mail when the owner is offline",async()=>{
  const {run,port}=setup({online:()=>false});
  expect(await run("message_agents",{to:["a"],text:"hello"})).toMatchObject({status:"completed",modelOutput:[{text:"对方不在线，已排队"}]});
  expect(await run("board_read",{})).toMatchObject({failure:{code:"OFFLINE"}});
  expect(await run("board_update",{op:"post_notice"})).toMatchObject({failure:{code:"OFFLINE"}});
  expect(port.call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({binding,method:"member.message",callId:"a"}));
});
