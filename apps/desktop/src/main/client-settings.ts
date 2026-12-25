import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_QUICK_OPEN_ACCELERATOR, type SettingsV4ChangedNotification, type SettingsV4Snapshot,
  type SettingsV4UpdateInput, type SettingsV4UpdateResult, type SettingsUpdateInput } from "@actspace/shared";
import { SETTINGS_OWNERS, type ClientSettingsSnapshot, type ServiceSettingsSnapshot, type SettingsSaveResults } from "@actspace/shared/host-protocol";
import type { DesktopRpc } from "./service";

function defaults(): ClientSettingsSnapshot {
  return { version: 4, revision: randomUUID(), settings: { version: 4, general: {
    performanceMonitoring: false, showTurnCodeChanges: true, simplifyThinking: true, spaceMessageFlow: "balanced",
    englishLearning: { lastSessionId: null },
    shortcuts: { quickOpen: { enabled: true, accelerator: DEFAULT_QUICK_OPEN_ACCELERATOR, target: { kind: "automatic" } } },
  }, tools: { showFileChangeStats: true }, activity: {
    usage: { range: "30d", activeTab: "requests", tokenView: "type", timeView: "phase", trendMetric: "tokens", heatMetric: "sessions" },
  } } };
}

export class ClientSettings {
  private local = defaults();
  private pending = Promise.resolve();
  private readonly listeners = new Set<(change: SettingsV4ChangedNotification) => void>();
  constructor(private readonly root: string, private readonly rpc: DesktopRpc, private readonly blocked: () => boolean) {}
  get path() { return join(this.root, "client-settings.json"); }
  get shortcuts() { return this.local.settings.general.shortcuts!; }
  get client() { return this.local; }
  async load() {
    await mkdir(this.root, { recursive: true });
    try {
      const saved: ClientSettingsSnapshot = JSON.parse(await readFile(this.path, "utf8"));
      if (saved.version !== 4 || saved.settings.version !== 4 || !saved.settings.general.shortcuts?.quickOpen ||
          !saved.settings.tools || !saved.settings.activity || !saved.revision) throw new Error("客户端设置无效");
      for (const [namespace, values] of Object.entries(saved.settings)) {
        if (namespace === "version") continue;
        if (namespace !== "general" && namespace !== "tools" && namespace !== "activity") throw new Error("客户端设置分区无效");
        for (const field of Object.keys(values)) {
          if (Reflect.get(SETTINGS_OWNERS[namespace], field) !== "client") throw new Error("客户端设置字段无效");
        }
      }
      this.local = saved;
    } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  }
  subscribeV4Changes(listener: (change: SettingsV4ChangedNotification) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  revision(service: string) { return JSON.stringify([service, this.local.revision]); }
  notify(service: string, changedNamespaces: SettingsV4ChangedNotification["changedNamespaces"]) {
    for (const listener of this.listeners) listener({ revision: this.revision(service), changedNamespaces });
  }
  async legacy(patch?: SettingsUpdateInput) {
    const value = patch ? await this.rpc.request("settings.update", { ...patch, expectedRevision: (await this.service()).revision })
      : await this.rpc.request("settings.get", {});
    return { ...value, shortcuts: this.shortcuts };
  }
  private service() { return this.rpc.request("settings.getV4", {}); }
  private merge({ revision, settings }: ServiceSettingsSnapshot): SettingsV4Snapshot {
    const { general, tools, activity } = this.local.settings;
    return { version: 4, revision: this.revision(revision), settings: {
      ...settings, general: { ...settings.general, ...general }, tools: { ...settings.tools, ...tools }, activity,
    } };
  }
  async get() { return this.merge(await this.service()); }
  update(input: SettingsV4UpdateInput) {
    const operation = this.pending.then(() => this.save(input));
    this.pending = operation.then(() => {}, () => {});
    return operation;
  }
  async changeLocal(patch: Partial<ClientSettingsSnapshot["settings"]["general"]>) {
    const result = await this.update({ namespace: "general", patch, expectedRevision: (await this.get()).revision });
    if (!result.ok) throw new Error(result.message);
  }
  private async save(input: SettingsV4UpdateInput): Promise<SettingsV4UpdateResult> {
    const current = await this.service();
    if (input.expectedRevision !== this.revision(current.revision))
      return { ok: false, code: "revision_conflict", message: "设置已变更，请重新提交。", latest: this.merge(current) };
    const { namespace, patch } = input;
    const owners = SETTINGS_OWNERS[namespace];
    const local: Record<string, unknown> = {}, remote: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(patch)) {
      if (!Object.hasOwn(owners, field)) throw new Error("未知设置项");
      const owner: unknown = Reflect.get(owners, field);
      (owner === "client" ? local : remote)[field] = value;
    }
    const results: SettingsSaveResults = { service: { ok: true, snapshot: current } };
    if (namespace !== "activity" && Object.keys(remote).length) {
      if (this.blocked() && namespace === "tools" && patch.plugins && Object.keys(remote).length === 1) {
        let expectedRevision = current.revision;
        for (const [pluginId, enabled] of Object.entries(patch.plugins)) {
          if (enabled === current.settings.tools.plugins?.[pluginId]) continue;
          if (enabled !== false) throw new Error("恢复时只能停用插件");
          expectedRevision = (await this.rpc.request("recovery.disable", { pluginId, expectedRevision })).revision;
        }
        results.service = { ok: true, snapshot: await this.service() };
      } else {
        results.service = await this.rpc.request("settings.updateV4", { namespace, patch: remote, expectedRevision: current.revision });
      }
    }
    if (!results.service.ok) return { ...results.service, latest: this.merge(results.service.latest) };
    if ((namespace === "general" || namespace === "tools" || namespace === "activity") && Object.keys(local).length) {
      const settings = this.local.settings;
      const snapshot = { ...this.local, revision: randomUUID(), settings: {
        ...settings, [namespace]: { ...settings[namespace], ...local },
      } };
      const temp = this.path + "." + snapshot.revision;
      await writeFile(temp, JSON.stringify(snapshot), { flag: "wx", mode: 0o600 });
      await rename(temp, this.path);
      results.client = { ok: true, snapshot };
      this.local = results.client.snapshot;
      this.notify(results.service.snapshot.revision, [namespace]);
    }
    return { ok: true, snapshot: this.merge(results.service.snapshot) };
  }
}
