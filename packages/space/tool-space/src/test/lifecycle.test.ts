import { describe, expect, it, vi } from "vitest";
import { ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import {
  CONTEXT_TEXTS_SERVICE_ID,
  ROSTER_SERVICE_ID,
  SPACE_BOARD_SERVICE_ID,
  SPACE_SERVICE_ID,
  type SessionSpaceRef,
  type SpaceSessionContext,
} from "@actspace/shared";
import { ToolRuntime } from "@actspace/tool-runtime";
import { ContextAssembly } from "@actspace/context-assembly";
import { manifest } from "../manifest.js";
import { NO_SPACE_TOOLS, SPACE_TOOL_NAMES, spaceToolPlan } from "../gate.js";
import { apply, inject } from "../plugin.js";
import { TOOL_SPACE_SERVICE, type ToolSpaceService } from "../service-keys.js";
import { TEXTS, renderSpaceContext } from "../texts.js";
import { createSpaceSource } from "../context.js";

type Header = { readonly space?: SessionSpaceRef };
function setup(headers: Record<string, Header> = {}) {
  const provided = new Map<string, unknown>(),
    registered: unknown[] = [],
    effects: Array<() => unknown> = [];
  const tools = new ToolRuntime(),
    assembly = new ContextAssembly([]);
  const infos: Record<string, SpaceSessionContext> = {};
  for (const [id, header] of Object.entries(headers))
    if (header.space)
      infos[id] = {
        spaceId: header.space.spaceId,
        spaceName: "Build",
        instructions: "Be careful",
        role: header.space.role,
        archived: false,
        self: { ...(header.space.role === "worker" ? { agentId: "agt_worker" } : {}), name: id },
        members: [{ agentId: "agt_worker", name: "Coder", description: "codes", local: true }],
        version: 1,
      };
  const spaces = {
    sessionContext: (id: string) => infos[id],
    deliver: vi.fn(async () => ({ messageId: "sent" })),
    addMember: vi.fn(async () => ({ added: true })),
    suggestKeep: vi.fn(async () => true),
  };
  const services: Record<string, unknown> = {
    "tools.runtime": tools,
    "context.assembly": assembly,
    [CONTEXT_TEXTS_SERVICE_ID]: {
      get: (id: string, variables: Record<string, unknown> = {}) => {
        const entry = TEXTS.find((t) => t.id === id);
        if (!entry) throw new Error(`Unknown text ${id}`);
        return entry.text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(variables[key]));
      },
      register: (entry: unknown) => {
        registered.push(entry);
        return () => undefined;
      },
    },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: {
      getOpen: (id: string) => (headers[id] === undefined ? undefined : { header: headers[id] }),
    },
    [SPACE_SERVICE_ID]: spaces,
    [SPACE_BOARD_SERVICE_ID]: {},
    [ROSTER_SERVICE_ID]: {},
  };
  const ctx = {
    get: (id: string) => provided.get(id) ?? services[id],
    provide: (id: string, value: unknown) => {
      provided.set(id, value);
    },
    effect: (factory: () => unknown) => {
      const cleanup = factory();
      if (typeof cleanup === "function") effects.push(cleanup as () => unknown);
    },
  };
  apply(ctx as never);
  const service = provided.get(TOOL_SPACE_SERVICE.id) as ToolSpaceService;
  const source = createSpaceSource(service, spaces);
  return {
    service,
    tools,
    registered,
    infos,
    spaces,
    assembly,
    dispose: async () => {
      for (const remove of effects.reverse()) await remove();
    },
    render: async (id: string) => {
      const writes: unknown[] = [];
      await source.get(
        {
          request: { sessionId: id },
          content: { tools: tools.registry.listDefinitions().map((d) => ({ name: d.name })) },
        } as never,
        (content) => writes.push(content),
      );
      return writes as Array<{
        tools?: Array<{ name: string }>;
        system?: unknown;
        supplements?: Array<{ text: string }>;
      }>;
    },
  };
}
const headers = {
  plain: {},
  lead: { space: { spaceId: "spc_a", role: "coordinator" as const } },
  member: { space: { spaceId: "spc_a", role: "worker" as const } },
};

