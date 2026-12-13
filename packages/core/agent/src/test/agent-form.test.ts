import { describe, expect, it } from "vitest";
import { AgentScope } from "@actspace/scope";
import { ToolRuntime as RealToolRuntime, type ToolRuntime } from "@actspace/tool-runtime";
import { activateAgentFormTools, agentFormComposition, agentFormForRegisteredTools, defineMainAgentForm, type AgentFormMember } from "../agent-form.js";
import { allowedAgentModeTools, type ModeVisibleTool } from "../agent-mode-policy.js";

const MEMBERS: readonly AgentFormMember[] = [
  { id: "test.read", version: 2, required: true, toolNames: ["read_file", "list_directory"] },
  { id: "test.todo", version: 1, required: true, toolNames: ["todo_read", "todo_write"] },
  { id: "test.browser", version: 2, required: false, toolNames: ["browser_help"] },
];
const FORM = defineMainAgentForm(MEMBERS);

function runtime(missing: readonly string[] = []): ToolRuntime {
  return { registry: { listRegisteredDefinitions: () => MEMBERS.flatMap(member => member.toolNames
    .filter(name => !missing.includes(name))
    .map(name => ({ name, pluginId: member.id }))) } } as unknown as ToolRuntime;
}

function registeredRuntime(visibility: Readonly<Record<string, () => boolean>>): ToolRuntime {
  const real = new RealToolRuntime();
  for (const member of MEMBERS) for (const name of member.toolNames) {
    real.register({
      definition: { abiVersion: 2, pluginId: member.id, name, definitionVersion: 1, description: name, inputSchema: { type: "object", properties: {}, additionalProperties: false }, effects: [], modes: ["plan", "agent"], concurrency: "read-only", sensitiveArgumentPaths: [], resultSchemaVersion: 1 },
      executor: { execute: async () => ({ status: "completed", summary: "ok", modelOutput: [] }) },
      ...(visibility[name] === undefined ? {} : { visible: visibility[name] }),
    });
  }
  return real;
}

describe("main Agent form", () => {
  it("binds each member to its own scope and releases contributions independently", async () => {
    const first = new AgentScope("first");
    const second = new AgentScope("second");
    const formed = activateAgentFormTools(FORM, first, runtime(["browser_help"]));
    activateAgentFormTools(FORM, second, runtime());
    expect(formed.members.map(member => member.id)).toEqual(["test.read", "test.todo"]);
    expect(first.tools.get("read_file")?.owner).toBe("test.read");
    expect(first.tools.get("browser_help")).toBeUndefined();
    expect(second.tools.get("browser_help")?.owner).toBe("test.browser");
    await first.dispose();
    await first.dispose();
    expect(first.tools.entries()).toEqual([]);
    expect(second.tools.get("read_file")).toBeDefined();
    await second.dispose();
  });

  it("fails closed and cleans registered members when required activation is incomplete", async () => {
    const scope = new AgentScope("failed");
    expect(() => activateAgentFormTools(FORM, scope, runtime(["todo_write"]))).toThrow(/test.todo/);
    await scope.dispose();
    expect(scope.tools.entries()).toEqual([]);
  });

  it("binds a registered optional member even while it is hidden from requests", async () => {
    const real = registeredRuntime({ browser_help: () => false });
    const scope = new AgentScope("hidden-optional");
    const formed = activateAgentFormTools(FORM, scope, real);
    expect(formed.members.map(member => member.id)).toContain("test.browser");
    expect(scope.tools.get("browser_help")?.owner).toBe("test.browser");
    expect(real.registry.listDefinitions().map(tool => tool.name)).not.toContain("browser_help");
    await scope.dispose();
  });

  it("distinguishes a hidden tool from a missing registration on a required member", async () => {
    const real = registeredRuntime({ todo_write: () => false });
    const scope = new AgentScope("hidden-required");
    activateAgentFormTools(FORM, scope, real);
    expect(scope.tools.get("todo_write")?.owner).toBe("test.todo");
    expect(real.registry.listDefinitions().map(tool => tool.name)).not.toContain("todo_write");
    await scope.dispose();
  });

  it("lets a member leave its optional tools unregistered, and still requires the others", async () => {
    const form = defineMainAgentForm([{ id: "test.web", version: 1, required: true, toolNames: ["web", "web_search"], optionalToolNames: ["web_search"] }]);
    const fake = (names: readonly string[]) => ({ registry: { listRegisteredDefinitions: () => names.map(name => ({ name, pluginId: "test.web" })) } }) as unknown as ToolRuntime;
    const without = new AgentScope("no-search");
    expect(activateAgentFormTools(form, without, fake(["web"])).members[0]!.toolNames).toEqual(["web"]);
    expect(without.tools.get("web_search")).toBeUndefined();
    const withSearch = new AgentScope("search");
    expect(activateAgentFormTools(form, withSearch, fake(["web", "web_search"])).members[0]!.toolNames).toEqual(["web", "web_search"]);
    const broken = new AgentScope("broken");
    expect(() => activateAgentFormTools(form, broken, fake(["web_search"]))).toThrow(/incomplete or unavailable/);
    await Promise.all([without.dispose(), withSearch.dispose(), broken.dispose()]);
  });

  it("accepts a member with only run-time tools and refuses an optional tool it does not declare", () => {
    expect(() => defineMainAgentForm([{ id: "test.dynamic", version: 1, required: false, toolNames: [], dynamicTools: true }])).not.toThrow();
    expect(() => defineMainAgentForm([{ id: "test.bad", version: 1, required: true, toolNames: ["a"], optionalToolNames: ["b"] }])).toThrow(/does not declare/);
  });

  it("rejects duplicate members, shared tool names, toolless members and zero versions", () => {
    expect(() => defineMainAgentForm([MEMBERS[0]!, MEMBERS[0]!])).toThrow(/listed twice/);
    expect(() => defineMainAgentForm([MEMBERS[0]!, { id: "test.other", version: 1, required: true, toolNames: ["read_file"] }])).toThrow(/claimed by both/);
    expect(() => defineMainAgentForm([{ id: "test.empty", version: 1, required: true, toolNames: [] }])).toThrow(/contributes no tools/);
    expect(() => defineMainAgentForm([{ id: "test.zero", version: 0, required: true, toolNames: ["x"] }])).toThrow(/positive version/);
  });

  it("records a stable member digest separate from Host plugin provenance", () => {
    const required = agentFormComposition(FORM, []);
    const browser = agentFormComposition(FORM, [{ id: "test.browser", version: "2.0.0" }]);
    expect(required.members).toHaveLength(2);
    expect(browser.members).toHaveLength(3);
    expect(browser.digest).not.toBe(required.digest);
    expect(agentFormComposition(FORM, [{ id: "unrelated.host-plugin", version: "1.0.0" }]).digest).toBe(required.digest);
  });
});

