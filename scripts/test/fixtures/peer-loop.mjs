import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { HostAuth } from "../../../packages/host/agent-host/dist/auth.js";
import { HostGateway } from "../../../packages/host/agent-host/dist/server.js";
import { HostObservations } from "../../../packages/host/agent-host/dist/observation.js";
import { HostMethodRegistry, createHostRpc } from "../../../packages/host/agent-host/dist/rpc.js";
import { createConnections } from "../../../packages/connections/connections/dist/plugin.js";
import { ServiceSettings } from "../../../packages/settings/settings/dist/index.js";
import { formatConnectionCode } from "../../../packages/util/shared/dist/host-protocol/index.js";

export async function waitForPeer(predicate, reason) {
  for (let n = 0; n < 500; n++) {
    if (await predicate()) return;
    await pause(10);
  }
  throw new Error(`Peer loop timeout: ${reason}`);
}

// Only the application ports are supplied by the test. Pairing, settings, both
// transports, the plugin and the two independently scoped RPC servers are real.
export async function endpoint(base, roster, options = {}, listenPort = 0) {
  const root = join(base, "home");
  const desktop = join(base, "desktop");
  await Promise.all([mkdir(root, { recursive: true }), mkdir(desktop, { recursive: true })]);
  const auth = new HostAuth(join(root, "host-auth"));
  await auth.open();
  const { hostId } = auth;
  const settings = await ServiceSettings.open(root, async () => {});
  const observations = new HostObservations(randomUUID(), hostId);
  const registry = new HostMethodRegistry(observations, settings);
  registry.peerDevices = () => auth.list().flatMap(d => d.serviceHostId && !d.revoked
    ? [{ hostId: d.serviceHostId, pairingId: d.id, direction: "initiator" }] : []);
  const service = createConnections(registry, {
    settings, root, epoch: observations.epoch, appVersion: "test", services: () => ({ roster }),
  });
  const unsubscribe = auth.onRevoke(id => service.peers.remove(id));
  await service.open();
  const state = () => "ready";
  const rpc = createHostRpc({
    registry, observations, state, config: { dataRoot: root, providers: [], workspaces: [] },
    application: {}, approvals: { list: () => [] }, ...options,
  });
  registry.add("devices.revoke", 1, async p => { await auth.revoke(p.deviceId); return null; });
  const gateway = new HostGateway({
    auth, epoch: observations.epoch, port: listenPort, address: "127.0.0.1", state,
    capabilities: () => rpc.capabilities(), dispatch: (...args) => rpc.dispatch(...args),
  });
  // createHostRpc signals profileReady after all plugin methods are registered.
  const port = await gateway.listen();
  const user = { connectionId: randomUUID(), deviceId: "local-desktop", notify() {}, onClose() {}, afterReply(fn) { fn(); } };
  let closed = false;
  return {
    root, desktop, hostId, auth, registry, service, gateway, settings, port, rpc,
    restart: async () => {
      if (!closed) throw new Error("Close before restart");
      return endpoint(base, roster, options, port);
    },
    user: (method, params) => rpc.dispatch(method, params, user),
    async close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      await service.dispose();
      await gateway.close();
      rpc.dispose();
      observations.dispose();
      await settings.dispose();
    },
  };
}

// The data of every loop made in this test file, removed after the file's last test. `close` can't remove it: a test
// may close a loop and restart its endpoints on the same data.
const bases = [];
after(() => Promise.all(bases.map(base => rm(base, { recursive: true, force: true, maxRetries: 3 }))));

export async function loop({ rosterA, rosterB, optionsA, optionsB } = {}) {
  const base = await mkdtemp(join(process.env.ACTSPACE_HOME || tmpdir(), "peer-loop-"));
  bases.push(base);
  const a = await endpoint(join(base, "a"), rosterA, optionsA);
  let b;
  const close = async () => {
    await a.close();
    await b?.close();
  };
  try {
    b = await endpoint(join(base, "b"), rosterB, optionsB);
    const pair = async () => {
      const { id } = await a.user("hosts.addByCode", {
        expectedRevision: a.settings.revision,
        code: formatConnectionCode({ kind: "direct", host: "127.0.0.1", port: b.port, code: (await b.auth.createPairCode()).code }),
      });
      await waitForPeer(() => [a, b].every(s => s.service.peers.online().some(p => p.pairingId === id)), "connect");
      return id;
    };
    return { a, b, pairingId: await pair(), pair, close };
  } catch (error) {
    await close();
    throw error;
  }
}
