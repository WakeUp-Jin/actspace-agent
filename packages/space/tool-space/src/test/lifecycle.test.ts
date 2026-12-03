import { describe, expect, it } from "vitest";
import { ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_SERVICE_ID, ROSTER_SERVICE_ID, SPACE_BOARD_SERVICE_ID, SPACE_SERVICE_ID, type SessionSpaceRef } from "@actspace/shared";
import { ToolRuntime } from "@actspace/tool-runtime";
import { manifest } from "../manifest.js";
import { NO_SPACE_TOOLS, SPACE_TOOL_NAMES, spaceToolPlan } from "../gate.js";
import { apply, inject } from "../plugin.js";
import { TOOL_SPACE_SERVICE, type ToolSpaceService } from "../service-keys.js";

type Header = { readonly space?: SessionSpaceRef };

function setup(headers: Record<string, Header>) {
  const provided = new Map<string, unknown>();
  const registered: unknown[] = [];
  const tools = new ToolRuntime();
  const services: Record<string, unknown> = {
    "tools.runtime": tools,
    [CONTEXT_TEXTS_SERVICE_ID]: { register: (entry: unknown) => { registered.push(entry); return () => undefined; } },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: { getOpen: (id: string) => headers[id] === undefined ? undefined : { header: headers[id] } },
    [SPACE_SERVICE_ID]: {}, [SPACE_BOARD_SERVICE_ID]: {}, [ROSTER_SERVICE_ID]: {},
  };
  const ctx = {
    get: (id: string) => provided.get(id) ?? services[id],
    provide: (id: string, value: unknown) => { provided.set(id, value); },
    effect: (factory: () => unknown) => { factory(); },
  };
  apply(ctx as never);
  return { service: provided.get(TOOL_SPACE_SERVICE.id) as ToolSpaceService, tools, registered };
}

describe("space-tools", () => {
  it("keeps the plugin inject list and the manifest in step", () => {
    expect([...inject]).toEqual([...(manifest.behaviors[0]?.injects ?? [])]);
    expect(manifest.behaviors[0]?.provides).toEqual([TOOL_SPACE_SERVICE.id]);
    expect(manifest.display?.scope).toBe("session");
  });

  it("adds no tool and no prompt to a session without the space header", () => {
    const { service, tools, registered } = setup({ plain: {}, other: { space: undefined } });
    expect(service.planFor("plain")).toBe(NO_SPACE_TOOLS);
    expect(service.planFor("other")).toEqual({ active: false, tools: [], prompt: false });
    expect(service.planFor("not-open")).toBe(NO_SPACE_TOOLS);
    expect(tools.registry.listDefinitions()).toEqual([]);
    expect(registered).toEqual([]);
  });

  it("turns tools and the prompt on only for a session with the space header, by role", () => {
    const { service } = setup({ lead: { space: { spaceId: "spc_a", role: "coordinator" } }, member: { space: { spaceId: "spc_a", role: "worker" } } });
    expect(service.planFor("lead")).toEqual({ active: true, spaceId: "spc_a", role: "coordinator", tools: SPACE_TOOL_NAMES.coordinator, prompt: true });
    expect(service.planFor("member")).toMatchObject({ active: true, role: "worker", prompt: true });
    expect(spaceToolPlan(undefined)).toBe(NO_SPACE_TOOLS);
  });

  it("fails at load time when the Space services are missing", () => {
    const ctx = { get: () => undefined, provide: () => undefined, effect: () => undefined };
    expect(() => apply(ctx as never)).toThrow("requires session.runtime");
  });

  it("two copies installed side by side do not share state", () => {
    const one = setup({ s: { space: { spaceId: "spc_a", role: "worker" } } });
    const two = setup({});
    expect(one.service).not.toBe(two.service);
    expect(one.service.planFor("s").active).toBe(true);
    expect(two.service.planFor("s").active).toBe(false);
  });
});
