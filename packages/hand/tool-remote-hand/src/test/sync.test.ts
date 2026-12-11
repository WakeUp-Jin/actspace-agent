import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteHandSync, REMOTE_HAND_OFFLINE_REMOVE_MS } from "../sync.js";
import { FakePorts, FakeRuntime, server, tool } from "./fixtures.js";

describe("RemoteHandSync", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function start(ports = new FakePorts()) {
    const runtime = new FakeRuntime();
    const sync = new RemoteHandSync({ runtime: runtime as never, ports });
    sync.start();
    return { runtime, sync, ports };
  }

  it("registers one proxy tool per remote tool with the server's own schema, effects and concurrency", () => {
    const { runtime } = start();
    expect(runtime.names).toEqual(["ubuntu-dev__bash", "ubuntu-dev__read"]);
    const bash = runtime.tools.get("ubuntu-dev__bash")!;
    expect(bash.definition).toMatchObject({ pluginId: "actspace.tool-remote-hand", concurrency: "exclusive", effects: [{ capabilityId: "process", mode: "execute", resourceScope: null }] });
    expect(bash.definition.description).toMatch(/^Runs on server Ubuntu Dev \(linux x64\), workspace \/srv\/app/);
    expect(bash.executor.concurrencySafe).toBe(false);
    expect(runtime.tools.get("ubuntu-dev__read")!.executor.concurrencySafe).toBe(true);
  });

  it("does not register a tool whose proxy name is over 64 characters", () => {
    const long = "t".repeat(60);
    const { runtime } = start(new FakePorts([server({ tools: [tool("read"), tool(long)] })]));
    expect(runtime.names).toEqual(["ubuntu-dev__read"]);
  });

  it("keeps the tools through a short outage, removes them after 60 seconds offline, and adds them back on reconnect", async () => {
    const { runtime, ports } = start();
    ports.patch("host-1", { online: false });
    await vi.advanceTimersByTimeAsync(REMOTE_HAND_OFFLINE_REMOVE_MS - 1);
    expect(runtime.names).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.names).toEqual([]);
    ports.patch("host-1", { online: true });
    expect(runtime.names).toEqual(["ubuntu-dev__bash", "ubuntu-dev__read"]);
  });

  it("cancels the removal when the server reconnects inside the 60 seconds", async () => {
    const { runtime, ports } = start();
    ports.patch("host-1", { online: false });
    await vi.advanceTimersByTimeAsync(30_000);
    ports.patch("host-1", { online: true });
    await vi.advanceTimersByTimeAsync(REMOTE_HAND_OFFLINE_REMOVE_MS);
    expect(runtime.names).toHaveLength(2);
  });

  it("refreshes when the tool list changes: adds, replaces and removes only what differs", () => {
    const { runtime, ports } = start();
    const readBefore = runtime.tools.get("ubuntu-dev__read");
    ports.patch("host-1", { digest: "d2", tools: [tool("read"), tool("grep"), tool("bash", { concurrency: "exclusive", description: "new bash text", effects: [{ capabilityId: "process", mode: "execute", resourceScope: null }] })] });
    expect(runtime.names).toEqual(["ubuntu-dev__bash", "ubuntu-dev__grep", "ubuntu-dev__read"]);
    expect(runtime.tools.get("ubuntu-dev__read")).toBe(readBefore);
    expect(runtime.tools.get("ubuntu-dev__bash")!.definition.description).toContain("new bash text");
    ports.patch("host-1", { digest: "d3", tools: [tool("grep")] });
    expect(runtime.names).toEqual(["ubuntu-dev__grep"]);
  });

  it("removes the tools at once when the server is switched off or its connection is removed", () => {
    const { runtime, ports } = start();
    ports.patch("host-1", { enabled: false });
    expect(runtime.names).toEqual([]);
    ports.patch("host-1", { enabled: true });
    expect(runtime.names).toHaveLength(2);
    ports.set([]);
    expect(runtime.names).toEqual([]);
  });

  it("registers tools for several servers under their own prefixes", () => {
    const { runtime } = start(new FakePorts([server(), server({ serverId: "host-2", serverName: "Build", prefix: "build", tools: [tool("read")] })]));
    expect(runtime.names).toEqual(["build__read", "ubuntu-dev__bash", "ubuntu-dev__read"]);
  });

  it("does not register tools of a server that was never online", async () => {
    const { runtime } = start(new FakePorts([server({ online: false })]));
    expect(runtime.names).toEqual([]);
  });

  it("dispose removes everything and stops listening", async () => {
    const { runtime, sync, ports } = start();
    await sync.dispose();
    expect(runtime.names).toEqual([]);
    expect(ports.listeners.size).toBe(0);
  });
  describe("per-session visibility (server Agent design 12)", () => {
    const name = "ubuntu-dev__read";

    it("an ordinary session sees the servers whose switch is on, as before", () => {
      const { sync, ports } = start();
      expect(sync.visibleTo({ kind: "ordinary" }, name)).toBe(true);
      ports.patch("host-1", { enabled: false });
      expect(sync.visibleTo({ kind: "ordinary" }, name)).toBe(false);
    });

    it("a Space coordinator sees the hand-mode members of its Space, with the switch off, and ordinary sessions still do not", () => {
      const { runtime, sync, ports } = start(new FakePorts([server({ enabled: false, handSpaces: ["spc_a"] })]));
      expect(runtime.names).toEqual(["ubuntu-dev__bash", "ubuntu-dev__read"]);
      expect(sync.visibleTo({ kind: "coordinator", spaceId: "spc_a" }, name)).toBe(true);
      expect(sync.visibleTo({ kind: "coordinator", spaceId: "spc_b" }, name)).toBe(false);
      expect(sync.visibleTo({ kind: "ordinary" }, name)).toBe(false);
      ports.patch("host-1", { handSpaces: [] });
      expect(runtime.names).toEqual([]);
    });

    it("a coordinator does not get a server whose switch is on but which is not a hand member of its Space", () => {
      const { sync } = start();
      expect(sync.visibleTo({ kind: "coordinator", spaceId: "spc_a" }, name)).toBe(false);
    });

    it("Workers and server-member copies see none, and a change in membership is announced", () => {
      const { sync, ports } = start(new FakePorts([server({ handSpaces: ["spc_a"] })]));
      expect(sync.visibleTo({ kind: "none" }, name)).toBe(false);
      let announced = 0;
      const stop = sync.subscribe(() => { announced += 1; });
      ports.patch("host-1", { handSpaces: [] });
      expect(announced).toBe(1);
      stop();
    });
  });
});
