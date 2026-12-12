import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_SPEECH_SETTINGS, DEFAULT_IMAGE_GENERATION_BASE_URL, DEFAULT_IMAGE_GENERATION_MODEL, type SettingsV4ModelsPatch } from "@actspace/shared";
import { HostError, HostRequestError, isRecord, SETTINGS_OWNERS, type HostExternalListener, type ServiceSettingsChanged,
  type ServiceSettingsSnapshot, type ServiceSettingsUpdate, type ServiceSettingsUpdateResult, type ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import { Secrets, replaceJson, type SecretPurpose } from "./secrets.js";

type Selection = { plugins: Record<string, boolean>; customPluginsDisabled: boolean; disabledBundles: string[] };
type State = {
  revision: string; settings: ServiceSettingsV4; refs: Record<string, string>; listener: HostExternalListener;
  disabledBundles: string[]; lastGood?: Selection & { revision: string };
};
function initial(root: string): State {
  return {
    revision: "0", refs: {}, disabledBundles: [], listener: { address: "0.0.0.0", port: 4317, enabled: false },
    settings: {
      version: 4,
      general: { defaultPermissionMode: "default", personalization: { displayName: "", responseStyle: "" },
        agentInstructions: { systemPromptPath: join(root, "AGENTS.md") },
        taskDefaults: { temperature: null, maxOutputTokens: null, chatCompactionTriggerRatio: 0.8 } },
      models: { layersVersion: 3, connections: {}, installed: {}, definitions: {},
        taskBindings: { defaultChat: null, utility: null, autoReview: null, subagentDefaultModel: null, vision: null } },
      tools: { disabledTools: [], bash: { alwaysAsk: false }, searchProviders: {}, plugins: {} },
      skills: { disabled: [] }, subagents: { routes: {} },
      media: { speech: { ...DEFAULT_SPEECH_SETTINGS }, imageGeneration: { baseUrl: DEFAULT_IMAGE_GENERATION_BASE_URL, model: DEFAULT_IMAGE_GENERATION_MODEL } },
    },
  };
}
function invalid(): never { throw new HostRequestError("Invalid service settings"); }
function safeFields(input: unknown): void {
  if (!input || typeof input !== "object") return;
  for (const [key, value] of Object.entries(input)) {
    if (/^(__proto__|prototype|constructor|apiKey|token|password|secret|managementKey|providerCredentials)$/i.test(key)) invalid();
    safeFields(value);
  }
}
export function isServiceUpdate(value: unknown): value is ServiceSettingsUpdate {
  if (!isRecord(value) || typeof value.expectedRevision !== "string" || typeof value.namespace !== "string" || !isRecord(value.patch)) return false;
  const owner = Object.entries(SETTINGS_OWNERS).find(([name]) => name === value.namespace)?.[1];
  if (!owner || Object.keys(value).some(key => !["expectedRevision", "namespace", "patch"].includes(key))) return false;
  safeFields(value.patch);
  return Object.keys(value.patch).length > 0 && Object.keys(value.patch).every(key => Object.entries(owner).some(([name, side]) => key === name && side === "service"));
}
export function mergeModels(settings: ServiceSettingsV4, patch: SettingsV4ModelsPatch) {
  for (const key of ["connections", "definitions", "installed", "overrides"] as const) {
    const updates = patch[key];
    if (updates === undefined) continue;
    if (!isRecord(updates)) invalid();
    const current = settings.models[key] ??= {};
    for (const [id, item] of Object.entries(updates)) {
      if (item === null) Reflect.deleteProperty(current, id);
      else if (!isRecord(item)) invalid();
      else Object.assign(current, { [id]: item });
    }
  }
  if (patch.taskBindings) Object.assign(settings.models.taskBindings, patch.taskBindings);
  if (patch.layersVersion !== undefined) settings.models.layersVersion = patch.layersVersion;
}
function validate(settings: ServiceSettingsV4) {
  safeFields(settings);
  for (const [namespace, owner] of Object.entries(SETTINGS_OWNERS)) {
    const fields: unknown = Reflect.get(settings, namespace);
    if (fields === undefined && namespace === "activity") continue;
    if (!isRecord(fields) || Object.keys(fields).some(key => Reflect.get(owner, key) !== "service")) invalid();
  }
  const { general, tools, media, skills, subagents, models } = settings;
  if (!isRecord(general.agentInstructions) || typeof general.agentInstructions.systemPromptPath !== "string"
    || !isRecord(general.taskDefaults) || !isRecord(general.personalization)
    || !["default", "full-access", "auto-review"].includes(general.defaultPermissionMode ?? "default")
    || !Array.isArray(skills.disabled) || !Array.isArray(tools.disabledTools) || !isRecord(tools.bash) || typeof tools.bash.alwaysAsk !== "boolean"
    || !isRecord(tools.searchProviders) || !isRecord(subagents.routes) || !isRecord(media.imageGeneration)
    || !isRecord(models.connections) || !isRecord(models.taskBindings) || !isRecord(models.installed) || !isRecord(models.definitions)
    || (tools.plugins !== undefined && (!isRecord(tools.plugins) || Object.values(tools.plugins).some(value => typeof value !== "boolean")))) invalid();
  const { temperature, maxOutputTokens, chatCompactionTriggerRatio } = general.taskDefaults;
  const { speech, imageGeneration } = media;
  if (typeof general.personalization.displayName !== "string" || typeof general.personalization.responseStyle !== "string"
    || (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2))
    || (maxOutputTokens !== null && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0))
    || !Number.isFinite(chatCompactionTriggerRatio) || chatCompactionTriggerRatio <= 0 || chatCompactionTriggerRatio > 1
    || [skills.disabled, tools.disabledTools].some(ids => ids.some(id => typeof id !== "string"))
    || [tools.deepseekFetchEnabled, tools.deepseekDeepSearchEnabled, tools.deepseekDocumentEnabled, tools.customPluginsDisabled]
      .some(flag => flag !== undefined && typeof flag !== "boolean")
    || Object.values(tools.searchProviders).some(p => !isRecord(p) || typeof p.enabled !== "boolean")
    || typeof imageGeneration.model !== "string" || typeof imageGeneration.baseUrl !== "string"
    || (speech !== undefined && (!isRecord(speech) || speech.provider !== "minimax" || typeof speech.voiceId !== "string"
      || typeof speech.model !== "string" || !Number.isFinite(speech.speed)))) invalid();
  validateEndpoint(imageGeneration.baseUrl);
  for (const [id, connection] of Object.entries(models.connections)) {
    if (id !== connection.connectionId || typeof connection.enabled !== "boolean") invalid();
    if (connection.baseUrl) validateEndpoint(connection.baseUrl);
  }
}
export function validateEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return invalid(); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) throw new HostRequestError("Provider requires HTTPS or loopback");
}
type Prepare = (settings: ServiceSettingsV4, read: (id: string) => string | undefined) => () => void;

