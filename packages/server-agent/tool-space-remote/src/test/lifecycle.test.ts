import { describe, expect, it } from "vitest";
import { ACTSPACE_SERVICE_IDS, createCordisRoot, mountIsolatedCordisTree } from "@actspace/cordis-adapter";
import { CONTEXT_ASSEMBLY_SERVICE_ID } from "@actspace/context-assembly/manifest";
import { apply, inject } from "../plugin.js";
import { manifest, SPACE_REMOTE_HOST_PORT_ID } from "../manifest.js";

function fakeContext(port?: unknown) {
  const registered: string[] = [], sources: { kind: string; roles?: readonly string[] }[] = [], disposed: string[] = [];
  const cleanups: (() => unknown)[] = [];
  const services: Record<string, unknown> = {
    "space.service": { sessionContext: () => undefined },
    "tools.runtime": { register: (registration: { definition: { name: string } }) => { registered.push(registration.definition.name); return { dispose: async () => { disposed.push(registration.definition.name); } }; } },
    [ACTSPACE_SERVICE_IDS.sessionRuntime]: { getOpen: () => undefined },
    [CONTEXT_ASSEMBLY_SERVICE_ID]: { register: (source: { kind: string; roles?: readonly string[] }) => { sources.push(source); return () => { sources.length = 0; }; } },
    ...(port ? { [SPACE_REMOTE_HOST_PORT_ID]: port } : {}),
  };
  const ctx = { get: (id: string) => services[id], provide: (id: string, value: unknown) => { services[id] = value; }, effect: (factory: () => () => unknown) => { cleanups.push(factory()); } };
  return { ctx: ctx as never, services, registered, sources, disposed, dispose: async () => { for (const cleanup of cleanups) await cleanup(); } };
}

describe("space-remote lifecycle", () => {
  it("mounts all declared services in an isolated local Harness with no reverse channel", async () => {
    const root = await createCordisRoot();
    const { services } = fakeContext();
    try {
      for (const name of inject) root.context.provide?.(name, services[name]);
      const tree = await mountIsolatedCordisTree({
        parent: root.context,
        sharedServices: inject,
        entries: [{
          id: "space-remote", config: {}, provides: manifest.contributions.services,
          injects: inject, module: { apply, inject },
        }],
      });
      try {
        expect(tree.getService("tools.space.visitors")).toHaveProperty("get");
        expect(tree.getService("context.source.space-remote")).toHaveProperty("create");
        expect(root.context.get?.("tools.space.visitors")).toBeUndefined();
      } finally { await tree.dispose(); }
    } finally { await root.dispose(); }
  });
  it("declares no static tool and the same injects as the code", () => {
    expect(manifest.pluginId).toBe("actspace.tool-space-remote");
    expect(manifest.contributions.tools).toEqual([]);
    for (const service of inject) expect(JSON.stringify(manifest)).toContain(service);
  });
  it("provides the declared empty executor map and inert source without a Host port", () => {
    const harness = fakeContext();
    apply(harness.ctx);
    expect(harness.services["tools.space.visitors"]).toHaveProperty("get");
    expect(harness.registered).toEqual([]); expect(harness.sources).toMatchObject([{ kind: "space-remote", roles: ["main"] }]);
    const source = harness.sources[0] as unknown as { create?: () => { get: (...args: never[]) => unknown; fields: readonly string[] } };
    if (source.create) expect(source.create().fields).toEqual([]);
  });
  it("provides four executors without registering duplicate tools, and releases them on dispose", async () => {
    const harness = fakeContext({ online: () => true, call: async () => null, snapshot: async () => ({}) });
    apply(harness.ctx);
    expect(harness.registered).toEqual([]);
    const map = harness.services["tools.space.visitors"] as Map<string, unknown>;
    for (const name of ["message_agents", "board_read", "board_update", "send_file"]) expect(map.get(name)).toHaveProperty("execute");
    expect(harness.sources).toMatchObject([{ kind: "space-remote" }]);
    expect(harness.sources[0]).not.toHaveProperty("roles");
    await harness.dispose();
    expect(map.get("message_agents")).toBeUndefined();
  });
});
