// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { HostConnection, HostEvent } from "@actspace/shared/host-protocol";
import { RemoteHandDirectory } from "../remote-hosts/hand-directory";
import type { RemoteHostRegistry } from "../remote-hosts/registry";

const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object" }, effects: [], concurrency: "read-only", modes: ["default"] });

/** A registry stand-in with just the surface the directory reads. */
function fixture(options: { role?: "hand" | "agent"; hand?: boolean; handEnabled?: boolean; setModel?: boolean } = {}) {
  const role = options.role ?? "hand";
  let connections: HostConnection[] = [{ id: "c1", hostId: "h1", name: "Ubuntu Dev", endpoint: { kind: "wss", url: "ws://10.0.0.5:4317/rpc" }, state: "connected" }];
  let tools = [tool("read_file"), tool("bash"), tool("x".repeat(70))];
  let digest = "d1";
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(hostId: string, event: HostEvent) => void>();
  const call = vi.fn(async (_hostId: string, method: string) => {
    if (method === "host.describe") return { hostName: "Ubuntu Dev", role, platform: { os: "linux", arch: "x64" }, capabilities: { hand: options.hand ?? role === "hand", ...(options.setModel ? { setModel: true } : {}) }, models: role === "agent" ? [{ name: "claude" }] : [] };
    if (method === "hand.tools") return { digest, workspaceRoot: "/srv/work", sandbox: "enforced", tools };
    throw new Error(`unexpected ${method}`);
  });
  const registry = {
    list: () => connections,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    subscribeEvents: (fn: (hostId: string, event: HostEvent) => void) => { eventListeners.add(fn); return () => { eventListeners.delete(fn); }; },
    handPrefs: () => [{ id: "c1", hostId: "h1", prefix: "ubuntu-dev", handEnabled: options.handEnabled }],
    call,
  } as unknown as RemoteHostRegistry;
  const change = (next: Partial<HostConnection>) => { connections = [{ ...connections[0], ...next }]; for (const fn of [...listeners]) fn(); };
  const emit = (value: unknown) => { for (const fn of [...eventListeners]) fn("h1", { value } as HostEvent); };
  return { registry, call, change, emit, setTools: (next: ReturnType<typeof tool>[], nextDigest: string) => { tools = next; digest = nextDigest; } };
}
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

it("hands out an empty port before the registry exists, then fills it once attached", async () => {
  const directory = new RemoteHandDirectory();
  const ports = directory.ports();
  expect(ports.list()).toEqual([]);
  await expect(ports.call("h1", "hand.tools", {})).rejects.toThrow("offline");
  const f = fixture();
  directory.attach(f.registry);
  await settle();
  expect(ports.list()).toHaveLength(1);
  expect(await ports.call("h1", "hand.tools", {})).toMatchObject({ digest: "d1" });
});

it("loads host.describe and hand.tools on connect and shows the server as a hand that is on by default", async () => {
  const directory = new RemoteHandDirectory();
  const f = fixture();
  directory.attach(f.registry);
  await settle();
  const [server] = directory.servers();
  expect(server).toMatchObject({ serverId: "h1", serverName: "Ubuntu Dev", prefix: "ubuntu-dev", online: true, enabled: true, workspaceRoot: "/srv/work", sandbox: "enforced", digest: "d1" });
  expect(server!.tools.map(item => item.name)).toEqual(["read_file", "bash", "x".repeat(70)]);
  const [view] = directory.views();
  expect(view).toMatchObject({ connectionId: "c1", role: "hand", hand: true, enabled: true, toolsState: "ready", sandbox: "enforced" });
  expect(view!.tools.map(item => item.status)).toEqual(["ok", "ok", "too-long"]);
});

