import { expect, it, vi } from "vitest";
import { HostError } from "@actspace/shared/host-protocol";
import { RemoteHandDirectory } from "../hand-directory.js";
import { PeerLinks } from "../peers.js";
import { RemoteHostRegistry, type Credentials } from "../registry.js";

const credentials: Credentials = {
  readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: commit => commit(),
  get: async () => undefined, set: async () => {}, delete: async () => {},
};

it.each(["recover", "disconnect", "dispose", "notify", "forbidden"])("backs off after the last reverse read fails (%s)", async mode => {
  vi.useFakeTimers();
  const peers = new PeerLinks({ hostId: "a", add: () => () => {}, publish() {} }, credentials);
  const registry = new RemoteHostRegistry(credentials, "test", peers);
  const directory = new RemoteHandDirectory(peers);
  const old = Promise.withResolvers<unknown>();
  const catalog = { hostName: "b", platform: { os: "linux", arch: "x64" }, digest: "final", tools: [{ name: "base" }] };
  const send = vi.fn().mockResolvedValueOnce({ ...catalog, digest: "initial" }).mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(mode === "forbidden" ? new HostError("FORBIDDEN", "sharing disabled") : new Error("lost"))
    .mockResolvedValue(catalog);
  const notify = () => peers.receive("p", "wire", { method: "hand.changed", params: {} });
  try {
    directory.attach(registry);
    peers.connect({ hostId: "b", pairingId: "p", direction: "initiator" }, "wire", send);
    await vi.advanceTimersByTimeAsync(0);
    expect(directory.servers()[0]?.digest).toBe("initial");
    await notify(); await notify();
    old.resolve({ ...catalog, digest: "obsolete" });
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(3);
    expect(directory.servers()[0]).toMatchObject({ sharing: false, tools: [] });
    if (mode === "recover") {
      send.mockRejectedValueOnce(new HostError("MAINTENANCE", "retry", true));
      await vi.advanceTimersByTimeAsync(999);
      expect(send).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(2000);
      expect(send).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(directory.servers()[0]?.digest).toBe("final");
    } else if (mode === "disconnect") peers.disconnect("p", "wire");
    else if (mode === "dispose") directory.dispose();
    else if (mode === "notify") {
      await notify();
      await vi.advanceTimersByTimeAsync(0);
      expect(directory.servers()[0]?.digest).toBe("final");
    }
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60000);
    expect(send).toHaveBeenCalledTimes(mode === "recover" ? 5 : mode === "notify" ? 4 : 3);
  } finally {
    directory.dispose(); await registry.dispose(); peers.dispose(); vi.useRealTimers();
  }
});

it.each(["success", "failure"])("coalesces notifications during the first reverse read (%s)", async outcome => {
  const methods = { hostId: "a", add: () => () => {}, publish() {} };
  const original = { hostName: "b", platform: { os: "darwin", arch: "arm64" }, digest: "A", tools: [{ name: "base" }] };
  const stale = Promise.withResolvers<unknown>();
  const dispatch = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue(original);
  const lender = new PeerLinks({ ...methods, hostId: "b", peerHand: { connected() {}, dispatch } }, {
    ...credentials, readConfig: async () => ({ p: { calls: false, tools: true, permissionCeiling: "default" } }),
  });
  const borrower = new PeerLinks(methods, credentials);
  const registry = new RemoteHostRegistry(credentials, "test", borrower);
  const directory = new RemoteHandDirectory(borrower);
  const observed: string[] = [];
  directory.subscribe(() => {
    for (const server of directory.servers()) observed.push(server.digest);
  });
  const notify = vi.fn(request => borrower.receive("p", "wire", request));
  try {
    await lender.open();
    directory.attach(registry);
    lender.connect({ hostId: "a", pairingId: "p", direction: "acceptor" }, "wire", notify);
    borrower.connect({ hostId: "b", pairingId: "p", direction: "initiator" }, "wire", request => lender.receive("p", "wire", request));
    expect(dispatch).toHaveBeenCalledOnce();
    for (let i = 0; i < 17; i++) lender.toolsChanged();
    expect(notify).toHaveBeenCalledTimes(17);
    expect(notify).toHaveBeenCalledWith({ method: "hand.changed", params: {} });
    expect(dispatch).toHaveBeenCalledOnce();
    const expected = { serverName: "b", digest: "A", tools: original.tools };
    if (outcome === "success") stale.resolve({ ...original, digest: "B", tools: [{ name: "removed" }] });
    else stale.reject(new Error("first response lost"));
    await vi.waitFor(() => expect(directory.ports().list()[0]).toMatchObject(expected));
    expect(observed).not.toContain("B");
    expect(directory.servers()[0]).toMatchObject(expected);
    expect(dispatch).toHaveBeenCalledTimes(2);
  } finally {
    stale.resolve(original);
    directory.dispose(); await registry.dispose(); borrower.dispose(); lender.dispose();
  }
});

it.each(["success", "failure"])("rechecks after a same-digest notification during a slow read (%s)", async outcome => {
  const peers = new PeerLinks({ hostId: "a", add: () => () => {}, publish() {} }, credentials);
  const registry = new RemoteHostRegistry(credentials, "test", peers);
  const directory = new RemoteHandDirectory(peers);
  const events = vi.spyOn(registry, "subscribeEvents");
  vi.spyOn(registry, "list").mockReturnValue([{ id: "p", hostId: "h", name: "server",
    state: "connected", endpoint: { kind: "wss", url: "wss://127.0.0.1" } }]);
  vi.spyOn(registry, "handPrefs").mockReturnValue([{ id: "p", hostId: "h", handEnabled: true }]);
  const original = { digest: "A", tools: [
    { name: "web", modes: ["chat"] }, { name: "web_fetch", modes: ["agent"] }, { name: "remote_hand", modes: ["agent"] },
  ] };
  const stale = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const describe = { role: "hand", models: [], capabilities: { hand: true } };
  const call = vi.spyOn(registry, "call").mockResolvedValueOnce(describe).mockResolvedValueOnce(original)
    .mockResolvedValueOnce(describe).mockImplementationOnce(() => { started.resolve(); return stale.promise; })
    .mockResolvedValue(original);
  try {
    directory.attach(registry);
    await vi.waitFor(() => expect(directory.servers()[0]?.digest).toBe("A"));
    const send = events.mock.calls[0]![0];
    const position = { subscriptionId: "s", generation: 1, epoch: "e", sourceHostId: "h", sourceEpoch: "e" };
    send("h", { ...position, cursor: 1, value: { kind: "settingsChanged", payload: { revision: "2", changedNamespaces: ["models"] } } });
    await started.promise;
    for (let cursor = 2; cursor <= 5; cursor++) {
      send("h", { ...position, cursor, value: { kind: "hand-tools-changed", digest: "A" } });
    }
    if (outcome === "success") stale.resolve({ digest: "B", tools: [{ name: "removed" }] });
    else stale.reject(new Error("interrupted"));
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(5), { timeout: 500 });
    expect(call).toHaveBeenLastCalledWith("h", "hand.tools", {});
    expect(directory.ports().list()[0]).toMatchObject(original);
    expect(directory.views()[0]?.tools.map(tool => tool.name)).toEqual(["web_fetch"]);
    send("h", { ...position, cursor: 6, value: { kind: "hand-tools-changed", digest: "A" } });
    expect(call).toHaveBeenCalledTimes(5);
  } finally { directory.dispose(); await registry.dispose(); peers.dispose(); }
});
