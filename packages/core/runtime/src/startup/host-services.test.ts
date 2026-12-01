import { describe, expect, it, vi } from "vitest";
import { createRuntimeHostServices } from "./host-services.js";

describe("Runtime Host service contract", () => {
  it("snapshots host capabilities and keeps extension services separate from domain services", () => {
    const capabilities = new Set(["filesystem.read", "credential"]);
    const capabilitySet = { ids: ["credential"], has: (id: string) => id === "credential", get: <T>(_id: string) => ({}) as T };
    const descriptor = { hostKind: "cli-run" as const, capabilityCeiling: ["filesystem.read" as const], runtimeContract: "actspace.runtime.v2" as const, invocationId: "test" };
    const services = createRuntimeHostServices({
      descriptor,
      dataRoot: "/tmp/data",
      workspaceRoot: "/tmp/workspace",
      toolEnvironment: { hostCapabilities: capabilities, capabilitySet },
      services: { "host.approval": { ready: true } },
    });

    capabilities.add("network");
    expect([...services.capabilityCeiling]).toEqual(["filesystem.read", "credential"]);
    expect(services.descriptor).toBe(descriptor);
    expect(services.services).toEqual({ "host.approval": { ready: true } });
  });
});


it("owns resources across plugin copies, isolates Hosts and finalizes once even on failure", async () => {
  const make = () => createRuntimeHostServices({
    descriptor: { hostKind: "cli-run", capabilityCeiling: [], runtimeContract: "actspace.runtime.v2", invocationId: "test" },
    dataRoot: "/tmp/data", workspaceRoot: "/tmp/workspace",
    toolEnvironment: { hostCapabilities: new Set(), capabilitySet: { ids: [], has: () => false, get: <T>() => ({}) as T } },
    services: { "actspace.host.process": { workspaceRoot: "/tmp/workspace", tmpRoot: "/tmp" } },
  });
  const host = make();
  const other = make();
  const owner = (value: ReturnType<typeof make>) => (value.services["actspace.host.process"] as { lifetime: import("@actspace/tool-runtime").HostResourceOwner }).lifetime;
  const dispose = vi.fn(async () => {});
  const failed = vi.fn(async () => { throw new Error("cleanup failed"); });
  const create = vi.fn(() => ({ value: {}, dispose }));
  const state = owner(host).use(Symbol.for("actspace.test.state"), create);
  expect(owner(host).use(Symbol.for("actspace.test.state"), create)).toBe(state);
  expect(create).toHaveBeenCalledTimes(1);
  expect(owner(other).use(Symbol.for("actspace.test.state"), create)).not.toBe(state);
  owner(host).use(Symbol.for("actspace.test.failed"), () => ({ value: {}, dispose: failed }));
  await expect(host.dispose()).rejects.toThrow("Host resource cleanup failed");
  expect(dispose).toHaveBeenCalledTimes(1);
  await host.dispose();
  expect(failed).toHaveBeenCalledTimes(1);
  expect(() => owner(host).use(Symbol.for("actspace.test.state"), create)).toThrow("closed");
  await other.dispose();
});