it("keeps a full Agent off by default as a hand, and lets the user's switch override the default either way", async () => {
  const agent = new RemoteHandDirectory();
  agent.attach(fixture({ role: "agent", hand: true }).registry);
  await settle();
  expect(agent.views()[0]).toMatchObject({ role: "agent", hand: true, enabled: false, modelCount: 1, firstModel: "claude" });
  const on = new RemoteHandDirectory();
  on.attach(fixture({ role: "agent", hand: true, handEnabled: true }).registry);
  await settle();
  expect(on.servers()[0]!.enabled).toBe(true);
  const off = new RemoteHandDirectory();
  off.attach(fixture({ role: "hand", handEnabled: false }).registry);
  await settle();
  expect(off.views()[0]).toMatchObject({ hand: true, enabled: false });
});

it("lists a server that does not answer hand.* without tools and keeps it out of the Host port", async () => {
  const directory = new RemoteHandDirectory();
  const f = fixture({ role: "agent", hand: false });
  directory.attach(f.registry);
  await settle();
  expect(directory.servers()).toEqual([]);
  expect(directory.views()[0]).toMatchObject({ hand: false, enabled: false, toolsState: "none", tools: [] });
  expect(f.call).not.toHaveBeenCalledWith("h1", "hand.tools", {});
});

it("re-reads hand.tools on hand-tools-changed with a new digest and ignores the same digest", async () => {
  const directory = new RemoteHandDirectory();
  const f = fixture();
  directory.attach(f.registry);
  await settle();
  const notified = vi.fn();
  directory.subscribe(notified);
  f.emit({ kind: "hand-tools-changed", digest: "d1" });
  f.emit({ kind: "something-else", digest: "d9" });
  await settle();
  expect(f.call.mock.calls.filter(([, method]) => method === "hand.tools")).toHaveLength(1);
  f.setTools([tool("bash")], "d2");
  f.emit({ kind: "hand-tools-changed", digest: "d2" });
  await settle();
  expect(directory.servers()[0]!.tools.map(item => item.name)).toEqual(["bash"]);
  expect(directory.servers()[0]!.digest).toBe("d2");
  expect(notified).toHaveBeenCalled();
});

it("marks the server offline on disconnect and reloads the tool list when it reconnects", async () => {
  const directory = new RemoteHandDirectory();
  const f = fixture();
  directory.attach(f.registry);
  await settle();
  f.change({ state: "disconnected" });
  expect(directory.servers()[0]).toMatchObject({ online: false });
  expect(directory.servers()[0]!.tools).toHaveLength(3);
  f.setTools([tool("bash")], "d2");
  f.change({ state: "connected" });
  await settle();
  expect(directory.servers()[0]).toMatchObject({ online: true, digest: "d2" });
  expect(f.call.mock.calls.filter(([, method]) => method === "host.describe")).toHaveLength(2);
});

it("drops a removed connection and stops notifying after dispose", async () => {
  const directory = new RemoteHandDirectory();
  const f = fixture();
  directory.attach(f.registry);
  await settle();
  const notified = vi.fn();
  directory.subscribe(notified);
  directory.dispose();
  f.change({ state: "disconnected" });
  expect(notified).not.toHaveBeenCalled();
  expect(directory.servers()).toEqual([]);
  expect(directory.views()).toEqual([]);
});

it("shows whether the server can take a model from the desktop (capabilities.setModel) and counts each describe re-read", async () => {
  const old = new RemoteHandDirectory();
  const oldFixture = fixture();
  old.attach(oldFixture.registry);
  await settle();
  expect(old.views()[0]).toMatchObject({ canSetModel: false });
  expect(old.describedCount("h1")).toBe(1);

  const directory = new RemoteHandDirectory();
  const f = fixture({ setModel: true });
  directory.attach(f.registry);
  await settle();
  expect(directory.views()[0]).toMatchObject({ canSetModel: true });
  f.change({ state: "disconnected" });
  f.change({ state: "connected" });
  await settle();
  expect(directory.describedCount("h1")).toBe(2);
  expect(directory.describedCount("nope")).toBe(0);
});
