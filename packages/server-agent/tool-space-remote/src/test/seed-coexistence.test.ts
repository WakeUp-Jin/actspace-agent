import { describe, expect, it, vi } from "vitest";
import { ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import { CONTEXT_ASSEMBLY_SERVICE_ID } from "@actspace/context-assembly/manifest";
import { CONTEXT_TEXTS_SERVICE_ID, ROSTER_SERVICE_ID, SPACE_BOARD_SERVICE_ID, SPACE_SERVICE_ID } from "@actspace/shared";
import { ToolRuntime } from "@actspace/tool-runtime";
import { TOOL_SPACE_REMOTE_PORT_ID } from "@actspace/tool-space";
import { apply as applySpaceTools } from "@actspace/tool-space/plugin";
import { apply as applySpaceRemote } from "../plugin.js";
import { SPACE_REMOTE_HOST_PORT_ID } from "../manifest.js";

const binding = {ownerHostId:"a",hostId:"b",spaceId:"spc_a",memberId:"m",agentId:"agt_main",pairingId:"p"};
type Header = { readonly space?: { readonly binding?: typeof binding; readonly spaceId: string; readonly role: "coordinator" | "worker" } };
const FOUR = ["message_agents", "board_read", "board_update", "send_file"];
const headers: Record<string, Header> = {
  plain: {},
  primary: {},
  local:{space:{spaceId:"spc_a",role:"worker"}},
  stale:{space:{spaceId:"spc_b",role:"worker"}},
  member: { space: { binding, spaceId: "spc_a", role: "worker" } },
  chat: {},
};
const owners: Record<string, string> = { member: "agt_srv", chat: "agt_chat", primary:"agt_main" };

/** A server Host the way the seed starts it: `space-tools` and `space-remote` both loaded into one tool runtime. */
function seedHarness(options: { port: boolean }) {
  const tools = new ToolRuntime();
  const sources: { kind: string; create: (options: never) => { get: (context: unknown, write: (content: unknown) => void) => unknown } }[] = [];
  const cleanups: (() => unknown)[] = [];
  const call=vi.fn(async()=>({version:1,tasks:[]}));
  const services: Record<string, unknown> = {
    "tools.runtime": tools,
    [CONTEXT_ASSEMBLY_SERVICE_ID]: { register: (source: (typeof sources)[number]) => { sources.push(source); return () => undefined; } },
    [CONTEXT_TEXTS_SERVICE_ID]: { get: (id: string) => id, register: () => () => undefined },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: { memberCall: () => ({callId:"a",binding}), activeMemberCall:()=>undefined, getOpen: (id: string) => (headers[id] === undefined ? undefined : { header: headers[id] }) },
    [SPACE_SERVICE_ID]: { sessionContext: (id:string) => id==="local" ? {spaceId:"spc_a",role:"worker",version:1,spaceName:"local",instructions:"",members:[],self:{name:"me"}}: undefined },
    [SPACE_BOARD_SERVICE_ID]: {read:async()=>({version:1,tasks:[],notices:[]}),noticeDigest:()=>({version:1,notices:[]})},
    [ROSTER_SERVICE_ID]: { ownerOf: (id: string) => owners[id], get: async () => null, list: async () => [], observe: () => () => undefined },
    ...(options.port ? { [SPACE_REMOTE_HOST_PORT_ID]: { online: () => true, call, snapshot: async () => ({}) } } : {}),
  };
  const ctx = { get: (id: string) => services[id], provide: (id: string, value: unknown) => { services[id] = value; }, effect: (factory: () => unknown) => { const cleanup = factory(); if (typeof cleanup === "function") cleanups.push(cleanup as () => unknown); } };
  applySpaceTools(ctx as never);
  applySpaceRemote(ctx as never);
  const toolNames = () => tools.registry.listDefinitions().map(definition => definition.name);
  /** The tool names a request for this session ends up with, after every registered context source has filtered the list. */
  const requestTools = async (sessionId: string) => {
    let current = tools.registry.listDefinitions().map(definition => ({ name: definition.name }));
    for (const registration of sources) {
      await registration.create({} as never).get({ request: { sessionId }, content: { tools: current } }, (content: unknown) => { const next = (content as { tools?: { name: string }[] }).tools; if (next) current = next; });
    }
    return current.map(tool => tool.name).sort();
  };
  return { call,execute:(sessionId:string)=>tools.registry.capture("board_read").executor.execute({section:"tasks"},{sessionId,signal:new AbortController().signal} as never),toolNames, requestTools, dispose: async () => { for (const cleanup of cleanups.reverse()) await cleanup(); } };
}

describe("space-tools and space-remote loaded together on a server Host", () => {
  it("dispatches per request even with a stale visitor route for a local member",async()=>{
    const h=seedHarness({port:true});
    try {
      expect(await h.requestTools("local")).toEqual(["board_read","board_update","message_agents"]);
      expect(await h.requestTools("stale")).toEqual([]);
      await h.execute("member");await h.execute("local");await h.execute("plain");await h.execute("stale");
      expect(h.call).toHaveBeenCalledTimes(1);
      expect(h.call).toHaveBeenCalledWith(expect.objectContaining({sessionId:"member",binding,callId:"a",method:"board.read"}));
    } finally {await h.dispose();}
  });
  it("uses the same port id on both sides", () => {
    expect(TOOL_SPACE_REMOTE_PORT_ID).toBe(SPACE_REMOTE_HOST_PORT_ID);
  });

  it("registers session_history once and each of the four Space tools once", async () => {
    const harness = seedHarness({ port: true });
    const names = harness.toolNames();
    expect(names).toContain("session_history");
    for (const name of FOUR) expect(names.filter(item => item === name), name).toHaveLength(1);
    expect(names.sort()).toEqual([
      ...FOUR, "session_history", "add_member", "update_member", "suggest_keep",
      "board_plan", "assign_task", "reply_external", "propose_subscription",
    ].sort());
    await harness.dispose();
  });

  it("gives a Space member session its four tools and session_history, an Agent chat only session_history, and a base session nothing", async () => {
    const harness = seedHarness({ port: true });
    expect(await harness.requestTools("member")).toEqual([...FOUR, "session_history"].sort());
    expect(await harness.requestTools("primary")).toEqual([]);
    expect(await harness.requestTools("chat")).toEqual(["session_history"]);
    expect(await harness.requestTools("plain")).toEqual([]);
    await harness.dispose();
  });

  it("keeps the desktop shape unchanged without the port: tool-space owns the Space tools, space-remote adds none", async () => {
    const harness = seedHarness({ port: false });
    expect(harness.toolNames()).toContain("session_history");
    for (const name of FOUR) expect(harness.toolNames().filter(item => item === name), name).toHaveLength(1);
    await harness.dispose();
  });
});
