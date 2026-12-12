import { expect, it, vi } from "vitest";
import type { HostDescribeResult } from "@actspace/shared/host-protocol";
import { serverModelRef } from "../server-agents.js";
import { RemoteHandDirectory } from "../hand-directory.js";
import { RemoteHostRegistry, type Credentials } from "../registry.js";
import { PeerLinks } from "../peers.js";

it("never promotes the first available model to a remote default", () => {
  const description: HostDescribeResult = {
    state: "ready", role: "agent", workspaces: [], hostName: "fixture", platform: { os: "linux", arch: "x64" },
    models: [{ id: "one/a", provider: "one", name: "a" }, { id: "two/b", provider: "two", name: "b" }],
    capabilities: { terminal: false, gitReview: false, browser: false },
  };
  expect(serverModelRef(description)).toBeNull();
  expect(serverModelRef({ ...description, defaultModel: "deleted" })).toBeNull();
  expect(serverModelRef({ ...description, defaultModel: "two/b" })).toEqual({ model: "two:two/b", thinking: null });
});

it("refreshes a cleared default on the existing connection", async () => {
  const credentials: Credentials = {
    readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: commit => commit(),
    get: async () => undefined, set: async () => {}, delete: async () => {},
  };
  const peers = new PeerLinks({ hostId: "a", add: () => () => {}, publish() {} }, credentials);
  const registry = new RemoteHostRegistry(credentials, "test", peers);
  const directory = new RemoteHandDirectory();
  const events = vi.spyOn(registry, "subscribeEvents");
  vi.spyOn(registry, "list").mockReturnValue([{ id: "h", hostId: "h", name: "server",
    state: "connected", endpoint: { kind: "wss", url: "wss://127.0.0.1" } }]);
  const models = [{ id: "one/a", name: "a", provider: "one" }];
  const call = vi.spyOn(registry, "call").mockResolvedValueOnce({ role: "agent", models, defaultModel: "one/a", capabilities: {} })
    .mockResolvedValue({ role: "hand", models, capabilities: {} });
  try {
    directory.attach(registry);
    await Promise.resolve();
    expect(serverModelRef(directory.describe("h")!)?.model).toBe("one:one/a");
    events.mock.calls[0][0]("h", { subscriptionId: "s", generation: 1, epoch: "e", sourceHostId: "h",
      sourceEpoch: "e", cursor: 1, value: { kind: "settingsChanged", payload: { revision: "2", changedNamespaces: ["models"] } } });
    await Promise.resolve();
    expect(call).toHaveBeenCalledTimes(2);
    expect(directory.describe("h")).toMatchObject({ role: "hand", models });
    expect(serverModelRef(directory.describe("h")!)).toBeNull();
  } finally { directory.dispose(); await registry.dispose(); peers.dispose(); }
});
