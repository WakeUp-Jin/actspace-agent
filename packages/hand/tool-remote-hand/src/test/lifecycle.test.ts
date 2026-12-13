import { describe, expect, it, vi } from "vitest";
import { apply, REMOTE_HAND_HOST_PORT_ID, type RemoteHandService } from "../plugin.js";
import { manifest } from "../manifest.js";
import type { HostPort } from "../types.js";
import { FakePorts, FakeRuntime, server, tool } from "./fixtures.js";

function fakeContext(runtime: FakeRuntime, host?: HostPort) {
  const provided = new Map<string, unknown>();
  let cleanup: (() => Promise<void>) | undefined;
  const ctx = {
    get: (id: string) => id === "tools.runtime" ? runtime : id === REMOTE_HAND_HOST_PORT_ID ? host : undefined,
    provide: (id: string, value: unknown) => { provided.set(id, value); },
    effect: (factory: () => () => Promise<void>) => { cleanup = factory(); },
  };
  return { ctx: ctx as never, service: () => provided.get("tools.remote-hand") as RemoteHandService, dispose: () => cleanup?.() };
}

describe("remote-hand lifecycle", () => {
  it("is optional on the Host port and declares exactly one static tool", () => {
    expect(manifest.pluginId).toBe("actspace.tool-remote-hand");
    expect(JSON.stringify(manifest)).toContain(REMOTE_HAND_HOST_PORT_ID);
    expect(manifest.contributions.tools).toEqual(["remote_hand"]);
  });

  it("registers nothing and reports unavailable without the Host port", async () => {
    const runtime = new FakeRuntime();
    const harness = fakeContext(runtime);
    await apply(harness.ctx);
    expect(harness.service().available).toBe(false);
    expect(harness.service().visibleTo({ kind: "ordinary" })).toBe(false);
    expect(runtime.names).toEqual([]);
  });

  it("reports unavailable when the Host port says the Host cannot reach servers", async () => {
    const runtime = new FakeRuntime();
    const createPorts = vi.fn(() => new FakePorts());
    const harness = fakeContext(runtime, { createPorts, available: () => false });
    await apply(harness.ctx);
    expect(harness.service().available).toBe(false);
    expect(createPorts).not.toHaveBeenCalled();
  });

  it("registers one tool and removes it before disposing its port", async () => {
    const runtime = new FakeRuntime();
    const ports = new FakePorts([server({ tools: [tool("read"), tool("bash")] })]);
    const portDispose = vi.fn(async () => undefined);
    const harness = fakeContext(runtime, { createPorts: () => Object.assign(ports, { dispose: portDispose }), available: () => true });
    await apply(harness.ctx);
    expect(harness.service().available).toBe(true);
    expect(runtime.names).toEqual(["remote_hand"]);
    expect(harness.service().visibleTo({ kind: "none" })).toBe(false);
    expect(harness.service().visibleTo({ kind: "ordinary" })).toBe(true);
    expect(harness.service().visibleTo({ kind: "coordinator", spaceId: "space" })).toBe(true);
    await harness.dispose();
    expect(runtime.names).toEqual([]);
    expect(portDispose).toHaveBeenCalledOnce();
    expect(ports.listeners.size).toBe(0);
  });

  it("aggregates a port dispose failure", async () => {
    const runtime = new FakeRuntime();
    const harness = fakeContext(runtime, { createPorts: () => Object.assign(new FakePorts(), { dispose: async () => { throw new Error("boom"); } }), available: () => true });
    await apply(harness.ctx);
    await expect(harness.dispose()).rejects.toThrow();
  });
});
