import { provideService, requireService, serviceKey, type CordisContext } from "@actspace/cordis-adapter";
import { METHODS, bindModelRoute, install, type Registry } from "@actspace/host-methods";
import { HostError, type HostResult, type ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import { Forwarding } from "./forward.js";
import { RemoteHandDirectory } from "./hand-directory.js";
import { applyModel, buildHostModelSources, settingsSources } from "./model-sources.js";
import { RemoteHostRegistry, type Credentials } from "./registry.js";
import {
  ServerAgents,
  REMOTE_SERVER_PORT_ID,
  SPACE_SERVER_PORT_ID,
  type ServerAgentServices,
} from "./server-agents.js";
import { listSshHosts } from "./ssh-config.js";
export type { ServerAgentServices } from "./server-agents.js";

export interface ConnectionOptions {
  root: string;
  epoch: string;
  appVersion: string;
  settings: {
    readonly current: Readonly<ServiceSettingsV4>;
    readonly revision: string;
    port(purpose: "remote"): Credentials;
    read(purpose: "connection", id: string): string | undefined;
    commit(
      expected: string,
      namespaces: [],
      change: () => void,
      secrets?: Record<string, string | null>,
    ): Promise<unknown>;
  };
  models?(): HostResult<"modelConnections.list">;
  services?(): ServerAgentServices;
}
export function createConnections(methods: Registry, options: ConnectionOptions) {
  const settings = options.settings;
  const remote = new RemoteHostRegistry(settings.port("remote"), options.appVersion);
  const hands = new RemoteHandDirectory();
  const agents = new ServerAgents({ services: options.services ?? (() => ({})) });
  const forwarding = new Forwarding(remote, methods, options.epoch);
  hands.attach(remote);
  agents.attach(remote, hands);
  hands.setHandSpaces((id) => agents.handSpacesOf(id));
  const owners = new Map<string, string>();
  const listeners = [
    ...(methods.onProfileReady ? [methods.onProfileReady(() => agents.profileReady())] : []),
    remote.subscribe(() => methods.publish({ kind: "hostsChanged", payload: remote.list() })),
    remote.subscribePairing((payload) => {
      const owner = owners.get(payload.requestId);
      if (owner) methods.publish({ kind: "hostPairingProgress", payload }, owner);
    }),
    hands.subscribe(() => methods.publish({ kind: "hostHandsChanged", payload: hands.views() })),
  ];
  const remove = install(methods, (on) => {
    on("hosts.list", {}, () => remote.list());
    on("hosts.handList", {}, () => hands.views());
    on("hosts.sshHosts", {}, () => listSshHosts());
    on("hosts.modelSources", {}, () =>
      options.models
        ? buildHostModelSources(options.models(), (id) => settings.current.models.connections[id]?.providerId)
        : settingsSources(settings),
    );
    on("hosts.cancelPairing", { requestId: "s" }, async (p, c) => {
      if (owners.get(p.requestId) !== c.connectionId) throw new HostError("FORBIDDEN", "Unknown pairing");
      await remote.cancelPairing(p.requestId);
      return null;
    });
    on("hosts.addByCode", { code: "s", "requestId?": "s", "address?": "text", "sshAlias?": "s" }, async (p, c) => {
      const id = p.requestId ?? crypto.randomUUID();
      if (owners.has(id)) throw new HostError("CONFLICT", "Pairing in progress");
      owners.set(id, c.connectionId);
      c.onClose(() => {
        if (owners.get(id) === c.connectionId) void remote.cancelPairing(id);
      });
      try {
        return await remote.addByCode(p.code, id, p.address, p.sshAlias, write => {
          if (!methods.commitDomain) throw new HostError("MISSING_CAPABILITY", "配置写入服务不可用");
          return methods.commitDomain(p.expectedRevision, write);
        });
      } finally {
        owners.delete(id);
      }
    });
    on("hosts.reconnect", { connectionId: "s" }, async (p) => {
      await remote.reconnect(p.connectionId);
      return null;
    });
    on("hosts.remove", { connectionId: "s" }, async (p) => {
      await remote.remove(p.connectionId);
      return null;
    });
    on("hosts.setHandEnabled", { connectionId: "s", enabled: "b" }, async (p) => {
      await remote.setHandEnabled(p.connectionId, p.enabled);
      return null;
    });
  });
  const unbind = bindModelRoute(methods, (input, c) =>
    applyModel(remote, settings, input, (payload) =>
      methods.publish({ kind: "hostModelProgress", payload }, c.connectionId),
    ),
  );
  const off = methods.add("hosts.call", 1, (p, c) => forwarding.call(p, c));
  return {
    remote,
    hands,
    agents,
    async open() {
      await remote.open();
    },
    profileReady: () => agents.profileReady(),
    async dispose() {
      unbind();
      off();
      remove();
      for (const stop of listeners) stop();
      agents.dispose();
      hands.dispose();
      await forwarding.dispose();
      await remote.dispose();
    },
  };
}
export const CONNECTIONS = serviceKey<ReturnType<typeof createConnections>>("connections.service");
export const CONNECTION_OPTIONS = serviceKey<ConnectionOptions>("actspace.host.connections");
export async function apply(ctx: CordisContext) {
  const service = createConnections(
    requireService(ctx, serviceKey<Registry>(METHODS), "Connections"),
    requireService(ctx, CONNECTION_OPTIONS, "Connections"),
  );
  ctx.effect?.(() => () => service.dispose(), "connections");
  provideService(ctx, CONNECTIONS, service);
  provideService(
    ctx,
    serviceKey<ReturnType<ServerAgents["remoteServerPort"]>>(REMOTE_SERVER_PORT_ID),
    service.agents.remoteServerPort(),
  );
  provideService(
    ctx,
    serviceKey<ReturnType<ServerAgents["spaceServerPort"]>>(SPACE_SERVER_PORT_ID),
    service.agents.spaceServerPort(),
  );
  provideService(
    ctx,
    serviceKey<{ available(): boolean; createPorts(): Promise<ReturnType<RemoteHandDirectory["ports"]>> }>(
      "actspace.host.tools.remote-hand",
    ),
    { available: () => true, createPorts: async () => service.hands.ports() },
  );
  await service.open();
}
