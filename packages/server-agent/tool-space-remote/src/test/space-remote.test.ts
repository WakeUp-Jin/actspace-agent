import { expect, it, vi } from "vitest";
import { SEND_FILE_RESULTS } from "@actspace/tool-space/definitions";
import { createSpaceRemoteSource } from "../context.js";
import { NOT_MEMBER_MESSAGE, registerSpaceRemoteTools } from "../tools.js";
import { SPACE_REMOTE_TOOL_NAMES } from "../gate.js";
import type { SpaceRemoteHostPort } from "../port.js";

type Registration = { definition: { name: string; description: string; inputSchema: unknown; concurrency: string }; executor: { execute(args: unknown, context: unknown): Promise<{ status: string; modelOutput: { text: string }[]; failure?: { code: string } }> } };
const headers = new Map<string, { space?: { spaceId: string; role: "coordinator" | "worker" } }>([
  ["member", { space: { spaceId: "sp", role: "worker" } }], ["plain", {}],
]);
const sessions = { getOpen: (id: string) => headers.has(id) ? { header: headers.get(id)! } : undefined };
function setup(port: Partial<SpaceRemoteHostPort> = {}) {
  const registrations: Registration[] = [];
  const tools = { register: (registration: Registration) => { registrations.push(registration); return { dispose: async () => {} }; } };
  const full: SpaceRemoteHostPort = { online: () => true, call: vi.fn(async () => ({ ok: true })), snapshot: vi.fn(async () => ({ id: "art", name: "r.pdf", size: 3 * 1024 * 1024, sha256: "h", mediaType: "application/pdf" })), turnContext: () => undefined, ...port };
  registerSpaceRemoteTools(tools as never, sessions as never, full);
  const run = (name: string, args: unknown, sessionId = "member") => registrations.find(item => item.definition.name === name)!.executor.execute(args, { sessionId, workspaceRoot: "/ws", signal: new AbortController().signal });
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
  expect((port.call as ReturnType<typeof vi.fn>).mock.calls.map(([input]) => [input.method, input.sessionId])).toEqual([["space.message", "member"], ["space.board", "member"], ["space.boardUpdate", "member"]]);
});
it("refuses every tool on a session without the worker space header, and checks arguments", async () => {
  const { run, port } = setup();
  for (const name of SPACE_REMOTE_TOOL_NAMES) expect(await run(name, { to: ["a"], text: "t", op: "x", path: "p" }, "plain")).toMatchObject({ status: "failed", failure: { code: "NOT_MEMBER" }, modelOutput: [{ text: NOT_MEMBER_MESSAGE }] });
  expect(await run("message_agents", { to: [], text: "x" })).toMatchObject({ failure: { code: "INVALID_ARGUMENT" } });
  expect(await run("board_update", {})).toMatchObject({ failure: { code: "INVALID_ARGUMENT" } });
  expect(port.call).not.toHaveBeenCalled();
});
it("returns the fixed sentences when the computer is offline or does not answer, and relays the computer's own error", async () => {
  const offline = setup({ call: vi.fn(async () => { throw Object.assign(new Error("x"), { code: "OFFLINE" }); }) });
  expect(await offline.run("board_read", {})).toMatchObject({ status: "failed", modelOutput: [{ text: SEND_FILE_RESULTS.computerOffline }] });
  const slow = setup({ call: vi.fn(async () => { throw Object.assign(new Error("x"), { code: "TIMEOUT" }); }) });
  expect(await slow.run("message_agents", { to: ["a"], text: "t" })).toMatchObject({ modelOutput: [{ text: SEND_FILE_RESULTS.computerTimeout }] });
  const denied = setup({ call: vi.fn(async () => { throw Object.assign(new Error("Space 已归档"), { code: "ARCHIVED" }); }) });
  expect(await denied.run("board_update", { op: "post_notice" })).toMatchObject({ failure: { code: "ARCHIVED" }, modelOutput: [{ text: "Space 已归档" }] });
});
it("send_file snapshots in the workspace, asks the computer to receive it with a size-scaled wait and reports the library path", async () => {
  const { run, port } = setup({ call: vi.fn(async () => ({ path: "/home/lib/r.pdf" })) });
  const result = await run("send_file", { path: "out/r.pdf", description: "报告" });
  expect(port.snapshot).toHaveBeenCalledWith({ sessionId: "member", workspaceRoot: "/ws", path: "out/r.pdf" });
  expect((port.call as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({ method: "space.receiveFile", params: { artifactId: "art", name: "r.pdf", size: 3 * 1024 * 1024, sha256: "h", description: "报告" }, timeoutMs: 75_000 });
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

const content = (names: string[]) => ({ tools: [...names, "bash"].map(name => ({ name })) });
it("the context source hides the four names from ordinary sessions and adds nothing", async () => {
  const source = createSpaceRemoteSource(sessions as never, { turnContext: () => ({ system: "s" }) });
  const writes: Record<string, unknown>[] = [];
  await source.get({ request: { sessionId: "plain" }, content: content([...SPACE_REMOTE_TOOL_NAMES]) } as never, value => writes.push(value));
  expect(writes).toEqual([{ tools: [{ name: "bash" }] }]);
});
it("for a member session it keeps the tools and puts this turn's system text after the system prompt, notices as a supplement", async () => {
  let turn: { system: string; notices?: string } | undefined = { system: "成员甲、乙", notices: "新通知" };
  const source = createSpaceRemoteSource(sessions as never, { turnContext: () => turn });
  const writes: Record<string, any>[] = [];
  await source.get({ request: { sessionId: "member" }, content: content([...SPACE_REMOTE_TOOL_NAMES]) } as never, value => writes.push(value));
  expect(writes).toHaveLength(1); expect(writes[0]).not.toHaveProperty("tools");
  expect(writes[0]!.system.sections[0]).toMatchObject({ content: "成员甲、乙" });
  expect(writes[0]!.supplements).toMatchObject([{ id: "space-board", text: "新通知" }]);
  turn = { system: "成员甲、乙、丙" };
  await source.get({ request: { sessionId: "member" }, content: content([]) } as never, value => writes.push(value));
  expect(writes[1]!.system.sections[0].content).toBe("成员甲、乙、丙"); expect(writes[1]).not.toHaveProperty("supplements");
  turn = undefined; const before = writes.length;
  await source.get({ request: { sessionId: "member" }, content: content([]) } as never, value => writes.push(value));
  expect(writes).toHaveLength(before);
});
