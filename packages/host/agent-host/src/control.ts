import { isIP } from "node:net";
import { HostError, HostRequestError, stringParam, type HostMethod, type HostResult, type HostRecoveryStatus,
  type HostRecoveryFailure, type HostExternalListener, type HostRestartResult } from "@actspace/shared/host-protocol";
import type { ServiceSettings } from "@actspace/settings";
import type { HostAuth } from "./auth.js";
import { HostMethodRegistry } from "./rpc.js";
import { HostGateway, type HostGatewayOptions, type HostRequestContext } from "./server.js";
import { SerialGate } from "./storage.js";
import { registerSettings } from "./settings-methods.js";

type Params = Readonly<Record<string, unknown>>;
const expected = (p: Params) => stringParam(p, "expectedRevision", 256);

export class ExternalListener {
  readonly #gate = new SerialGate();
  #gateway?: HostGateway;
  constructor(private common: HostGatewayOptions, private settings: ServiceSettings, private desktop: boolean) {}
  async #listen(next: HostExternalListener) {
    const server = new HostGateway({ ...this.common, address: next.address, port: next.port, allowedOrigins: ["*"] });
    try { await server.listen(); return server; }
    catch (error) { await server.close(); throw error; }
  }
  withEndpoint<T>(action: (endpoint: {address:string; port:number} | undefined) => Promise<T>) {
    return this.#gate.run(() => action(this.endpoint()));
  }
  private endpoint() {
    if (!this.#gateway) return undefined;
    const { address, port } = this.settings.listener;
    return { address, port };
  }
  async start() {
    if (this.desktop && this.settings.listener.enabled) this.#gateway = await this.#listen(this.settings.listener);
  }
  update(params: Params, ctx: HostRequestContext) {
    return this.#gate.run(async () => {
      const old = this.settings.listener;
      const revision = expected(params);
      if (revision !== old.revision) throw new HostError("CONFLICT", "配置已更新，请重新读取后再试", true);
      const { enabled = old.enabled, address = old.address, port = old.port } = params;
      if (typeof enabled !== "boolean" || typeof address !== "string" || !isIP(address) ||
          typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new HostRequestError("Invalid listener");
      const listener = { enabled, address, port };
      const before = this.#gateway;
      const after = !enabled || !this.desktop ? undefined : before && address === old.address && port === old.port ? before : await this.#listen(listener);
      try { await this.settings.commit(revision, [], draft => { draft.listener = listener; }); }
      catch (error) { if (after !== before) await after?.close(); throw error; }
      this.#gateway = after;
      if (before && before !== after) ctx.afterReply(() => { void before.close(); });
      return this.settings.listener;
    });
  }
  close() { return this.#gate.run(async () => { await this.#gateway?.close(); }); }
}

export function createControl(input: {
  launch: HostRestartResult["restart"]; auth: HostAuth; epoch: string; settings: ServiceSettings;
  state(): HostRecoveryStatus["state"]; external: ExternalListener;
  plugins(): HostRecoveryStatus["plugins"]; failure(): HostRecoveryFailure | undefined;
  stop(restart: boolean): void;
}) {
  const { settings, auth } = input;
  const registry = new HostMethodRegistry();
  function add<M extends HostMethod>(method: M, keys: string[], run: (p: Params, ctx: HostRequestContext) => Promise<HostResult<M>>) {
    registry.add(method, 1, (p, ctx) => {
      if (Object.keys(p).some(key => !keys.includes(key))) throw new HostRequestError("Unexpected parameter");
      return run(p, ctx);
    });
  }
  function status(): HostRecoveryStatus {
    const state = input.state();
    const info = { revision: settings.revision, lastGoodRevision: settings.lastGoodRevision, plugins: input.plugins() };
    return state === "blocked" ? { ...info, state, failure: input.failure() ?? { message: "服务需要恢复" } } : { ...info, state, failure: null };
  }
  const check = (p: Params) => { if (p.epoch !== input.epoch) throw new HostError("CONFLICT", "服务已重启"); };
  add("host.shutdown", ["epoch", "reason"], async (p, ctx) => {
    check(p);
    if (p.reason !== "quit") throw new HostRequestError("Invalid shutdown reason");
    ctx.afterReply(() => input.stop(false));
    return { accepted: true };
  });
  add("host.restart", ["epoch"], async (p, ctx) => {
    check(p);
    ctx.afterReply(() => input.stop(true));
    return { accepted: true, restart: input.launch };
  });
  add("recovery.status", [], async () => status());
  add("plugins.list", [], async () => [...input.plugins()]);
  add("recovery.disable", ["expectedRevision", "pluginId", "bundle"], async p => {
    if ((p.pluginId === undefined) === (p.bundle === undefined)) throw new HostRequestError("Choose one plugin or bundle");
    await settings.commit(expected(p), ["tools"], draft => {
      if (p.bundle !== undefined) {
        const bundle = stringParam(p, "bundle", 256);
        if (!/^[A-Za-z0-9._-]+$/.test(bundle)) throw new HostRequestError("Invalid bundle");
        if (!draft.disabledBundles.includes(bundle)) draft.disabledBundles.push(bundle);
      } else {
        const id = stringParam(p, "pluginId", 256);
        if (!input.plugins().some(row => row.id === id && row.canDisable)) throw new HostError("FORBIDDEN", "不能停用此插件");
        (draft.settings.tools.plugins ??= {})[id] = false;
      }
    });
    return status();
  });
  add("recovery.rollback", ["expectedRevision"], async p => { await settings.rollback(expected(p)); return status(); });
  add("devices.pairCode", [], () => auth.createPairCode());
  add("devices.list", [], async () => auth.list());
  add("devices.revoke", ["deviceId"], async p => { await auth.revoke(stringParam(p, "deviceId", 128)); return null; });
  add("settings.getListener", [], async () => settings.listener);
  add("settings.updateListener", ["expectedRevision", "enabled", "address", "port"], (p, ctx) => input.external.update(p, ctx));
  registerSettings(registry, settings);
  return registry;
}