describe("mode policy", () => {
  const tool = (name: string, modes: ModeVisibleTool["modes"], pluginId = "test.tools"): ModeVisibleTool => ({ name, pluginId, modes });
  const definitions = [tool("web", ["chat"]), tool("read_file", ["plan", "agent"]), tool("bash", ["agent"]), tool("hidden", [])];

  it("shows a tool only in the modes its definition declares", () => {
    expect([...allowedAgentModeTools("chat", definitions)]).toEqual(["web"]);
    expect([...allowedAgentModeTools("plan", definitions)]).toEqual(["read_file"]);
    expect([...allowedAgentModeTools("agent", definitions)]).toEqual(["read_file", "bash"]);
    expect(() => allowedAgentModeTools("other" as never, definitions)).toThrow(/Unsupported Agent mode/);
  });

  it("admits custom plugins' tools only in Agent mode whatever they declare", () => {
    const custom = tool("custom_echo", ["chat", "plan", "agent"], "custom.echo");
    for (const mode of ["chat", "plan"] as const) expect([...allowedAgentModeTools(mode, [custom])]).toEqual([]);
    expect([...allowedAgentModeTools("agent", [custom])]).toEqual(["custom_echo"]);
  });
});

describe("per-Harness form", () => {
  it("is the same form when the Harness registered every member", () => {
    expect(agentFormForRegisteredTools(FORM, runtime())).toBe(FORM);
  });

  it("drops the requirement of a member whose plugin this Harness left out, and keeps partial members incomplete", async () => {
    const form = agentFormForRegisteredTools(FORM, runtime(["todo_read", "todo_write"]));
    expect(form.members.map(member => [member.id, member.required])).toEqual([["test.read", true], ["test.todo", false], ["test.browser", false]]);
    const scope = new AgentScope("without-todo");
    expect(activateAgentFormTools(form, scope, runtime(["todo_read", "todo_write"])).members.map(member => member.id)).toEqual(["test.read", "test.browser"]);
    await scope.dispose();
    const partial = agentFormForRegisteredTools(FORM, runtime(["todo_write"]));
    expect(() => activateAgentFormTools(partial, new AgentScope("partial"), runtime(["todo_write"]))).toThrow("incomplete or unavailable");
  });
});