describe("Space tools lifecycle and session boundaries", () => {
  it("keeps inject and contributions aligned with its manifest", async () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toContain(TOOL_SPACE_SERVICE.id);
    expect(manifest.contributions.tools).toEqual(SPACE_TOOL_NAMES.coordinator);
    const f = setup(headers);
    expect(f.assembly.kinds()).toContain("space");
    await f.dispose();
  });
  it("ordinary sessions receive no Space tools, prompt, or supplement in their request", async () => {
    const f = setup(headers);
    expect(f.service.planFor("plain")).toBe(NO_SPACE_TOOLS);
    expect(f.service.planFor("missing")).toBe(NO_SPACE_TOOLS);
    const writes = await f.render("plain");
    expect(writes).toEqual([{ tools: [] }]);
    expect(f.service.planFor("lead").tools).toEqual(SPACE_TOOL_NAMES.coordinator);
    expect(f.service.planFor("member").tools).toEqual(["message_agents"]);
    expect(spaceToolPlan(undefined)).toBe(NO_SPACE_TOOLS);
    await f.dispose();
  });
  it("filters by role, refreshes the supplement on version changes, and hides archived tools", async () => {
    const f = setup(headers),
      worker = await f.render("member"),
      lead = await f.render("lead");
    expect(worker[0].tools?.map((t) => t.name)).toEqual(["message_agents"]);
    expect(lead[0].tools?.map((t) => t.name).sort()).toEqual([...SPACE_TOOL_NAMES.coordinator].sort());
    expect(JSON.stringify(worker[1].system)).toContain("Space 的成员");
    expect(worker[1].supplements?.[0].text).toContain("Be careful");
    f.infos.lead = { ...f.infos.lead, version: 2, instructions: "Changed", archived: true };
    const changed = await f.render("lead");
    expect(changed[0].tools).toEqual([]);
    expect(changed[1].supplements?.[0].text).toContain("Changed");
    await f.dispose();
  });
  it("rejects Worker add_member and suggest_keep calls with an explicit reason, even through captured executors", async () => {
    const f = setup(headers);
    for (const name of ["add_member", "suggest_keep"]) {
      const result = await f.tools.registry
        .capture(name)
        .executor.execute({ agentId: "agt_worker" }, { sessionId: "member" } as never);
      expect(result).toMatchObject({
        status: "failed",
        failure: { code: "BOARD_PERMISSION_DENIED", message: expect.stringContaining("Only the coordinator") },
      });
    }
    expect(f.spaces.addMember).not.toHaveBeenCalled();
    expect(f.spaces.suggestKeep).not.toHaveBeenCalled();
    await f.dispose();
  });
  it("routes messages by id or name and validates ambiguous, missing, and ordinary-session calls", async () => {
    const f = setup(headers),
      call = f.tools.registry.capture("message_agents").executor;
    expect(
      (await call.execute({ to: ["Coder", "coordinator"], text: "hello" }, { sessionId: "lead" } as never)).status,
    ).toBe("completed");
    expect(f.spaces.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { kind: "coordinator" },
        to: [{ kind: "agent", agentId: "agt_worker", name: "Coder" }, { kind: "coordinator" }],
      }),
    );
    expect((await call.execute({ to: ["unknown"], text: "hello" }, { sessionId: "member" } as never)).status).toBe(
      "failed",
    );
    expect((await call.execute({ to: ["coordinator"], text: "hello" }, { sessionId: "plain" } as never)).status).toBe(
      "failed",
    );
    await f.dispose();
  });
  it("lets the coordinator add a local member and suggest keeping it", async () => {
    const f = setup(headers);
    expect(
      (
        await f.tools.registry
          .capture("add_member")
          .executor.execute({ name: "Tester", guidance: "Test carefully" }, { sessionId: "lead" } as never)
      ).status,
    ).toBe("completed");
    expect(f.spaces.addMember).toHaveBeenCalledWith("spc_a", {
      addedBy: "coordinator",
      create: { name: "Tester", description: "", guidance: "Test carefully" },
    });
    expect(
      (
        await f.tools.registry
          .capture("suggest_keep")
          .executor.execute({ agentId: "agt_worker" }, { sessionId: "lead" } as never)
      ).status,
    ).toBe("completed");
    await f.dispose();
  });
  it("requires dependencies and keeps two installed copies separate", async () => {
    expect(() => apply({ get: () => undefined } as never)).toThrow("requires session.runtime");
    const one = setup(headers),
      two = setup();
    expect(one.service).not.toBe(two.service);
    expect(two.service.planFor("lead").active).toBe(false);
    expect((await two.render("lead"))[0].tools).toEqual([]);
    await one.dispose();
    await two.dispose();
  });
  it("tells only a Worker in its own git worktree where it works", () => {
    const base: SpaceSessionContext = {
      spaceId: "spc_1",
      spaceName: "Build",
      instructions: "go",
      role: "worker",
      archived: false,
      self: { agentId: "agt_1", name: "Coder" },
      members: [],
      version: 1,
    };
    expect(renderSpaceContext(base)).not.toContain("工作树");
    const text = renderSpaceContext({ ...base, worktree: { path: "/wt/1", branch: "actspace/wt-1", baseBranch: "main" } });
    expect(text).toContain("/wt/1");
    expect(text).toContain("actspace/wt-1");
    expect(text).toContain("main");
  });
});
