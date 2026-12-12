import { getService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { install, spaceCall as call, METHODS, choice, check, type Registry } from "@actspace/host-methods";
import { DEFAULT_AGENT_ID, MODELS_HOST_PORT_ID, type ModelsHostPort, SpaceServiceError, type AgentRecord } from "@actspace/shared";
import { HostError } from "@actspace/shared/host-protocol";
import type { ServiceSettingsChanged, ServiceSettingsSnapshot, ServiceSettingsUpdate, ServiceSettingsUpdateResult } from "@actspace/shared/host-protocol";
import type { AgentRoster, RosterModels } from "./service.js";

type Settings = {
  snapshot(): ServiceSettingsSnapshot;
  subscribe(listener: (event: ServiceSettingsChanged) => void): () => void;
  update(value: ServiceSettingsUpdate): Promise<ServiceSettingsUpdateResult>;
};
export const ROSTER_SETTINGS_VIEW = serviceView<Settings>("actspace.host.settings");
export const ROSTER_MODELS_VIEW = serviceView<ModelsHostPort>(MODELS_HOST_PORT_ID);

export function rosterModels(ctx: CordisContext): (RosterModels & { subscribe(onModels: () => void): () => void }) | undefined {
  const settings = getService(ctx, ROSTER_SETTINGS_VIEW);
  if (!settings) return;
  const port = getService(ctx, ROSTER_MODELS_VIEW);
  const read = () => ({ models: settings.snapshot().settings.models, usable: new Set(port?.listUsableModels().map(item => item.key)) });
  let { models, usable } = read();
  return {
    subscribe(onModels) {
      return settings.subscribe(event => {
        if (!event.changedNamespaces.includes("models")) return;
        ({ models, usable } = read());
        onModels();
      });
    },
    available(ref) {
      const item = models.installed[ref.model];
      return usable.has(ref.model) && !!item?.enabled && !!item.connectionId && !!models.connections[item.connectionId]?.enabled &&
        !!models.definitions[ref.model] && (!ref.connectionId || item.connectionId === ref.connectionId);
    },
    default() {
      const model = models.taskBindings.defaultChat;
      if (!model || !this.available({ model, thinking: null })) return null;
      return { model, connectionId: models.installed[model]?.connectionId, thinking: models.taskBindings.thinking?.chat ?? null };
    },
    async setDefault(ref, revision) {
      const { revision: current, settings: { models } } = settings.snapshot();
      const result = await settings.update({ namespace: "models", expectedRevision: revision ?? current,
        patch: { taskBindings: { ...models.taskBindings, defaultChat: ref?.model ?? null,
          thinking: { ...models.taskBindings.thinking, chat: ref?.thinking ?? undefined } } } });
      if (!result.ok) throw new SpaceServiceError("CONFLICT", result.message);
    },
  };
}

export function registerRoster(registry: Registry, roster: AgentRoster, engine: (id: NonNullable<AgentRecord["engine"]>) => Promise<boolean>) {
  const expose = async (record: AgentRecord) => ({ ...record,
    runnable: record.engine ? await engine(record.engine) : record.server ? !!record.model : record.runnable === true });
  const records = async (options?: Parameters<AgentRoster["list"]>[0]) => Promise.all((await roster.list(options)).map(expose));
  const listeners = new Map<string, () => void>();
  const model = (value: unknown) => value === null || check(value, { model: "s", thinking: "nullable", "connectionId?": "s" });
  const fields = { "description?": "text", "avatar?": "n", "model?": model } as const;
  const remove = install(registry, on => {
    on("agents.list", { "scope?": choice("global", "all", "published", "imported") }, input => call(() => records(input)));
    on("agents.get", { agentId: "s" }, p => call(async () => {
      const record = await roster.get(p.agentId);
      return record && expose(record);
    }));
    on("agents.detail", { agentId: "s" }, p => call(async () => {
      const detail = await roster.detail(p.agentId);
      return detail && { ...detail, agent: await expose(detail.agent) };
    }));
    on("agents.create", { name: "s", ...fields }, p => call(async () => expose(await roster.create(p))));
    on("agents.update", { agentId: "s", patch: value => check(value, { ...fields, "name?": "s", "engineModel?": "o" }) },
      p => call(async () => {
        // The default binding itself is a settings write and consumes the revision there.
        const write = async () => expose(await roster.update(p.agentId, p.patch, p.expectedRevision));
        if (p.agentId === DEFAULT_AGENT_ID && p.patch.model !== undefined) return write();
        if (!registry.commitDomain) throw new HostError("MISSING_CAPABILITY", "配置写入服务不可用");
        try { return await registry.commitDomain(p.expectedRevision, write); }
        catch (error) {
          if (error instanceof HostError && error.kind === "CONFLICT") throw new SpaceServiceError("CONFLICT", error.message);
          throw error;
        }
      }));
    on("agents.promote", { agentId: "s", "name?": "s" }, p => call(async () => expose(await roster.promote(p.agentId, { name: p.name }))));
    on("agents.previewDelete", { agentId: "s" }, p => call(() => roster.previewDelete(p.agentId)));
    on("agents.delete", { agentId: "s" }, p => call(() => roster.delete(p.agentId)));
    on("agents.watch", { enabled: "b" }, (p, caller) => call(async () => {
      const id = caller.connectionId;
      if (!p.enabled) { listeners.get(id)?.(); return []; }
      if (!listeners.has(id)) {
        let tail = Promise.resolve();
        const unsubscribe = roster.observe(change => {
          tail = tail.then(async () => {
            const next = change.type === "removed" ? change : { type: change.type, agent: await expose(change.agent) };
            if (listeners.get(id) === stop) registry.publish({ kind: "agentsChanged", payload: { type: "change", change: next } }, id);
          }).catch(() => stop());
        });
        const stop = () => { if (listeners.get(id) === stop) { unsubscribe(); listeners.delete(id); } };
        listeners.set(id, stop);
        caller.onClose(stop);
      }
      return records();
    }));
  });
  return () => { for (const stop of listeners.values()) stop(); remove(); };
}
export const ROSTER_METHODS = serviceView<Registry>(METHODS);
