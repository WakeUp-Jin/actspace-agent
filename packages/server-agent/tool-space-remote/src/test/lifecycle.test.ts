import { describe, expect, it, vi } from "vitest";
import { ACTSPACE_SERVICE_IDS } from "@actspace/cordis-adapter";
import { CONTEXT_ASSEMBLY_SERVICE_ID } from "@actspace/context-assembly/manifest";
import { apply, inject } from "../plugin.js";
import { manifest, SPACE_REMOTE_HOST_PORT_ID } from "../manifest.js";

function fakeContext(port?: unknown) {
  const registered: string[] = [], sources: { kind: string; roles?: readonly string[] }[] = [], disposed: string[] = [];
  const cleanups: (() => unknown)[] = [];
  const services: Record<string, unknown> = {
    "tools.runtime": { register: (registration: { definition: { name: string } }) => { registered.push(registration.definition.name); return { dispose: async () => { disposed.push(registration.definition.name); } }; } },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: { getOpen: () => undefined },
    [CONTEXT_ASSEMBLY_SERVICE_ID]: { register: (source: { kind: string; roles?: readonly string[] }) => { sources.push(source); return () => { sources.length = 0; }; } },
    ...(port ? { [SPACE_REMOTE_HOST_PORT_ID]: port } : {}),
  };
  const ctx = { get: (id: string) => services[id], provide: vi.fn(), effect: (factory: () => () => unknown) => { cleanups.push(factory()); } };
  return { ctx: ctx as never, registered, sources, disposed, dispose: async () => { for (const cleanup of cleanups) await cleanup(); } };
}

describe("space-remote lifecycle", () => {
  it("declares no static tool and the same injects as the code", () => {
    expect(manifest.pluginId).toBe("actspace.tool-space-remote");
    expect(manifest.contributions.tools).toEqual([]);
    for (const service of inject) expect(JSON.stringify(manifest)).toContain(service);
  });
  it("registers no tools and only an inert context source without the Host port (a desktop Host)", () => {
    const harness = fakeContext();
    apply(harness.ctx);
    expect(harness.registered).toEqual([]); expect(harness.sources).toMatchObject([{ kind: "space-remote", roles: ["main"] }]);
    const source = harness.sources[0] as unknown as { create?: () => { get: (...args: never[]) => unknown; fields: readonly string[] } };
    if (source.create) expect(source.create().fields).toEqual([]);
  });
  it("registers the four tools and one context source for the main agent when the Host provides the port, and removes the tools on dispose", async () => {
    const harness = fakeContext({ online: () => true, call: async () => null, snapshot: async () => ({}), turnContext: () => undefined });
    apply(harness.ctx);
    expect(harness.registered).toEqual(["message_agents", "board_read", "board_update", "send_file"]);
    expect(harness.sources).toMatchObject([{ kind: "space-remote" }]);
    expect(harness.sources[0]).not.toHaveProperty("roles");
    await harness.dispose();
    expect(harness.disposed).toEqual(["message_agents", "board_read", "board_update", "send_file"]);
  });
});
