import type { ModelCatalogSnapshot } from "@actspace/shared";
import { BUILTIN_MODEL_CATALOG } from "@actspace/shared/model-catalog-data";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { applyEvolutionSettingsPatch, normalizeEvolutionSettings, type HarnessEvolutionSettings, type HarnessEvolutionSettingsPatch } from "@actspace/shared";
import { DEFAULT_SPEECH_SETTINGS, DEFAULT_IMAGE_GENERATION_BASE_URL, DEFAULT_IMAGE_GENERATION_MODEL, type SettingsV4ModelsPatch } from "@actspace/shared";
import { HostError, HostRequestError, isRecord, SETTINGS_OWNERS, type HostExternalListener, type ServiceSettingsChanged,
  type ServiceSettingsSnapshot, type ServiceSettingsUpdate, type ServiceSettingsUpdateResult, type ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import { Secrets, replaceJson, type SecretPurpose } from "./secrets.js";

type Selection = { plugins: Record<string, boolean>; customPluginsDisabled: boolean; disabledBundles: string[] };
type BundleChange = { bundle: string; enabled: boolean };
type State = {
  pendingBundle?: BundleChange;
  evolution?: HarnessEvolutionSettings;
  revision: string; settings: ServiceSettingsV4; refs: Record<string, string>; listener: HostExternalListener;
  domains?: Record<string, unknown>;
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
    || [tools.deepseekFetchEnabled, tools.deepseekDeepSearchEnabled, tools.deepseekDocumentEnabled, tools.customPluginsDisabled, tools.computerUseVisualCursor]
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
type Prepare = (settings: ServiceSettingsV4, read: (id: string) => string | undefined, catalog: ModelCatalogSnapshot) => () => void;

type DomainWrite = {
  onEvolution?: () => Promise<void>;
  draft: State;
  secrets: Record<string, string | null>;
  committed: Array<() => void>;
  aborted: Array<() => void>;
  active: boolean;
  wroteConfig?: boolean;
};
function notifyAll(callbacks: Array<() => void>) {
  for (const callback of callbacks) {
    try { callback(); } catch { /* A callback cannot change the outcome of a committed or aborted write. */ }
  }
}

/** One per directory lease. All changes, including CLI operations, enter this queue. */
export class ServiceSettings {
  readonly #secrets: Secrets;
  #state: State;
  readonly #domain = new AsyncLocalStorage<DomainWrite>();
  #active() {
    const transaction = this.#domain.getStore();
    return transaction?.active ? transaction : undefined;
  }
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
      if (state.pendingBundle !== undefined && (!isRecord(state.pendingBundle) ||
          typeof state.pendingBundle.bundle !== "string" || typeof state.pendingBundle.enabled !== "boolean")) invalid();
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
  get disabledBundles() { return [...(this.#active()?.draft ?? this.#state).disabledBundles]; }
  async setBundleDisabled(bundle: string, disabled: boolean) {
    if (!/^[A-Za-z0-9._-]{1,256}$/.test(bundle)) invalid();
    const apply = (draft: State) => {
      draft.disabledBundles = draft.disabledBundles.filter(name => name !== bundle);
      if (disabled) draft.disabledBundles.push(bundle);
    };
    const tx = this.#active();
    if (tx) apply(tx.draft);
    else await this.commit(undefined, ["tools"], apply);
  }
  get current(): Readonly<ServiceSettingsV4> { return this.#state.settings; }
  // perf-allow: 主动读取或保存设置时复制公开字段，隔离调用方的修改，不含会话数据。
  snapshot(): ServiceSettingsSnapshot { return { version: 4, revision: this.revision, settings: structuredClone(this.#state.settings) }; }
  subscribe(listener: (event: ServiceSettingsChanged) => void) { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  #catalog = BUILTIN_MODEL_CATALOG;
  get modelCatalog() { return this.#catalog; }
  /** Serialize with settings writes so an older prepared router cannot overwrite a refresh. */
  publishModelCatalog(catalog: ModelCatalogSnapshot) {
    return this.#enqueue(async () => {
      if (catalog.contentHash === this.#catalog.contentHash) return;
      const switches = [...this.#prepare].map(prepare => prepare(this.current, id => this.read("connection", id), catalog));
      this.#catalog = catalog;
      for (const activate of switches) activate();
      this.#notify(["models"]);
    });
  }
  prepareModels(prepare: Prepare) { this.#prepare.add(prepare); return () => this.#prepare.delete(prepare); }
  read(purpose: SecretPurpose, name: string) {
    const id = purpose + ":" + name;
    const tx = this.#active();
    if (tx && Object.hasOwn(tx.secrets, id)) return tx.secrets[id] ?? undefined;
    return this.#secrets.read(this.#state.refs[id] ?? id);
  }
  port(purpose: SecretPurpose) {
    const prefix = purpose + ":";
    const name = (id: string) => id.startsWith(prefix) ? id.slice(prefix.length) : id;
    const write = async (id: string, value: string | null) => {
      const tx = this.#active();
      const key = prefix + name(id);
      if (tx) tx.secrets[key] = value;
      else await this.commit(undefined, [], () => {}, { [key]: value });
    };
    return {
      transact: <T>(write: () => Promise<T>) => this.#commitDomain(undefined, write),
      get: async (id: string) => this.read(purpose, name(id)),
      set: (id: string, value: string) => write(id, value),
      delete: (id: string) => write(id, null),
      readConfig: async (key: string): Promise<unknown> => {
        if (!/^[a-zA-Z0-9_.:-]{1,320}$/.test(key)) invalid();
        const source = this.#active()?.draft ?? this.#state;
        // perf-allow: 隔离低频配置读取，调用方不能就地修改已发布的领域配置。
        return structuredClone(source.domains?.[prefix + key]);
      },
      writeConfig: async (key: string, value: unknown): Promise<void> => {
        if (!/^[a-zA-Z0-9_.:-]{1,320}$/.test(key)) invalid();
        const apply = (draft: State) => {
          const domains = draft.domains ??= {};
          if (value === undefined) delete domains[prefix + key];
          // perf-allow: 提交小型配置快照，事件日志不进入设置。
          else domains[prefix + key] = structuredClone(value);
        };
        const tx = this.#active();
        if (tx) { apply(tx.draft); tx.wroteConfig = true; }
        else await this.commit(undefined, [], apply);
      },
      afterCommit: (fn: () => void) => {
        const tx = this.#active();
        if (tx) tx.committed.push(fn);
        else fn();
      },
      onAbort: (fn: () => void) => { this.#active()?.aborted.push(fn); },
    };
  }
  readonly evolution = {
    read: () => normalizeEvolutionSettings(this.#state.evolution),
    update: async (patch: HarnessEvolutionSettingsPatch, published: (value: HarnessEvolutionSettings) => Promise<void>) => {
      const stage = async () => {
        const tx = this.#active();
        if (!tx) throw new Error("Evolution settings require an active writer");
        const next = applyEvolutionSettingsPatch(this.evolution.read(), patch);
        tx.draft.evolution = next;
        tx.onEvolution = () => published(next);
        return next;
      };
      return this.#active() ? stage() : this.commitDomain(this.revision, stage);
    },
  };
  get pendingBundle() {
    const change = this.#state.pendingBundle;
    return change && { ...change, expectedRevision: this.revision };
  }
  /** A domain may use its existing async ports, but only this writer can see its staged values. */
  commitDomain<T>(expected: string, write: () => Promise<T>, bundle?: BundleChange): Promise<T> {
    return this.#commitDomain(expected, write, bundle);
  }
  #commitDomain<T>(expected: string | undefined, write: () => Promise<T>, bundle?: BundleChange): Promise<T> {
    return this.#serialize(async () => {
      this.#checkRevision(expected);
      // perf-allow: 领域写入与设置写入共享发布点，失败时丢弃本次草稿。
      const tx: DomainWrite = { draft: structuredClone(this.#state), secrets: {}, committed: [], aborted: [], active: true };
      if (bundle) return this.#applyBundle(tx, bundle, write);
      let result: T;
      try {
        try { result = await this.#domain.run(tx, write); }
        finally { tx.active = false; }
        // Internal source alignment often has nothing to persist.
        if (expected === undefined && !tx.wroteConfig && !Object.keys(tx.secrets).length) {
          notifyAll(tx.committed);
          return result;
        }
        const bundlesChanged = tx.draft.disabledBundles.join("/") !== this.#state.disabledBundles.join("/");
        await this.#publish(tx.draft, bundlesChanged ? ["tools"] : [], tx.secrets, async () => {
          notifyAll(tx.committed);
          await tx.onEvolution?.();
        });
      } catch (error) {
        if (this.#state !== tx.draft) notifyAll(tx.aborted.reverse());
        throw error;
      }
      return result;
    });
  }
  // PluginEdits can merge or activate a Harness. Make its idempotent target durable
  // before calling it. A crash leaves the target and revision together for replay.
  async #applyBundle<T>(tx: DomainWrite, change: BundleChange, write: () => Promise<T>) {
    if (!/^[A-Za-z0-9._-]{1,256}$/.test(change.bundle)) invalid();
    const previous = this.#state;
    const pending = previous.pendingBundle;
    if (pending && (pending.bundle !== change.bundle || pending.enabled !== change.enabled))
      throw new HostError("CONFLICT", "插件开关仍在恢复中", true);
    const intent = {
      ...previous, revision: pending ? previous.revision : randomUUID(), pendingBundle: change,
      disabledBundles: change.enabled ? previous.disabledBundles.filter(name => name !== change.bundle) : previous.disabledBundles,
    };
    await this.assertOwned();
    const durable = await replaceJson(this.path, intent);
    let result: T;
    try {
      if (!durable) throw new Error("未能确认插件开关已写入磁盘");
      result = await this.#domain.run(tx, write);
    } catch (error) {
      // A failed replay cannot undo a previous, possibly already applied edit.
      if (isRecord(error) && error.kind === "RECOVERY_BLOCKED") {
        this.#state = intent;
        if (!pending) this.#notify(["tools"]);
        throw error;
      }
      if (!pending) {
        try {
          await this.assertOwned();
          await replaceJson(this.path, previous);
        }
        catch (rollbackError) {
          this.#state = intent;
          throw new AggregateError([error, rollbackError], "插件开关仍需恢复");
        }
      }
      throw error;
    } finally { tx.active = false; }
    tx.draft.revision = intent.revision;
    delete tx.draft.pendingBundle;
    // The decision is already durable. A failed acknowledgement leaves a replayable intent.
    try {
      await this.assertOwned();
      await replaceJson(this.path, tx.draft);
    }
    catch { tx.draft.pendingBundle = change; }
    this.#state = tx.draft;
    this.#notify(["tools"]);
    return result;
  }
  async update(input: ServiceSettingsUpdate): Promise<ServiceSettingsUpdateResult> {
    if (!isServiceUpdate(input)) invalid();
    try {
      const snapshot = await this.commit(input.expectedRevision, [input.namespace], ({ settings }) => {
        if (input.namespace === "models") mergeModels(settings, input.patch);
        else if (input.namespace === "tools") {
          const { plugins, searchProviders, ...fields } = input.patch;
          if (plugins !== undefined) {
            if (!isRecord(plugins)) invalid();
            settings.tools.plugins = { ...settings.tools.plugins, ...plugins };
          }
          if (searchProviders !== undefined) {
            if (!isRecord(searchProviders)) invalid();
            Object.assign(settings.tools.searchProviders, searchProviders);
          }
          Object.assign(settings.tools, fields);
        } else if (input.namespace === "general") settings.general = { ...settings.general, ...input.patch };
        else if (input.namespace === "media") settings.media = { ...settings.media, ...input.patch };
        else if (input.namespace === "skills") settings.skills = { ...settings.skills, ...input.patch };
        else if (input.namespace === "subagents") settings.subagents = { ...settings.subagents, ...input.patch };
        else invalid();
      });
      return { ok: true, snapshot };
    } catch (error) {
      if (!(error instanceof HostError) || error.kind !== "CONFLICT") throw error;
      return { ok: false, code: "revision_conflict", message: error.message, latest: this.snapshot() };
    }
  }
  readPrompt<T>(read: () => Promise<T>) {
    return this.#enqueue(read);
  }
  commitPrompt(expected: string, staged: string) {
    return this.#serialize(async () => {
      this.#checkRevision(expected);
      const path = join(this.root, "AGENTS.md");
      const backup = path + "." + randomUUID();
      const old = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (old && !old.isDirectory() && (!old.isFile() || old.nlink !== 1)) invalid();
      const saved = old?.isFile();
      if (saved) await copyFile(path, backup, constants.COPYFILE_EXCL);
      let keepBackup = false;
      const draft = { ...this.#state };
      try {
        await rename(staged, path);
        try { return await this.#publish(draft, ["general"], {}); }
        catch (error) {
          if (this.#state !== draft) {
            keepBackup = true;
            if (saved) await rename(backup, path);
            else await unlink(path);
          }
          throw error;
        }
      } finally {
        if (saved && !keepBackup) await unlink(backup).catch(() => undefined);
      }
    });
  }
  commit(expected: string | undefined, changedNamespaces: ServiceSettingsChanged["changedNamespaces"],
    change: (state: State) => void, secrets: Record<string, string | null> = {}) {
    return this.#serialize(async () => {
      this.#checkRevision(expected);
      // perf-allow: 低频设置写入需要独立草稿，校验或落盘失败时保留正在用的配置。
      const draft = structuredClone(this.#state);
      change(draft);
      return this.#publish(draft, changedNamespaces, secrets);
    });
  }
  #checkRevision(expected?: string) {
    if (expected !== undefined && expected !== this.revision) throw new HostError("CONFLICT", "配置已更新，请重新读取后再试", true);
  }
  async #publish(draft: State, changedNamespaces: ServiceSettingsChanged["changedNamespaces"],
    secrets: Record<string, string | null>, publish?: () => void | Promise<void>) {
    draft.revision = randomUUID();
    // A newer recovery override takes precedence over a previously interrupted enable.
    if (draft.pendingBundle?.enabled && draft.disabledBundles.includes(draft.pendingBundle.bundle))
      delete draft.pendingBundle;
    validate(draft.settings);
    if (draft.settings.general.agentInstructions.systemPromptPath !== join(this.root, "AGENTS.md")) invalid();
    const switches = changedNamespaces.includes("models") ? [...this.#prepare].map(prepare =>
      prepare(draft.settings, id => Object.hasOwn(secrets, "connection:" + id) ? secrets["connection:" + id] ?? undefined : this.read("connection", id), this.#catalog)) : [];
    const retire = await this.#secrets.stage(secrets, draft.refs);
    await this.assertOwned();
    const durable = await replaceJson(this.path, draft);
    this.#state = draft;
    await publish?.();
    for (const activate of switches) activate();
    this.#notify(changedNamespaces);
    // Keep both generations if the directory sync could not confirm durability.
    if (durable) await retire().catch(() => undefined);
    return this.snapshot();
  }
  #notify(changedNamespaces: ServiceSettingsChanged["changedNamespaces"]) {
    for (const listener of this.#listeners) {
      try { listener({ revision: this.revision, changedNamespaces }); } catch { /* Already committed. */ }
    }
  }
  markGood() {
    return this.#serialize(async () => {
      const { tools } = this.current;
      const lastGood = { revision: this.revision, plugins: { ...tools.plugins }, customPluginsDisabled: !!tools.customPluginsDisabled, disabledBundles: this.disabledBundles };
      const next = { ...this.#state, lastGood };
      await replaceJson(this.path, next);
      this.#state = next;
    });
  }
  rollback(expected: string) {
    return this.commit(expected, ["tools"], draft => {
      const good = draft.lastGood;
      if (!good) throw new HostError("NOT_FOUND", "没有可回退的插件组合");
      draft.settings.tools.plugins = { ...good.plugins };
      draft.settings.tools.customPluginsDisabled = good.customPluginsDisabled;
      draft.disabledBundles = [...good.disabledBundles];
      delete draft.pendingBundle;
    });
  }
  #serialize<T>(operation: () => Promise<T>) {
    return this.#enqueue(async () => {
      await this.assertOwned();
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      return operation();
    });
  }
  #enqueue<T>(operation: () => Promise<T>) {
    if (this.#closed) return Promise.reject(new Error("Settings store closed"));
    const next = this.#tail.then(operation);
    this.#tail = next.then(() => {}, () => {});
    return next;
  }
  async dispose() {
    this.#closed = true;
    await this.#tail;
    this.#listeners.clear(); this.#prepare.clear(); this.#secrets.clear();
  }
}
