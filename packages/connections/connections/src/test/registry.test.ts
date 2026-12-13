import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_LIMITS, HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import type { Registry } from "@actspace/host-methods";
import { releaseWatch } from "../forward-ownership.js";
import { createConnections } from "../plugin.js";

const versions: string[] = [];
const routes: (true | undefined)[] = [];
let releasable = true, observations = 0, pairs = 0;
vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    WebSocket: class extends EventEmitter {
      readyState = 1;
      constructor() {
        super();
        queueMicrotask(() => this.emit("open"));
      }
      addEventListener = this.on;
      removeEventListener = this.off;
      send(raw: string) {
        const { id, method, params, forwarded } = JSON.parse(raw);
        if (method === "host.hello") {
          expect(params.serviceHostId).toBe("mac");
          expect(params.capabilities["peer.request"]).toBe(1);
          versions.push(params.programVersion);
        }
        if (method === "host.observe") { observations++; routes.push(forwarded); }
        if (method === "auth.pair") pairs++;
        const replies: Record<string, unknown> = {
          "host.hello": {
            protocol: HOST_PROTOCOL, hostId: "server", epoch: "e", programVersion: "9.1",
            capabilities: { "auth.pair": 1, "auth.resume": 1, "host.observe": 1,
              ...(releasable ? {"host.unobserve":1} : {}), "host.describe": 1 },
            state: "ready", limits: HOST_LIMITS,
          },
          "auth.pair": { hostId: "server", deviceId: "device", token: "fixture" },
          "auth.resume": { hostId: "server", deviceId: "device" },
          "host.observe": {
            sourceHostId: "server", sourceEpoch: "e", epoch: "e", subscriptionId: "s", generation: observations, cursor: 0,
          },
          "host.describe": { hostName: "example", capabilities: { hand: false } },
        };
        const data = JSON.stringify({ jsonrpc: "2.0", id, result: replies[method] });
        queueMicrotask(() => this.emit("message", { data }));
        if (method === "host.observe") queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          jsonrpc:"2.0",method:"host.event",params:{...replies["host.observe"],cursor:1,value:{kind:"hand-tools-changed",digest:"z"}},
        }) }));
      }
      close() { this.readyState = 3; }
      terminate() { this.close(); }
    },
  };
});

it("uses the injected program version for both hellos and resume, and publishes remote state only after commit", async () => {
  const handlers = new Map<string, Parameters<Registry["add"]>[2]>();
  const committed: (() => void)[] = [];
  let revision = 0, active = false, fail = true;
  const writes: string[] = [];
  function record(action: string) {
    expect(active).toBe(true);
    writes.push(action);
  }
  const registry: Registry = {
    hostId: "mac",
    add(method, _version, handler) {
      handlers.set(method, handler);
      return () => handlers.delete(method);
    },
    publish: vi.fn(),
    async commitDomain(expected, write) {
      if (expected !== String(revision)) throw Error("conflict");
      active = true;
      try {
        const value = await write();
        if (fail) throw Error("disk");
        revision++;
        for (const publish of committed) publish();
        return value;
      } finally {
        active = false;
        committed.length = 0;
      }
    },
  };
  const root = await mkdtemp(join(tmpdir(), "registry-"));
  const service = createConnections(registry, {
    root, epoch: "entry", appVersion: "5.7.3",
    settings: {
      port: () => ({
        readConfig: vi.fn(), get: async () => "fixture",
        writeConfig: async key => record(key),
        afterCommit: fn => committed.push(fn),
        set: async () => record("add"), delete: async () => record("delete"),
      }),
      read: vi.fn(), commit: vi.fn(), revision: "0", current: { models: { connections: {} } },
    },
  });
  const call = (method: string, params: Record<string, unknown>) => handlers.get(method)!({
    ...params, expectedRevision: String(revision),
  }, { connectionId: "c", deviceId: "d", afterReply: vi.fn(), onClose: vi.fn() });
  const add = () => call("hosts.addByCode", { code: "actspace://127.0.0.1:4317/K7QD-M2XP", requestId: "p" });
  try {
    await service.open();
    await expect(add()).rejects.toThrow("disk");
    expect(versions).toEqual(["5.7.3", "5.7.3"]);
    expect(writes).toEqual(["add", "connections"]);
    expect(service.remote.list()).toEqual([]);
    expect(revision).toBe(0);
    fail = false;
    await add();
    const connectionId = service.remote.list()[0]!.id;
    const initialLink = service.remote.generation("server");
    await service.remote.reconnect(connectionId);
    expect(versions).toEqual(Array(5).fill("5.7.3"));
    const scope = Symbol("view"), scopes = new Set([scope]), events: number[] = [];
    const off = service.remote.subscribeEvents((_host,event)=>events.push(event.cursor),scopes);
    await service.remote.call("server","host.observe",{});
    await service.remote.call("server","host.observe",{},scope,true);
    expect(routes.slice(-2)).toEqual([undefined, true]);
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(events).toEqual([1]);
    scopes.delete(scope);
    await service.remote.call("server","host.observe",{},scope);
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(events).toEqual([1]);
    off();
    vi.useFakeTimers();
    const generation = service.remote.generation("server");
    const send = vi.spyOn(service.remote, "call");
    try {
      for (const method of ["host.unobserve","sessions.unobserve"] as const) {
        send.mockClear().mockImplementationOnce(()=>{throw Error("sync");}).mockResolvedValueOnce(null);
        const params = {subscriptionId:"owned"};
        await expect(releaseWatch(() => generation === service.remote.generation("server"), () => service.remote.call("server", method, params))).rejects.toThrow("sync");
        await vi.advanceTimersByTimeAsync(650);
        expect(send.mock.calls).toEqual([["server",method,params],["server",method,params]]);
      }
    } finally { send.mockRestore(); vi.useRealTimers(); }
    fail = true;
    const hand = () => call("hosts.setHandEnabled", { connectionId, enabled: true });
    await expect(hand()).rejects.toThrow("disk");
    expect(service.remote.handPrefs()[0]!.handEnabled).toBeUndefined();
    expect(revision).toBe(1);
    fail = false;
    await hand();
    expect(service.remote.handPrefs()[0]!.handEnabled).toBe(true);
    fail = true;
    await expect(call("hosts.remove", { connectionId })).rejects.toThrow("disk");
    expect(service.remote.list()).toHaveLength(1);
    fail = false;
    await call("hosts.remove", { connectionId });
    expect(writes.slice(-2)).toEqual(["delete", "connections"]);
    expect(service.remote.list()).toEqual([]);
    expect(revision).toBe(3);
    const before=observations, used=pairs;
    releasable=false;
    await expect(add()).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
    expect(observations).toBe(before);
    expect(pairs).toBe(used);
    expect(service.remote.list()).toEqual([]);
    releasable=true;
    await add();
    expect(service.remote.generation("server")).not.toBe(initialLink);
  } finally {
    releasable=true;
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
