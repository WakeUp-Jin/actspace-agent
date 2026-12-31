import { describe, expect, it } from "vitest";
import {
  BOARD_READ_DEFINITION,
  BOARD_UPDATE_DEFINITION,
  MESSAGE_AGENTS_DEFINITION,
  SEND_FILE_TO_COMPUTER_DEFINITION,
  SEND_FILE_TO_SERVER_DEFINITION,
  SERVER_WORKER_TOOL_DEFINITIONS,
} from "../definitions.js";
import { DRAFTS } from "../texts.js";
import { globalAgent, headers, output, setup } from "./helpers.js";

const members = [
  { agentId: "agt_srv_h1", name: "测试服", description: "", local: false },
  { agentId: "agt_hand", name: "Hand", description: "", local: false },
];
const toolNames = async (f: ReturnType<typeof setup>, id: string) =>
  ((await f.render(id))[0]!.tools ?? []).map((t) => t.name);

describe("tool definitions shared with the server plugin", () => {
  it("the local tools register exactly what the definitions say", async () => {
    const f = setup(headers);
    for (const definition of [MESSAGE_AGENTS_DEFINITION, BOARD_READ_DEFINITION, BOARD_UPDATE_DEFINITION, SEND_FILE_TO_SERVER_DEFINITION]) {
      const registered = f.tools.registry.listDefinitions().find((d) => d.name === definition.name)!;
      expect(registered.description).toBe(definition.description);
      expect(registered.inputSchema).toEqual(definition.inputSchema);
    }
    await f.dispose();
  });

  it("gives the server Worker its four tools; send_file toward the computer has no `to`", () => {
    expect(SERVER_WORKER_TOOL_DEFINITIONS.map((d) => d.name)).toEqual(["message_agents", "board_read", "board_update", "send_file"]);
    expect(Object.keys(SEND_FILE_TO_COMPUTER_DEFINITION.inputSchema.properties)).toEqual(["path", "description"]);
    expect(SEND_FILE_TO_SERVER_DEFINITION.inputSchema.required).toEqual(["path", "to"]);
  });
});

describe("server members in the coordinator's tools", () => {
  it("keeps send_file for the coordinator as servers join and leave, never for local Workers", async () => {
    const serverMembers: Array<{ agentId: string; name: string }> = [];
    const withServer = setup(headers, { members, serverMembers });
    const initial = (await withServer.render("lead"))[0]!.tools;
    expect(initial?.map(tool => tool.name)).toContain("send_file");
    serverMembers.push({ agentId: "agt_srv_h1", name: "测试服" });
    expect((await withServer.render("lead"))[0]!.tools).toEqual(initial);
    serverMembers.pop();
    expect((await withServer.render("lead"))[0]!.tools).toEqual(initial);
    expect(withServer.spaces.openServerMembers).not.toHaveBeenCalled();
    expect(await toolNames(withServer, "member")).not.toContain("send_file");
    expect((await withServer.render("lead"))[0]?.tools?.find(t => t.name === "send_file"))
      .toHaveProperty("inputSchema", SEND_FILE_TO_SERVER_DEFINITION.inputSchema);
    const refused = await withServer.call("send_file", { path: "a.md", to: "测试服" }, "member");
    expect(refused.status).toBe("failed");
    expect(refused.failure?.code).toBe("BOARD_PERMISSION_DENIED");
    await withServer.dispose();
  });

  it("send_file hands the arguments to the Space service and returns the server path", async () => {
    const f = setup(headers, { members, serverMembers: [{ agentId: "agt_srv_h1", name: "测试服" }] });
    const result = await f.call("send_file", { path: "a.md", to: "测试服", description: "报告" }, "lead");
    expect(output(result)).toEqual({ path: "/srv/work/actspace-received/Build/a.md" });
    // 字节数只进结果详情（卡片读 `result.size`），模型读到的结果不变。
    expect(result.detail).toEqual([{ label: "result", value: { path: "/srv/work/actspace-received/Build/a.md", size: 2048 } }]);
    expect(f.spaces.sendFileToServer).toHaveBeenCalledWith({ sessionId: "lead", path: "a.md", to: "测试服", description: "报告" });
    await f.dispose();
  });

  it("send_file without an open server member fails before the Space service is called", async () => {
    const f = setup(headers, { members });
    const result = await f.call("send_file", { path: "a.md", to: "测试服" }, "lead");
    expect(result.failure).toMatchObject({ code: "NOT_FOUND", message: DRAFTS.sendFileNoServer });
    f.infos.lead = { ...f.infos.lead!, archived: true };
    const archived = await f.call("send_file", { path: "a.md", to: "测试服" }, "lead");
    expect(archived.failure).toMatchObject({ code: "ARCHIVED", message: DRAFTS.spaceArchived });
    expect(f.spaces.sendFileToServer).not.toHaveBeenCalled();
    await f.dispose();
  });

  it("assign_task to a hand fails with the hand sentence and leaves no task on the board", async () => {
    const f = setup(headers, { members });
    const result = await f.call("assign_task", { to: "Hand", title: "t", detail: "d" }, "lead");
    expect(result.status).toBe("failed");
    expect(result.failure?.code).toBe("SERVER_IS_HAND");
    expect(result.failure?.message).toBe("Hand 现在是手，不收信。要用它的工具，直接调用。");
    expect(f.board.tasks).toHaveLength(0);
    expect(f.spaces.deliver).not.toHaveBeenCalled();
    await f.dispose();
  });
});

