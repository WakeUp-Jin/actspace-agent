import { expect, it } from "vitest";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { HostMethodRegistry } from "../rpc.js";
import { manifest } from "../manifest.js";
import { apply } from "../plugin.js";
it("declares Host application and stays dormant in embedded profiles", () => {
  expect(manifest.behaviors[0]?.entryId).toBe("host.application");
  const provided: string[] = [];
  apply({ get: () => undefined, provide: name => { provided.push(name); } });
  expect(provided).toEqual([]);
});

it("binds registrations to the lifetime of the global Host application", async () => {
  const root = await createCordisRoot();
  const registry = new HostMethodRegistry();
  const services = { "session.runtime": {}, "agent.runtime": {}, "actspace.host.remote": {}, "actspace.host.methods": registry };
  try {
    await root.mount("ports", () => {}, { services });
    await root.mount("application", ({ context }) => apply(context!), { inject: Object.keys(services) });
    expect(root.getService("host.application")).toBeDefined();
    const remove = registry.add("sessions.list", 1, async () => []);
    registry.ownMethods("sessions", remove);
    expect(registry.capabilities()).toEqual({ "sessions.list": 1 });
  } finally { await root.dispose(); }
  expect(registry.capabilities()).toEqual({});
});
