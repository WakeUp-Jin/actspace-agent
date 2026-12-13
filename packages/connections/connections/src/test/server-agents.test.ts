import { expect, it, vi } from "vitest";
import type { AgentRecord } from "@actspace/shared";
import { PeerDirectory } from "../peer-directory.js";
import { RemoteHandDirectory } from "../hand-directory.js";
import { RemoteHostRegistry, type Credentials } from "../registry.js";
import { PeerLinks } from "../peers.js";

it("publishes explicit instance models, never imports or substitutes a default", async () => {
  const credentials: Credentials = {
    readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: commit => commit(),
    get: async () => undefined, set: async () => {}, delete: async () => {},
  };
  const peers = new PeerLinks({ hostId: "a", add: () => () => {}, publish() {} }, credentials);
  const local: AgentRecord = { id:"agt_main", name:"Main", description:"", avatar:1, model:null,
    schemaVersion:1, scope:"global", origin:"builtin", createdAt:"now" };
  const model = { model:"two:two/b", thinking:null } as const;
  const list = vi.fn(async (): Promise<AgentRecord[]> => [local, { ...local, id:"agt_two", model },
    { ...local, server:{hostId:"peer"} }, { ...local, engine:"codex" }, { ...local, scope:{space:"space"} }]);
  const directory = new PeerDirectory(peers, () => ({
    list, observe: () => () => {}, syncServerAgents: async () => {},
  }));
  try {
    const items = await directory.watch({hostId:"h",pairingId:"pair",direction:"initiator"});
    expect(list).toHaveBeenCalledWith({scope:"published"});
    expect(items.map(item => item.model)).toEqual([null,model]);
  } finally { directory.dispose(); peers.dispose(); }
});

it("refreshes a cleared default on the existing connection", async () => {
  const credentials: Credentials = {
    readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: commit => commit(),
    get: async () => undefined, set: async () => {}, delete: async () => {},
  };
  const peers = new PeerLinks({ hostId: "a", add: () => () => {}, publish() {} }, credentials);
  const registry = new RemoteHostRegistry(credentials, "test", peers);
  const directory = new RemoteHandDirectory(peers);
  const events = vi.spyOn(registry, "subscribeEvents");
  vi.spyOn(registry, "list").mockReturnValue([{ id: "h", hostId: "h", name: "server",
    state: "connected", endpoint: { kind: "wss", url: "wss://127.0.0.1" } }]);
  const models = [{ id: "one/a", name: "a", provider: "one" }];
  const call = vi.spyOn(registry, "call").mockResolvedValueOnce({ role: "agent", models, defaultModel: "one/a", capabilities: {} })
    .mockResolvedValue({ role: "hand", models, capabilities: {} });
  try {
    directory.attach(registry);
    await Promise.resolve();
    expect(directory.describe("h")?.defaultModel).toBe("one/a");
    events.mock.calls[0][0]("h", { subscriptionId: "s", generation: 1, epoch: "e", sourceHostId: "h",
      sourceEpoch: "e", cursor: 1, value: { kind: "settingsChanged", payload: { revision: "2", changedNamespaces: ["models"] } } });
    await Promise.resolve();
    expect(call).toHaveBeenCalledTimes(2);
    expect(directory.describe("h")).toMatchObject({ role: "hand", models });
    expect(directory.describe("h")?.defaultModel).toBeUndefined();
  } finally { directory.dispose(); await registry.dispose(); peers.dispose(); }
});