/** One per directory lease. All changes, including CLI operations, enter this queue. */
export class ServiceSettings {
  readonly #secrets: Secrets;
  #state: State;
  #tail = Promise.resolve();
  #closed = false;
  readonly #listeners = new Set<(event: ServiceSettingsChanged) => void>();
  readonly #prepare = new Set<Prepare>();
  private constructor(readonly root: string, private readonly assertOwned: () => Promise<void>) {
    this.#state = initial(root);
    this.#secrets = new Secrets(root);
  }
  static async readOnly(root: string) {
    // 无锁的临时命令可能跨过一次换钥。若旧引用已清理，重新取一对文件。
    for (let attempt = 0; attempt < 3; attempt++) {
      const store = await ServiceSettings.open(root, async () => { throw new Error("Read-only settings"); });
      if (Object.values(store.#state.refs).every(ref => !ref || store.#secrets.read(ref))) return store;
      await store.dispose();
    }
    throw new Error("设置引用的密钥缺失，请重新配置");
  }
  static async open(root: string, assertOwned: () => Promise<void>) {
    const store = new ServiceSettings(root, assertOwned);
    try {
      const state: State = JSON.parse(await readFile(store.path, "utf8"));
      if (!state || typeof state.revision !== "string" || !isRecord(state.refs) || state.settings?.version !== 4) invalid();
      validate(state.settings);
      if (!isRecord(state.listener) || typeof state.listener.enabled !== "boolean" || typeof state.listener.address !== "string" ||
        !Number.isInteger(state.listener.port) || state.listener.port < 1 || state.listener.port > 65535 ||
        !Array.isArray(state.disabledBundles) || state.disabledBundles.some(name => typeof name !== "string")) invalid();
      for (const [name, ref] of Object.entries(state.refs)) {
        if (typeof ref !== "string" || (ref !== "" && !ref.startsWith(name + ":"))) invalid();
      }
      store.#state = state;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    // Read the references first. A key rotation stages its new name before publishing those references.
    await store.#secrets.load();
    return store;
  }
  get path() { return join(this.root, "service-settings.json"); }
  get revision() { return this.#state.revision; }
  get lastGoodRevision() { return this.#state.lastGood?.revision ?? null; }
  get listener() { return { ...this.#state.listener, revision: this.revision }; }
  get disabledBundles() { return [...this.#state.disabledBundles]; }
  get current(): Readonly<ServiceSettingsV4> { return this.#state.settings; }
  // perf-allow: 主动读取或保存设置时复制公开字段，隔离调用方的修改，不含会话数据。
  snapshot(): ServiceSettingsSnapshot { return { version: 4, revision: this.revision, settings: structuredClone(this.#state.settings) }; }
  subscribe(listener: (event: ServiceSettingsChanged) => void) { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  prepareModels(prepare: Prepare) { this.#prepare.add(prepare); return () => this.#prepare.delete(prepare); }
  read(purpose: SecretPurpose, name: string) {
    const id = purpose + ":" + name;
    return this.#secrets.read(this.#state.refs[id] ?? id);
  }
  port(purpose: SecretPurpose) {
    const prefix = purpose + ":";
    const name = (id: string) => id.startsWith(prefix) ? id.slice(prefix.length) : id;
    const write = async (id: string, value: string | null) => {
      await this.commit(undefined, [], () => {}, { [prefix + name(id)]: value });
    };
    return { get: async (id: string) => this.read(purpose, name(id)), set: (id: string, value: string) => write(id, value), delete: (id: string) => write(id, null) };
  }
  async update(input: ServiceSettingsUpdate): Promise<ServiceSettingsUpdateResult> {
    if (!isServiceUpdate(input)) invalid();
    try {
      const snapshot = await this.commit(input.expectedRevision, [input.namespace], ({ settings }) => {
        if (input.namespace === "models") mergeModels(settings, input.patch);
        else Object.assign(settings[input.namespace], input.patch);
      });
      return { ok: true, snapshot };
    } catch (error) {
      if (!(error instanceof HostError) || error.kind !== "CONFLICT") throw error;
      return { ok: false, code: "revision_conflict", message: error.message, latest: this.snapshot() };
    }
  }
  commit(expected: string | undefined, changedNamespaces: ServiceSettingsChanged["changedNamespaces"],
    change: (state: State) => void, secrets: Record<string, string | null> = {}, publish?: () => Promise<void>) {
    return this.#serialize(async () => {
      if (expected !== undefined && expected !== this.revision) throw new HostError("CONFLICT", "配置已更新，请重新读取后再试", true);
      // perf-allow: 低频设置写入需要独立草稿，校验或落盘失败时保留正在用的配置。
      const draft = structuredClone(this.#state);
      change(draft);
      draft.revision = randomUUID();
      validate(draft.settings);
      if (draft.settings.general.agentInstructions.systemPromptPath !== join(this.root, "AGENTS.md")) invalid();
      const switches = changedNamespaces.includes("models") ? [...this.#prepare].map(prepare =>
        prepare(draft.settings, id => Object.hasOwn(secrets, "connection:" + id) ? secrets["connection:" + id] ?? undefined : this.read("connection", id))) : [];
      const retire = await this.#secrets.stage(secrets, draft.refs);
      await this.assertOwned();
      await replaceJson(this.path, draft);
      this.#state = draft;
      await publish?.();
      for (const activate of switches) activate();
      for (const listener of this.#listeners) {
        try { listener({ revision: draft.revision, changedNamespaces }); } catch { /* Observers cannot undo a durable commit. */ }
      }
      await retire();
      return this.snapshot();
    });
  }
  markGood() {
    return this.#serialize(async () => {
      const { tools } = this.current;
      const lastGood = { revision: this.revision, plugins: tools.plugins ?? {}, customPluginsDisabled: !!tools.customPluginsDisabled, disabledBundles: this.disabledBundles };
      const next = { ...this.#state, lastGood };
      await replaceJson(this.path, next);
      this.#state = next;
    });
  }
  rollback(expected: string) {
    return this.commit(expected, ["tools"], draft => {
      const good = draft.lastGood;
      if (!good) throw new HostError("NOT_FOUND", "没有可回退的插件组合");
      draft.settings.tools.plugins = good.plugins;
      draft.settings.tools.customPluginsDisabled = good.customPluginsDisabled;
      draft.disabledBundles = good.disabledBundles;
    });
  }
  #serialize<T>(operation: () => Promise<T>) {
    if (this.#closed) return Promise.reject(new Error("Settings store closed"));
    const next = this.#tail.then(async () => {
      await this.assertOwned();
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      return operation();
    });
    this.#tail = next.then(() => {}, () => {});
    return next;
  }
  async dispose() {
    this.#closed = true;
    await this.#tail;
    this.#listeners.clear(); this.#prepare.clear(); this.#secrets.clear();
  }
}
