import { expect, it, vi } from "vitest";
import { RemoteHandDirectory } from "../hand-directory.js";
import { PeerLinks } from "../peers.js";
import { RemoteHostRegistry, type Credentials } from "../registry.js";

const credentials: Credentials = {
  readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: commit => commit(),
  get: async () => undefined, set: async () => {}, delete: async () => {},
};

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
  const original = { digest: "A", tools: [{ name: "base" }] };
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
    expect(directory.views()[0]?.tools.map(tool => tool.name)).toEqual(["base"]);
    send("h", { ...position, cursor: 6, value: { kind: "hand-tools-changed", digest: "A" } });
    expect(call).toHaveBeenCalledTimes(5);
  } finally { directory.dispose(); await registry.dispose(); peers.dispose(); }
});