describe("roster summary marks for server Agents", () => {
  it("marks a configured server Agent and a model-less hand differently", async () => {
    const server = (id: string, name: string, model: unknown) =>
      ({ ...globalAgent(id, name, ""), origin: "server", server: { hostId: id.slice(8) }, model }) as never;
    const f = setup(headers, {
      roster: [server("agt_srv_h1", "测试服", { model: "openai:x", thinking: null }), server("agt_srv_h2", "EV", null)],
    });
    const text = ((await f.render("lead")).at(-1)!.supplements ?? []).find((s) => s.id === "space-roster")!.text;
    expect(text).toContain("- agt_srv_h1: 测试服 · 在服务器上，看不到本机文件");
    expect(text).toContain("- agt_srv_h2: EV · 在服务器上，没配模型，只能当手");
    await f.dispose();
  });
});

describe("on a server Host (the Host gives tool-space-remote its port)", () => {
  it("registers one copy of each tool regardless of the return port", async () => {
    const f = setup(headers, { serverHost: true, owners: { lead: "agt_lead", member: "agt_worker", plain: "agt_chat" } });
    const names = f.tools.registry.listDefinitions().map(d => d.name);
    expect(new Set(names).size).toBe(11);
    expect(names).toHaveLength(11);
    expect(names).toContain("update_member");
    await f.dispose();
  });

  it("keeps session_history out of the adopting Turn, including retries and captured calls", async () => {
    let owner = "agt_main";
    const f = setup(headers, { withTranscript: true, turnOwner: id => id === "plain" ? owner : undefined });
    expect(await toolNames(f, "plain")).toEqual([]);
    f.owners.plain = "agt_main";
    expect(await toolNames(f, "plain")).toEqual([]);
    f.owners.plain = "agt_chat";
    expect(await toolNames(f, "plain")).toEqual([]);
    expect(await toolNames(f, "plain")).toEqual([]);
    expect((await f.call("session_history", {}, "plain")).status).toBe("failed");
    expect(f.transcript.queryOwnSessions).not.toHaveBeenCalled();
    owner = "agt_chat";
    expect(await toolNames(f, "plain")).toEqual(["session_history"]);
    expect((await f.call("session_history", {}, "plain")).status).toBe("completed");
    await f.dispose();
  });

  it("keeps session_history for sessions that belong to an Agent, space header or not, and hides it from the rest", async () => {
    const f = setup(headers, { serverHost: true, owners: { lead: "agt_lead", plain: "agt_chat" }, withTranscript: true });
    expect(f.service.planFor("plain").tools).toEqual(["session_history"]);
    expect(f.service.planFor("lead").tools).toContain("session_history");
    expect(f.service.planFor("member").tools).toEqual(["message_agents", "board_read", "board_update"]);
    expect(await toolNames(f, "plain")).toEqual(["session_history"]);
    expect(await toolNames(f, "member")).not.toContain("session_history");
    expect((await f.call("session_history", {}, "plain")).status).toBe("completed");
    expect((await f.call("session_history", {}, "member")).status).toBe("failed");
    await f.dispose();
  });

  it("keeps local prompts and role checks on a server", async () => {
    const f = setup(headers, { serverHost: true, owners: { lead: "agt_lead" } });
    const writes: Array<{ tools?: Array<{ name: string }>; system?: unknown }> = [];
    const tools = ["message_agents", "board_read", "board_update", "send_file", "session_history", "bash"].map((name) => ({ name }));
    await f.source.get({ request: { sessionId: "lead" }, content: { tools } } as never, (content) => writes.push(content as never));
    expect(writes.length).toBeGreaterThan(1);
    expect(writes[0]!.tools!.map((t) => t.name)).toEqual(tools.map((t) => t.name));
    expect(writes.some(write => write.system)).toBe(true);
    expect((await f.call("board_read", {}, "member")).status).toBe("completed");
    await f.dispose();
  });
});
