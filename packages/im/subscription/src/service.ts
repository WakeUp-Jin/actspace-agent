import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  homePath, isSpaceId, SpaceServiceError,
  type ChannelInput, type ChannelStatus, type ChannelView, type ContextTextGetter, type ExternalEvent, type RouteTarget, type RouteTargetsInput,
  type SourceAccount, type SubscriptionSaved, type SourceConfiguration, type SourceDefinition,
  type SourceField, type SourceHealth, type SourceReceiveResult, type SourceRegistration, type SourceRuntimeAccount,
  type SourceTestInput, type SourceTestResult, type SpaceDeliverPort, type SpaceJsonValue, type SubscriptionChange,
  type SubscriptionInput, type SubscriptionPatch, type SubscriptionProposal, type SubscriptionProposalInput, type SubscriptionRecord,
  type SubscriptionService, type SubscriptionStatus, type SubscriptionView, type Unsubscribe,
  type ReplyExternalRequest, type ReplyExternalResult, type ReplyRetryRequest,
} from "@actspace/shared";
import { ChannelReceipts, SpaceEvents, type EventEntry, type EventRow, type StoredReply } from "./events.js";
import { SourceRuntime } from "./runtime.js";
import { SubscriptionStorage, type GlobalSubscriptions, type SourceCursors, type SpaceSubscriptions } from "./storage.js";
import { subscriptionSecretId, type SubscriptionSecrets } from "./service-keys.js";
import { formatExternalEvent, replyFailureText, subscriptionText, type SubscriptionTextName } from "./texts.js";

type SpaceState = { data: SpaceSubscriptions; events: SpaceEvents };
export interface SubscriptionServiceOptions {
  readonly dataRoot: string;
  readonly secrets: SubscriptionSecrets;
  readonly space: SpaceDeliverPort;
  readonly onError?: (message: string) => void;
  /** 渲染给模型看的文字；没有就用 `texts.ts` 里的默认文字。 */
  readonly getText?: ContextTextGetter;
}

export class Subscriptions implements SubscriptionService {
  readonly #storage: SubscriptionStorage;
  #global: GlobalSubscriptions = { schemaVersion: 1, accounts: [] };
  #cursors: SourceCursors = {};
  #spaces = new Map<string, SpaceState>();
  readonly #channelReceipts = new ChannelReceipts();
  #runtimes = new Map<string, SourceRuntime>();
  #statuses = new Map<string, SubscriptionStatus>();
  /** 来源上报的账号健康（V1-07 渠道状态汇总用）；`#kindHealth` 是来源整体的上报，账号没单独上报过时兜底。 */
  #accountHealth = new Map<string, SourceHealth>();
  #kindHealth = new Map<string, SourceHealth>();
  #observers = new Map<string, Set<(change: SubscriptionChange) => void>>();
  #knownSecrets = new Map<string, string>();
  #subscriptionSpace = new Map<string, string>();
  #open?: Promise<void>;
  #tail: Promise<unknown> = Promise.resolve();
  #disposed = false;
  #timer?: ReturnType<typeof setTimeout>;
  #background = new Set<Promise<unknown>>();
  #inFlight = new Map<string, Promise<void>>();

  constructor(private readonly options: SubscriptionServiceOptions) { this.#storage = new SubscriptionStorage(options.dataRoot, options.secrets); }

  open(): Promise<void> {
    this.#open ??= this.#initialize();
    return this.#open;
  }
  async #initialize(): Promise<void> {
    const stored = await this.#storage.readGlobal();
    this.#global = stored;
    this.#cursors = await this.#storage.readCursors();
    let directories: import("node:fs").Dirent[];
    try { directories = await readdir(homePath(this.options.dataRoot, "spaces"), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; directories = []; }
    for (const directory of directories) {
      if (directory.isDirectory() && isSpaceId(directory.name)) await this.#loadSpace(directory.name);
    }
    // 启动对齐：来源已经登记的渠道，托管订阅按渠道记录重算一遍（没登记的等它登记时再对）。
    if (this.#runtimes.size) await this.options.secrets.transact(async () => {
      for (const kind of this.#runtimes.keys()) await this.#alignKind(kind);
    });
    await this.#refresh();
    this.#kick();
  }

  async #loadSpace(spaceId: string): Promise<SpaceState> {
    this.#assertSpaceId(spaceId);
    const existing = this.#spaces.get(spaceId);
    if (existing) return existing;
    const data = await this.#storage.readSpace(spaceId);
    // Startup reads the authoritative archive flag once. Thereafter E calls setSpaceArchived.
    try {
      const record = JSON.parse(await readFile(homePath(this.options.dataRoot, "spaces", spaceId, "space.json"), "utf8")) as { state?: string };
      if (record.state) data.archived = record.state === "archived";
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const events = new SpaceEvents(this.options.dataRoot, spaceId, this.#channelReceipts);
    const received = await events.open(data.subscriptions.map(subscription => subscription.id));
    const state = { data, events };
    this.#spaces.set(spaceId, state);
    for (const subscription of data.subscriptions) {
      this.#subscriptionSpace.set(subscription.id, spaceId);
      const lastEventAt = received.get(subscription.id);
      if (lastEventAt) this.#statuses.set(subscription.id, { state: subscription.enabled ? "stopped" : "disabled", lastEventAt });
    }
    return state;
  }

  readonly #writing = new AsyncLocalStorage<{ active: boolean; refresh: boolean }>();

  /** Enter the subscription queue before the settings queue. A source cursor
   * write already in progress must be able to finish without a lock inversion. */
  serializeWrite<T>(write: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(async () => {
      await this.open();
      if (this.#disposed) throw new Error("Subscription service is disposed");
      const transaction = { active: true, refresh: false };
      try {
        const result = await this.#writing.run(transaction, write);
        transaction.active = false;
        if (transaction.refresh) await this.#refresh();
        return result;
      } finally { transaction.active = false; }
    });
    this.#tail = next.catch(() => undefined);
    return next;
  }

  // RPC writes already own both queues. Internal calls (including Space lifecycle)
  // take the same queues in the same order, without a client revision.
  #configure<T>(action: () => Promise<T>): Promise<T> {
    if (this.#writing.getStore()?.active) return this.#mutate(action);
    return this.serializeWrite(() => this.options.secrets.transact(() => this.#mutate(action)));
  }

  #mutate<T>(action: () => Promise<T>): Promise<T> {
    if (this.#writing.getStore()?.active) {
      // Readers use the same queue. Roll back only configuration and lookup maps,
      // never copy a Space event stream or touch a running source before commit.
      const before = {
        global: this.#global, known: new Map(this.#knownSecrets), statuses: new Map(this.#statuses),
        accounts: new Map(this.#accountHealth), index: new Map(this.#subscriptionSpace),
        records: new Map([...this.#spaces].map(([id, state]) => [id, state.data])),
      };
      this.options.secrets.onAbort(() => {
        this.#global = before.global;
        this.#knownSecrets = before.known;
        this.#statuses = before.statuses;
        this.#accountHealth = before.accounts;
        this.#subscriptionSpace = before.index;
        for (const [id, state] of this.#spaces) {
          const data = before.records.get(id);
          if (data) state.data = data;
          else this.#spaces.delete(id);
        }
      });
      return action().catch(error => {
        if (error instanceof SpaceServiceError) throw error;
        throw new Error("Subscription operation failed");
      });
    }
    const next = this.#tail.then(async () => {
      await this.open();
      if (this.#disposed) throw new Error("Subscription service is disposed");
      return action();
    }).catch(error => {
      if (error instanceof SpaceServiceError) throw error;
      // A Host/source error may include credentials. Never expose its raw message or cause.
      throw new Error("Subscription operation failed");
    });
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async list(spaceId: string): Promise<readonly SubscriptionView[]> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId);
      return state.data.subscriptions.map(subscription => this.#view(subscription));
    });
  }
  create(spaceId: string, input: SubscriptionInput): Promise<SubscriptionSaved> {
    return this.#configure(() => this.#create(spaceId, input));
  }
  async #create(spaceId: string, input: SubscriptionInput, proposalId?: string): Promise<SubscriptionSaved> {
    const state = await this.#loadSpace(spaceId);
    this.#active(state);
    const registration = this.#source(input.source);
    if (isChannelSource(registration.definition)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("createChannel", { source: registration.definition.displayName }));
    this.#account(input.account, input.source);
    const id = `sub_${randomUUID()}`;
    const { value: secret, generated } = await this.#prepareSecret("subscription", id, input.secret, registration.definition.configSchema.filter);
    const filter = this.#fields(input.filter ?? {}, registration.definition.configSchema.filter, secret);
    const record = {
      id, spaceId, name: this.#name(input.name), source: input.source,
      ...(input.account ? { account: input.account } : {}), filter, replyAllowed: input.replyAllowed ?? false,
      enabled: input.enabled ?? true, hasSecret: Boolean(secret), createdAt: new Date().toISOString(), createdBy: input.createdBy ?? "user",
    };
    const data: SpaceSubscriptions = {
      ...state.data, subscriptions: [...state.data.subscriptions, record],
      proposals: proposalId ? state.data.proposals.map(proposal => proposal.id === proposalId ? { ...proposal, status: "approved" } : proposal) : state.data.proposals,
    };
    await this.#persistSecret("subscription", id, secret, () => this.#storage.writeSpace(spaceId, data));
    state.data = data;
    this.#subscriptionSpace.set(id, spaceId);
    this.#emit(spaceId, { type: "list-changed" });
    await this.#refresh();
    return this.#saved(this.#view(record), generated ? secret : undefined);
  }
  update(spaceId: string, subscriptionId: string, patch: SubscriptionPatch): Promise<SubscriptionSaved> {
    return this.#configure(async () => {
      const state = await this.#loadSpace(spaceId);
      const old = this.#subscription(state, subscriptionId);
      this.#assertNotManaged(old);
      const fields = this.#source(old.source).definition.configSchema.filter;
      const account = patch.account ?? old.account;
      this.#account(account, old.source);
      const { value: secret, generated } = await this.#prepareSecret("subscription", old.id, patch.secret, fields);
      const record = {
        ...old, name: patch.name === undefined ? old.name : this.#name(patch.name),
        ...(account ? { account } : {}), filter: this.#fields(patch.filter ?? old.filter, fields, secret),
        enabled: patch.enabled ?? old.enabled, replyAllowed: patch.replyAllowed ?? old.replyAllowed, hasSecret: Boolean(secret),
      };
      const data = { ...state.data, subscriptions: state.data.subscriptions.map(item => item.id === subscriptionId ? record : item) };
      await this.#persistSecret("subscription", old.id, secret, () => this.#storage.writeSpace(spaceId, data));
      state.data = data;
      this.#emit(spaceId, { type: "list-changed" });
      await this.#refresh();
      return this.#saved(this.#view(record), generated ? secret : undefined);
    });
  }
  delete(spaceId: string, subscriptionId: string): Promise<void> {
    return this.#configure(async () => {
      const state = await this.#loadSpace(spaceId);
      this.#assertNotManaged(this.#subscription(state, subscriptionId));
      const data = { ...state.data, subscriptions: state.data.subscriptions.filter(item => item.id !== subscriptionId) };
      await this.#persistSecret("subscription", subscriptionId, undefined, () => this.#storage.writeSpace(spaceId, data));
      state.data = data;
      this.#subscriptionSpace.delete(subscriptionId);
      this.#statuses.delete(subscriptionId);
      this.#emit(spaceId, { type: "list-changed" });
      await this.#refresh();
    });
  }

  sources(): readonly SourceDefinition[] { return structuredClone([...this.#runtimes.values()].map(runtime => runtime.registration.definition)); } // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  registerSource(registration: SourceRegistration): Unsubscribe {
    if (this.#disposed) throw new Error("Subscription service is disposed");
    const { kind } = registration.definition;
    if (!/^[a-z][a-z0-9-]*$/.test(kind) || kind !== registration.plugin.kind || this.#runtimes.has(kind)) {
      throw new SpaceServiceError("CONFLICT", "Source kind is invalid or already registered");
    }
    if (registration.definition.supportsReply !== Boolean(registration.plugin.send)) throw new SpaceServiceError("INVALID_ARGUMENT", "Source reply capability does not match its implementation");
    const runtime = new SourceRuntime(
      { definition: structuredClone(registration.definition), plugin: registration.plugin }, // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
      {
        get: async key => { await this.open(); return structuredClone(this.#cursors[kind]?.[key]); }, // perf-allow: one source cursor
        set: (key, value) => this.#mutate(async () => {
          // A poll started before deletion can finish after the new configuration is live.
          if (this.#orphanedCursor(key) || isDeepStrictEqual(this.#cursors[kind]?.[key], value)) return;
          const next = { ...this.#cursors, [kind]: { ...this.#cursors[kind], [key]: structuredClone(value) } }; // perf-allow: one source cursor
          await this.#storage.writeCursors(next);
          this.#cursors = next;
        }),
        delete: key => this.#mutate(async () => {
          if (!Object.hasOwn(this.#cursors[kind] ?? {}, key)) return;
          const next = { ...this.#cursors, [kind]: { ...this.#cursors[kind] } };
          delete next[kind]![key];
          await this.#storage.writeCursors(next);
          this.#cursors = next;
        }),
      },
      event => this.#receive(kind, event),
      health => this.#report(kind, health),
      () => "Source connection failed; check the source configuration",
    );
    this.#runtimes.set(kind, runtime);
    this.#run(this.#configure(async () => { await this.#alignKind(kind); await this.#refresh(); this.#kick(); }));
    return () => {
      if (this.#runtimes.get(kind) !== runtime) return;
      this.#runtimes.delete(kind);
      runtime.stop();
      this.#run(runtime.dispose());
      this.#report(kind, { state: "stopped" });
    };
  }

  // ---------- 渠道（V1-07）：全局的来源账号 + 默认 Space + 按群 / 仓库指定，背后用托管订阅分流 ----------

  listChannels(): Promise<readonly ChannelView[]> {
    return this.#mutate(async () => this.#global.accounts.map(account => this.#channelView(account)));
  }
  /** 一次保存就是整张表单：没给的 `routes`、`filter` 按默认（空）算，`replyAllowed` 默认打开；只有密钥「不给 = 保持原样」。 */
  saveChannel(input: ChannelInput): Promise<ChannelView> {
    return this.#configure(async () => {
      const registration = this.#source(input.kind);
      const { definition } = registration;
      if (!isChannelSource(definition)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("channelNotSource", { source: definition.displayName }));
      const old = input.id ? this.#global.accounts.find(account => account.id === input.id) : undefined;
      if (input.id && !old) throw new SpaceServiceError("NOT_FOUND", this.#t("channelNotFound"));
      if (old && old.kind !== input.kind) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("channelKindFixed"));
      if (typeof input.spaceId !== "string" || !input.spaceId) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("channelSpaceRequired"));
      this.#assertSpaceId(input.spaceId);
      const id = old?.id ?? `acc_${randomUUID()}`;
      const accountFields = definition.configSchema.account;
      const filterFields = definition.configSchema.filter;
      const { value: secret } = await this.#prepareSecret("account", id, input.secret, accountFields);
      const config = this.#fields(input.config, accountFields, secret);
      const filter = this.#fields(input.filter ?? {}, filterFields, undefined);
      const route = definition.channel?.route;
      if (route?.targets === "source") delete filter[route.field];
      const problem = registration.plugin.validateChannel?.({ config, filter });
      if (problem) throw new SpaceServiceError("INVALID_ARGUMENT", this.#redact(problem, [secret]));
      const routes = this.#channelRoutes(definition, input.spaceId, input.routes ?? {}, filter);
      // 新选的目标 Space 不能是归档的；原来就在用、后来才归档的不拦（归档状态在渠道行上显示）。
      const before = new Set(old ? [old.spaceId, ...Object.values(old.routes)] : []);
      for (const target of new Set([input.spaceId, ...Object.values(routes)])) {
        const state = await this.#loadSpace(target);
        if (state.data.archived && !before.has(target)) throw new SpaceServiceError("ARCHIVED", this.#t("channelSpaceArchived"));
      }
      const now = new Date().toISOString();
      const account: SourceAccount = {
        id, kind: input.kind, name: input.name?.trim() || channelAutoName(definition, config), config, hasSecret: Boolean(secret),
        spaceId: input.spaceId, routes, filter, replyAllowed: input.replyAllowed ?? true,
        createdAt: old?.createdAt ?? now, updatedAt: now,
      };
      const data = { ...this.#global, accounts: [...this.#global.accounts.filter(item => item.id !== id), account] };
      // 统一写入全局渠道、托管订阅和密钥引用。
      await this.#persistSecret("account", id, secret, () => this.#storage.writeGlobal(data)); this.#global = data;
      await this.#syncChannel(id);
      await this.#refresh();
      return this.#channelView(account);
    });
  }
  deleteChannel(channelId: string): Promise<void> {
    return this.#configure(async () => {
      if (!this.#global.accounts.some(account => account.id === channelId)) throw new SpaceServiceError("NOT_FOUND", this.#t("channelNotFound"));
      const data = { ...this.#global, accounts: this.#global.accounts.filter(account => account.id !== channelId) };
      await this.#persistSecret("account", channelId, undefined, () => this.#storage.writeGlobal(data)); this.#global = data;
      await this.#syncChannel(channelId);
      this.#accountHealth.delete(channelId);
      await this.#refresh();
    });
  }
  async routeTargets(input: RouteTargetsInput): Promise<readonly RouteTarget[]> {
    await this.open();
    const registration = this.#source(input.kind);
    const plugin = registration.plugin;
    if (!plugin.routeTargets) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("routeTargetsUnsupported", { source: registration.definition.displayName }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const account = await this.#withSavedSecret(input.kind, input.account);
      const targets = await Promise.race([
        plugin.routeTargets(account),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("读取超时（15 秒），请检查网络后再试。")), 15_000); }),
      ]);
      return targets.map(target => ({ key: target.key, label: target.label }));
    } catch (error) {
      // 来源给的中文原因照样给用户看（比如没有权限该怎么开），但先把凭据抹掉。
      const message = error instanceof Error && error.message ? this.#redact(error.message, [input.account.secret]) : this.#t("routeTargetsFailed");
      throw new SpaceServiceError("INVALID_ARGUMENT", message);
    } finally { if (timer) clearTimeout(timer); }
  }

  /** 旧数据没有这三项；读出来时补上默认值。 */
  #channelView(account: SourceAccount): ChannelView {
    return { ...structuredClone(account), status: this.#channelStatus(account) }; // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  /** 汇总：没选 Space → idle；默认 Space 已归档 → space-archived；其余取这个账号上报的健康（还没上报就是 connecting）。 */
  #channelStatus(account: SourceAccount): ChannelStatus {
    if (!account.spaceId) return { state: "idle" };
    const space = this.#spaces.get(account.spaceId);
    if (!space) return { state: "idle" };
    if (space.data.archived) return { state: "space-archived" };
    if (!this.#runtimes.has(account.kind)) return { state: "error", reason: this.#t("channelSourceMissing") };
    const health = this.#accountHealth.get(account.id) ?? this.#kindHealth.get(account.kind);
    if (!health || health.state === "connecting" || health.state === "stopped") return { state: "connecting" };
    if (health.state === "connected") return { state: "connected" };
    return { state: "error", ...(health.reason ? { reason: this.#redact(health.reason) } : {}) };
  }
  /** 目标 Space 的合法性、去掉和默认 Space 相同的项、没有 `route` 的来源不许带、按字段分流的只留表单里还在的仓库。 */
  #channelRoutes(definition: SourceDefinition, defaultSpace: string, input: Readonly<Record<string, string>>, filter: Readonly<Record<string, SpaceJsonValue>>): Record<string, string> {
    const route = definition.channel?.route;
    const entries = Object.entries(input ?? {});
    if (!entries.length) return {};
    if (!route) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("channelNoRoute", { source: definition.displayName }));
    const listed = route.targets === "field" && Array.isArray(filter[route.field]) ? new Set(filter[route.field] as SpaceJsonValue[]) : undefined;
    const routes: Record<string, string> = {};
    for (const [key, target] of entries) {
      if (!key || typeof target !== "string") throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("filterInvalid", { key: "routes" }));
      this.#assertSpaceId(target);
      if (target === defaultSpace || (listed && !listed.has(key))) continue;
      routes[key] = target;
    }
    return routes;
  }

  /** 这个渠道在每个目标 Space 里该有的那一条托管订阅的过滤条件（V1-07 第 5 节）。没选默认 Space 就一条也没有。 */
  #managedPlan(account: SourceAccount, definition: SourceDefinition): Map<string, Record<string, SpaceJsonValue>> {
    const plan = new Map<string, Record<string, SpaceJsonValue>>();
    if (!account.spaceId) return plan;
    const base = { ...account.filter };
    const route = definition.channel?.route;
    const routed = Object.entries(account.routes).filter(([, target]) => target !== account.spaceId);
    if (!route || !routed.length) { plan.set(account.spaceId, base); return plan; }
    if (route.targets === "source") delete base[route.field];
    const bySpace = new Map<string, string[]>();
    for (const [key, target] of routed) bySpace.set(target, [...(bySpace.get(target) ?? []), key]);
    for (const [target, keys] of bySpace) plan.set(target, { ...base, [route.field]: keys });
    const taken = new Set(routed.map(([key]) => key));
    if (route.targets === "source") {
      // 飞书：默认 Space 收「没被指定的群 + 私聊」，所以排除被指定的群。
      plan.set(account.spaceId, { ...base, [`exclude${route.field.charAt(0).toUpperCase()}${route.field.slice(1)}`]: [...taken] });
    } else {
      // GitHub：默认 Space 收仓库列表里没被指定的；都被指定走了就不建这条。
      const rest = (Array.isArray(base[route.field]) ? base[route.field] as SpaceJsonValue[] : []).filter(key => typeof key !== "string" || !taken.has(key));
      if (rest.length) plan.set(account.spaceId, { ...base, [route.field]: rest });
    }
    return plan;
  }
  /** 按渠道记录重算它的全部托管订阅：该建的建，该改的改，多出来的删。只在保存、删除、`forgetSpace`、启动和来源登记时做，事件进来的路径上不碰。 */
  async #syncChannel(accountId: string): Promise<void> {
    const account = this.#global.accounts.find(item => item.id === accountId);
    let plan = new Map<string, Record<string, SpaceJsonValue>>();
    if (account) {
      const definition = this.#runtimes.get(account.kind)?.registration.definition;
      if (!definition) return; // 来源没装载，算不出分流；它登记时会再对一遍。
      plan = this.#managedPlan(account, definition);
    }
    if (!plan.size) this.#accountHealth.delete(accountId);
    for (const spaceId of plan.keys()) await this.#loadSpace(spaceId);
    for (const [spaceId, state] of this.#spaces) {
      const current = state.data.subscriptions.filter(subscription => subscription.managedBy === accountId);
      const filter = plan.get(spaceId);
      let subscriptions: SubscriptionRecord[];
      if (!account || !filter) {
        if (!current.length) continue;
        subscriptions = state.data.subscriptions.filter(subscription => subscription.managedBy !== accountId);
      } else {
        const kept = current[0];
        const record: SubscriptionRecord = {
          id: kept?.id ?? `sub_${randomUUID()}`, spaceId, name: account.name, source: account.kind, account: account.id, filter,
          replyAllowed: account.replyAllowed, enabled: true, hasSecret: false, createdAt: kept?.createdAt ?? new Date().toISOString(),
          createdBy: kept?.createdBy ?? "user", managedBy: account.id,
        };
        if (kept && current.length === 1 && JSON.stringify(kept) === JSON.stringify(record)) continue;
        subscriptions = state.data.subscriptions.flatMap(subscription => subscription.managedBy !== accountId ? [subscription] : subscription === kept ? [record] : []);
        if (!kept) subscriptions.push(record);
      }
      const keep = new Set(subscriptions.map(subscription => subscription.id));
      const data: SpaceSubscriptions = { ...state.data, subscriptions };
      await this.#storage.writeSpace(spaceId, data);
      state.data = data;
      for (const subscription of current) if (!keep.has(subscription.id)) { this.#subscriptionSpace.delete(subscription.id); this.#statuses.delete(subscription.id); }
      for (const subscription of subscriptions) if (subscription.managedBy === accountId) this.#subscriptionSpace.set(subscription.id, spaceId);
      this.#emit(spaceId, { type: "list-changed" });
    }
  }
  async #alignKind(kind: string): Promise<void> {
    for (const account of this.#global.accounts) if (account.kind === kind) await this.#syncChannel(account.id);
  }
  #assertNotManaged(record: SubscriptionRecord): void {
    if (!record.managedBy) return;
    const channel = this.#global.accounts.find(account => account.id === record.managedBy);
    throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("subscriptionManaged", { name: channel?.name ?? record.name }));
  }
  /** 保存过的渠道没带密钥时用存着的密钥（检查连接、列群都一样）。 */
  async #withSavedSecret(kind: string, account: SourceRuntimeAccount): Promise<SourceRuntimeAccount> {
    if (account.secret || !this.#global.accounts.some(item => item.id === account.id && item.kind === kind)) return account;
    const secret = await this.#getSecret("account", account.id);
    return secret ? { ...account, secret } : account;
  }

  async test(source: string, input: SourceTestInput): Promise<SourceTestResult> {
    await this.open();
    const plugin = this.#source(source).plugin;
    if (!plugin.test) return { ok: false, message: "This source does not support connection tests" };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // perf-allow: one connection-test form, not a journal or history
      const testInput = structuredClone(input);
      if (testInput.account) Object.assign(testInput, { account: await this.#withSavedSecret(source, testInput.account) });
      const result = await Promise.race([
        plugin.test(testInput),
        new Promise<SourceTestResult>(resolve => { timer = setTimeout(() => resolve({ ok: false, message: "Connection test timed out after 15 seconds" }), 15_000); }),
      ]);
      return { ok: result.ok, ...(result.message ? { message: this.#redact(result.message, [input.secret, input.account?.secret]) } : {}) };
    } catch { return { ok: false, message: "Connection test failed; check the source configuration" }; }
    finally { if (timer) clearTimeout(timer); }
  }

  listProposals(spaceId: string): Promise<readonly SubscriptionProposal[]> {
    return this.#mutate(async () => structuredClone((await this.#loadSpace(spaceId)).data.proposals)); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  propose(spaceId: string, input: SubscriptionProposalInput): Promise<SubscriptionProposal> {
    return this.#configure(async () => {
      const state = await this.#loadSpace(spaceId); this.#active(state);
      const definition = this.#source(input.source).definition;
      if (isChannelSource(definition)) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("proposeChannel"));
      const fields = definition.configSchema.filter;
      // Proposals are deliberately partial; no credential or required-field checks until the user completes the form.
      const proposal: SubscriptionProposal = {
        source: input.source, reason: this.#name(input.reason), ...(input.name ? { name: this.#name(input.name) } : {}),
        ...(input.filter ? { filter: this.#fields(input.filter, fields, undefined, true) } : {}),
        ...(input.replyAllowed === undefined ? {} : { replyAllowed: input.replyAllowed }),
        id: `prp_${randomUUID()}`, spaceId, proposedAt: new Date().toISOString(), status: "pending",
      };
      const data = { ...state.data, proposals: [...state.data.proposals, proposal] };
      await this.#storage.writeSpace(spaceId, data); state.data = data;
      this.#emit(spaceId, { type: "proposed", proposal: structuredClone(proposal) }); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
      return structuredClone(proposal); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
    });
  }
  decideProposal(spaceId: string, proposalId: string, decision: { decision: "reject" } | { decision: "approve"; subscription: SubscriptionInput }): Promise<SubscriptionSaved | null> {
    return this.#configure(async () => {
      const state = await this.#loadSpace(spaceId);
      const proposal = state.data.proposals.find(item => item.id === proposalId);
      if (!proposal) throw new SpaceServiceError("NOT_FOUND", "Subscription proposal does not exist");
      if (proposal.status !== "pending") throw new SpaceServiceError("CONFLICT", "Subscription proposal was already decided");
      let result: SubscriptionSaved | null = null;
      if (decision.decision === "approve") {
        if (decision.subscription.source !== proposal.source) throw new SpaceServiceError("INVALID_ARGUMENT", "Approved source must match the proposal");
        result = await this.#create(spaceId, { ...decision.subscription, createdBy: "proposal" }, proposalId);
      }
      const updated: SubscriptionProposal = { ...proposal, status: decision.decision === "approve" ? "approved" : "rejected" };
      const data = { ...state.data, proposals: state.data.proposals.map(item => item.id === proposalId ? updated : item) };
      if (decision.decision === "reject") { await this.#storage.writeSpace(spaceId, data); state.data = data; }
      this.#emit(spaceId, { type: "proposed", proposal: structuredClone(updated) }); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
      return result;
    });
  }

  setSpaceArchived(spaceId: string, archived: boolean): Promise<void> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId);
      const data = { ...state.data, archived };
      await this.#storage.writeSpace(spaceId, data); state.data = data;
      await this.#refresh();
      this.#kick();
    });
  }
  async forgetSpace(spaceId: string): Promise<void> {
    const forgotten = await this.serializeWrite(async () => {
      const state = await this.#loadSpace(spaceId);
      await this.options.secrets.transact(() => this.#mutate(async () => {
        // 渠道先去掉这个 Space：是默认 Space 就清空 `spaceId`，在 `routes` 里的几项删掉；再按渠道记录重算托管订阅。
        const touched = this.#global.accounts.filter(account => account.spaceId === spaceId || Object.values(account.routes).includes(spaceId));
        if (touched.length) {
          const ids = new Set(touched.map(account => account.id));
          const data: GlobalSubscriptions = {
            ...this.#global,
            accounts: this.#global.accounts.map(account => ids.has(account.id) ? withoutSpace(account, spaceId) : account),
          };
          await this.#storage.writeGlobal(data); this.#global = data;
          for (const account of touched) await this.#syncChannel(account.id);
        }
        for (const subscription of state.data.subscriptions) {
          await this.#deleteSecret("subscription", subscription.id);
          this.#subscriptionSpace.delete(subscription.id);
          this.#statuses.delete(subscription.id);
        }
        await this.#storage.forgetSpace(spaceId);
        // The transaction restores the old snapshot on abort. After publication even
        // a failed unlink must leave restore with no subscriptions or proposals.
        state.data = { schemaVersion: 1, archived: true, subscriptions: [], proposals: [] };
        await this.#refresh();
      }));
      return state;
    });

    // No new deliveries can start for the archived, empty Space. Existing sends
    // may need the subscription queue to persist their receipt before settling.
    await Promise.allSettled([...this.#inFlight].filter(([key]) => (JSON.parse(key) as string[])[0] === spaceId).map(([, task]) => task));
    await this.#mutate(async () => {
      if (this.#spaces.get(spaceId) !== forgotten || !forgotten.data.archived) return;
      try {
        await forgotten.events.close();
        await this.#storage.removeEvents(spaceId);
        this.#observers.delete(spaceId);
      } finally {
        // A retry or restore must reopen the log, never reuse a closed writer.
        this.#channelReceipts.forget(forgotten.events.entries);
        this.#spaces.delete(spaceId);
      }
    });
  }
  observe(spaceId: string, listener: (change: SubscriptionChange) => void): Unsubscribe {
    this.#assertSpaceId(spaceId);
    const listeners = this.#observers.get(spaceId) ?? new Set();
    listeners.add(listener); this.#observers.set(spaceId, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.#observers.delete(spaceId); };
  }

  async #receive(kind: string, event: ExternalEvent): Promise<SourceReceiveResult> {
    return this.#mutate(async () => {
      let accepted = false;
      let duplicate = false;
      if (!event.id || !Array.isArray(event.subscriptionIds)) throw new SpaceServiceError("INVALID_ARGUMENT", "External event needs its id and matching subscription ids");
      const targets = new Set(event.subscriptionIds);
      const groups = new Map<string, SpaceState>();
      for (const id of targets) {
        const spaceId = this.#subscriptionSpace.get(id);
        const state = spaceId ? this.#spaces.get(spaceId) : undefined;
        if (state && spaceId && !state.data.archived) groups.set(spaceId, state);
      }
      for (const [spaceId, state] of groups) {
        // The persisted subscription order is creation order, independent of the source's target order.
        const matches = state.data.subscriptions.filter(subscription => targets.has(subscription.id) && subscription.enabled && subscription.source === kind && subscription.account === event.account);
        if (!matches.length) continue;
        // A managed channel routes to one Space. A retry after rerouting still belongs to its original Space.
        // Explicit fan-out retains per-Space dedup so a partial write can be retried.
        const channel = matches[0].managedBy;
        if (state.events.entries.has(event.id) || (channel && targets.size === 1 && this.#channelReceipts.has(channel, event.id))) {
          duplicate = true;
          continue;
        }
        const primary = matches[0];
        const subscriptionIds = matches.map(subscription => subscription.id);
        // perf-allow: snapshot just this incoming event, never the journal or event index
        const snapshot = structuredClone({ ...event, subscriptionIds });
        const row: EventRow = {
          schemaVersion: 1, eventId: event.id, subscriptionId: primary.id, subscriptionIds, at: event.at,
          sender: snapshot.sender, conversation: event.conversation,
          ...(snapshot.replyAddress === undefined ? {} : { replyAddress: snapshot.replyAddress }),
          stage: "stored", event: snapshot,
        };
        await state.events.append(row);
        accepted = true;
        for (const id of subscriptionIds) {
          const current = this.#statuses.get(id) ?? { state: "connected" as const };
          this.#status(spaceId, id, { ...current, lastEventAt: event.at });
        }
      }
      this.#kick();
      return accepted ? "stored" : duplicate ? "duplicate" : "filtered";
    });
  }

  replyExternal(request: ReplyExternalRequest): Promise<ReplyExternalResult> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(request.spaceId); this.#active(state);
      const entry = state.events.entries.get(request.eventId);
      if (!entry) throw new SpaceServiceError("NOT_FOUND", this.#t("replyEventNotFound"));
      const subscription = this.#subscription(state, entry.record.subscriptionId);
      const source = this.#source(subscription.source);
      if (!subscription.enabled || !subscription.replyAllowed || !source.plugin.send) throw new SpaceServiceError("REPLY_NOT_ALLOWED", this.#t("replyNotAllowed"));
      if (!request.text.trim()) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("replyEmpty"));
      if (entry.reply && entry.reply.text === request.text) return { entry, reply: entry.reply };
      if (entry.reply?.state === "pending") throw new SpaceServiceError("CONFLICT", this.#t("replyPending"));
      const reply: StoredReply = { id: `rpl_${randomUUID()}`, text: request.text, attempt: 0, state: "pending" };
      await this.#appendReply(request.spaceId, state, entry, reply);
      this.#kick();
      return { entry, reply };
    }).then(({ entry, reply }) => this.#sentResult(entry, reply));
  }

  /**
   * Retry a failed reply from the UI. Only a final-failed reply can be retried; it keeps its id so the source
   * dedups, and starts a fresh 3-attempt cycle. A sent or still-sending reply is refused with the reason.
   */
  retryReply(request: ReplyRetryRequest): Promise<ReplyExternalResult> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(request.spaceId); this.#active(state);
      const entry = state.events.entries.get(request.eventId);
      if (!entry) throw new SpaceServiceError("NOT_FOUND", this.#t("replyEventNotFound"));
      const subscription = this.#subscription(state, entry.record.subscriptionId);
      const source = this.#source(subscription.source);
      if (!subscription.enabled || !subscription.replyAllowed || !source.plugin.send) throw new SpaceServiceError("REPLY_NOT_ALLOWED", this.#t("replyNotAllowed"));
      const reply = entry.reply;
      if (!reply) throw new SpaceServiceError("CONFLICT", this.#t("replyRetryNone"));
      if (reply.state === "sent") throw new SpaceServiceError("CONFLICT", this.#t("replyRetrySent"));
      if (reply.state === "pending") throw new SpaceServiceError("CONFLICT", this.#t("replyPending"));
      const { error: _error, retryAt: _retryAt, notified: _notified, ...kept } = reply;
      const next: StoredReply = { ...kept, attempt: 0, state: "pending" };
      await this.#appendReply(request.spaceId, state, entry, next);
      this.#kick();
      return { entry, reply: next };
    }).then(({ entry, reply }) => this.#sentResult(entry, reply));
  }

  async #sentResult(entry: EventEntry, reply: StoredReply): Promise<ReplyExternalResult> {
    // The Space can be removed while another delivery drains. Keep this one
    // entry, which receives the durable result, without looking up the Space again.
    await this.flushPending();
    return this.#replyResult(entry.reply?.id === reply.id ? entry.reply : reply);
  }

  /** Explicit drain is also used by integration tests and Host recovery. Timers call the same path. */
  async flushPending(): Promise<void> {
    await this.open();
    if (this.#disposed) return;
    const tasks: Promise<unknown>[] = [];
    for (const [spaceId, state] of this.#spaces) {
      if (state.data.archived) continue;
      for (const key of state.events.pending) {
        const entry = state.events.entries.get(key)!;
        const subscription = state.data.subscriptions.find(item => item.id === entry.record.subscriptionId);
        if (!subscription?.enabled) continue;
        const flightKey = JSON.stringify([spaceId, key]);
        const existing = this.#inFlight.get(flightKey);
        if (existing) { tasks.push(existing); continue; }
        const task = this.#processEntry(spaceId, state, entry).finally(() => this.#inFlight.delete(flightKey));
        this.#inFlight.set(flightKey, task);
        tasks.push(task);
      }
    }
    await Promise.allSettled(tasks);
    this.#schedule();
  }
  async #processEntry(spaceId: string, state: SpaceState, entry: EventEntry): Promise<void> {
    const subscription = state.data.subscriptions.find(item => item.id === entry.record.subscriptionId);
    if (!subscription) return;
    if (!entry.delivered && entry.event) {
      await this.options.space.deliver({
        kind: "external", spaceId, source: subscription.source,
        subscriptionId: subscription.id, subscriptionName: subscription.name, event: entry.event, text: formatExternalEvent(subscription.source, subscription.name, entry.event, this.options.getText),
      });
      await state.events.append(state.events.row(entry, "delivered"));
    }
    const reply = entry.reply;
    if (!reply || reply.notified || (reply.retryAt && reply.retryAt > Date.now())) return;
    if (reply.state === "pending") {
      // Source plugins register after this global service opens. A missing plugin is not a failed send.
      if (!this.#runtimes.has(subscription.source)) return;
      let next: StoredReply;
      try {
        if (!subscription.replyAllowed || state.data.archived || !subscription.enabled) throw new Error("Reply is no longer allowed");
        const plugin = this.#source(subscription.source).plugin;
        if (!plugin.send) throw new Error("Source does not support replies");
        const sent = await plugin.send({
          replyId: reply.id, eventId: entry.record.eventId, subscriptionId: subscription.id,
          conversation: entry.record.conversation, replyAddress: entry.record.replyAddress,
          text: reply.text, account: subscription.account ? await this.#runtimeAccount(subscription.account) : undefined,
        });
        next = sent === "gone"
          ? { ...reply, attempt: reply.attempt + 1, state: "failed", error: "Original message no longer exists", retryAt: undefined }
          : { ...reply, attempt: reply.attempt + 1, state: "sent", error: undefined, retryAt: undefined };
      } catch {
        const attempt = reply.attempt + 1;
        next = {
          ...reply, attempt, state: attempt < 3 ? "pending" : "failed", error: "External reply failed; check the source connection",
          retryAt: attempt < 3 ? Date.now() + (attempt === 1 ? 5_000 : 300_000) : undefined,
        };
      }
      // A journal failure must not be mistaken for a send failure or produce a false success.
      await this.#appendReply(spaceId, state, entry, next);
    }
    const latest = entry.reply!;
    if (latest.state === "pending") return;
    if (latest.state === "sent") {
      await this.options.space.deliver({ kind: "reply", spaceId, subscriptionId: subscription.id, source: subscription.source, eventId: entry.record.eventId, text: latest.text });
    } else {
      await this.options.space.deliver({
        kind: "agent", spaceId, from: { kind: "external", source: subscription.source }, to: [{ kind: "coordinator" }],
        text: replyFailureText(entry.record.eventId, this.options.getText),
      });
    }
    await this.#appendReply(spaceId, state, entry, { ...latest, notified: true });
  }
  async #appendReply(spaceId: string, state: SpaceState, entry: EventEntry, reply: StoredReply): Promise<void> {
    const stage = reply.state === "pending" ? "reply-pending" : reply.state === "sent" ? "replied" : "reply-failed";
    const changed = entry.record.stage !== stage || entry.reply?.error !== reply.error;
    await state.events.append(state.events.row(entry, stage, reply));
    if (changed) this.#emit(spaceId, { type: "reply", subscriptionId: entry.record.subscriptionId, eventId: entry.record.eventId, stage, ...(reply.error ? { error: reply.error } : {}) });
  }
  #replyResult(reply: StoredReply): ReplyExternalResult { return { replyId: reply.id, state: reply.state, ...(reply.error ? { error: reply.error } : {}) }; }
  #kick(): void { if (!this.#disposed) this.#run(this.flushPending()); }
  #run(task: Promise<unknown>): void {
    const caught = task.catch(() => undefined);
    this.#background.add(caught);
    void caught.finally(() => this.#background.delete(caught));
  }
  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#disposed) return;
    let due = Infinity;
    for (const state of this.#spaces.values()) {
      if (state.data.archived) continue;
      for (const key of state.events.pending) {
        const entry = state.events.entries.get(key)!;
        if (!state.data.subscriptions.some(item => item.id === entry.record.subscriptionId && item.enabled)) continue;
        due = Math.min(due, entry.reply?.retryAt ?? Date.now() + 5_000);
      }
    }
    if (Number.isFinite(due)) {
      this.#timer = setTimeout(() => this.#kick(), Math.max(1_000, due - Date.now()));
      this.#timer.unref();
    }
  }

  // A key of the form <name>:<subscription id> belongs to that subscription.
  // Account cursors, reply receipts and source-wide settings have other lifetimes.
  #orphanedCursor(key: string): boolean {
    const id = /^[^:]+:(sub_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(key)?.[1];
    return id !== undefined && !this.#subscriptionSpace.has(id);
  }

  async #pruneCursors(): Promise<void> {
    const next = { ...this.#cursors };
    let changed = false;
    for (const [kind, entries] of Object.entries(this.#cursors)) {
      const stale = Object.keys(entries).filter(key => this.#orphanedCursor(key));
      if (!stale.length) continue;
      changed = true;
      next[kind] = { ...entries };
      for (const key of stale) delete next[kind][key];
    }
    if (!changed) return;
    await this.#storage.writeCursors(next);
    this.#cursors = next;
  }

  async #refresh(): Promise<void> {
    const transaction = this.#writing.getStore();
    if (transaction?.active) { transaction.refresh = true; return; }
    // The settings writer has already published. Each follow-up is retried from
    // the authoritative configuration on the next refresh, including at startup.
    await this.#refreshSources().catch(() => this.#diagnose("Subscription source refresh failed"));
    await this.#pruneCursors().catch(() => this.#diagnose("Subscription cursor cleanup failed"));
  }

  #diagnose(message: string): void {
    // Never forward credentials, paths or raw source errors to the logger.
    try { this.options.onError?.(message); } catch { /* Logging cannot undo a committed write. */ }
  }

  async #refreshSources(): Promise<void> {
    for (const [kind, runtime] of this.#runtimes) {
      const subscriptions: SourceConfiguration["subscriptions"][number][] = [];
      const accounts = new Map<string, SourceRuntimeAccount>();
      for (const [spaceId, state] of this.#spaces) {
        for (const subscription of state.data.subscriptions) {
          if (subscription.source !== kind) continue;
          if (!subscription.enabled || state.data.archived) {
            this.#status(spaceId, subscription.id, { state: subscription.enabled ? "stopped" : "disabled" }); continue;
          }
          if (subscription.account && !this.#global.accounts.some(item => item.id === subscription.account)) { this.#status(spaceId, subscription.id, { state: "stopped", reason: this.#t("channelNotFound") }); continue; }
          const account = subscription.account ? await this.#runtimeAccount(subscription.account) : undefined;
          if (account) accounts.set(account.id, account);
          const secret = await this.#getSecret("subscription", subscription.id);
          subscriptions.push({
            id: subscription.id, spaceId, name: subscription.name, account: subscription.account,
            filter: structuredClone(subscription.filter), replyAllowed: subscription.replyAllowed, ...(secret ? { secret } : {}), // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
          });
          if (!this.#statuses.has(subscription.id) || ["stopped", "disabled"].includes(this.#statuses.get(subscription.id)!.state)) this.#status(spaceId, subscription.id, { state: "connecting" });
        }
      }
      // Registering or editing an unrelated source must not reset poll timers or reconnect healthy accounts.
      const next = { accounts: [...accounts.values()], subscriptions };
      if (!isDeepStrictEqual(runtime.configuration, next)) runtime.update(deepFreeze(next));
    }
    for (const [spaceId, state] of this.#spaces) for (const subscription of state.data.subscriptions) {
      if (!subscription.enabled || state.data.archived) this.#status(spaceId, subscription.id, { state: subscription.enabled ? "stopped" : "disabled" });
      else if (!this.#runtimes.has(subscription.source)) this.#status(spaceId, subscription.id, { state: "stopped", reason: "Source plugin is not registered" });
    }
  }
  #report(kind: string, health: SourceHealth): void {
    if (health.accountId) this.#accountHealth.set(health.accountId, health);
    else if (!health.subscriptionId) this.#kindHealth.set(kind, health);
    for (const [spaceId, state] of this.#spaces) for (const subscription of state.data.subscriptions) {
      if (subscription.source !== kind || !subscription.enabled || state.data.archived || (health.subscriptionId && subscription.id !== health.subscriptionId) || (health.accountId && subscription.account !== health.accountId)) continue;
      this.#status(spaceId, subscription.id, { state: health.state, ...(health.reason ? { reason: this.#redact(health.reason) } : {}) });
    }
  }
  #status(spaceId: string, id: string, status: SubscriptionStatus): void {
    const previous = this.#statuses.get(id);
    const next = { ...status, ...(status.lastEventAt ?? previous?.lastEventAt ? { lastEventAt: status.lastEventAt ?? previous?.lastEventAt } : {}) };
    if (previous?.state === next.state && previous?.reason === next.reason && previous?.lastEventAt === next.lastEventAt) return;
    this.#statuses.set(id, next); this.#emit(spaceId, { type: "status", subscriptionId: id, status: structuredClone(next) }); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  #emit(spaceId: string, change: SubscriptionChange): void {
    this.options.secrets.afterCommit(() => this.#notify(spaceId, change));
  }
  #notify(spaceId: string, change: SubscriptionChange) {
    for (const listener of this.#observers.get(spaceId) ?? []) { try { listener(structuredClone(change)); } catch { /* Observers cannot invalidate durable writes. */ } } // perf-allow: copy one event or notification only; independent of journal length
  }
  #view(record: SpaceSubscriptions["subscriptions"][number]): SubscriptionView {
    const endpoint = this.#endpoint(record);
    return structuredClone({ ...record, status: this.#statuses.get(record.id) ?? { state: record.enabled ? "stopped" : "disabled" }, ...(endpoint ? { endpoint } : {}) }); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  /** Local address a self-listening source (webhook) currently serves this subscription on; never contains the signing secret. */
  #endpoint(record: SpaceSubscriptions["subscriptions"][number]): string | undefined {
    if (!record.enabled) return undefined;
    try { return this.#runtimes.get(record.source)?.registration.plugin.endpoint?.(record.id); } catch { return undefined; }
  }
  #t(name: SubscriptionTextName, variables?: Record<string, string>): string {
    return subscriptionText(name, variables, this.options.getText);
  }
  #source(kind: string): SourceRegistration {
    const runtime = this.#runtimes.get(kind);
    if (!runtime) throw new SpaceServiceError("SOURCE_UNKNOWN", this.#t("sourceUnknown", { source: kind }));
    return runtime.registration;
  }
  #subscription(state: SpaceState, id: string): SpaceSubscriptions["subscriptions"][number] {
    const record = state.data.subscriptions.find(item => item.id === id);
    if (!record) throw new SpaceServiceError("NOT_FOUND", this.#t("subscriptionGone"));
    return record;
  }
  #account(id: string | undefined, kind: string): void {
    if (!id && this.#source(kind).definition.configSchema.account.some(field => field.required)) throw new SpaceServiceError("INVALID_ARGUMENT", "A source account is required");
    if (id && !this.#global.accounts.some(account => account.id === id && account.kind === kind)) throw new SpaceServiceError("INVALID_ARGUMENT", "Source account does not match this source");
  }
  async #runtimeAccount(id: string): Promise<SourceRuntimeAccount> {
    const account = this.#global.accounts.find(item => item.id === id);
    if (!account) throw new SpaceServiceError("NOT_FOUND", "Source account does not exist");
    const secret = await this.#getSecret("account", id);
    return { id, name: account.name, config: structuredClone(account.config), ...(secret ? { secret } : {}) }; // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  async #getSecret(scope: "account" | "subscription", id: string): Promise<string | undefined> {
    const key = subscriptionSecretId(scope, id);
    const value = await this.options.secrets.get(key);
    if (value) this.#knownSecrets.set(key, value); else this.#knownSecrets.delete(key);
    return value;
  }
  /** `generated`: this call made the secret up (the only time its plaintext may leave this service, in the result of the same call). */
  async #prepareSecret(scope: "account" | "subscription", id: string, input: string | undefined, fields: readonly SourceField[]): Promise<{ readonly value: string | undefined; readonly generated: boolean }> {
    let value = input === undefined ? await this.#getSecret(scope, id) : input || undefined;
    let generated = false;
    if (!value && fields.some(field => field.type === "secret" && field.generate)) { value = randomBytes(32).toString("hex"); generated = true; }
    return { value, generated };
  }
  /** One-time plaintext for the caller of this single operation; never stored on the record, never emitted as an event. */
  #saved<T extends object>(value: T, generated: string | undefined): T & { readonly generatedSecret?: string } {
    return generated ? { ...value, generatedSecret: generated } : value;
  }
  async #persistSecret(scope: "account" | "subscription", id: string, value: string | undefined, write: () => Promise<void>): Promise<void> {
    const key = subscriptionSecretId(scope, id);
    const previous = await this.#getSecret(scope, id);
    const save = async (secret: string | undefined) => {
      if (secret) { await this.options.secrets.set(key, secret); this.#knownSecrets.set(key, secret); }
      else { await this.options.secrets.delete(key); this.#knownSecrets.delete(key); }
    };
    if (value !== previous) await save(value);
    try { await write(); }
    catch (error) { if (value !== previous) await save(previous); throw error; }
  }
  async #deleteSecret(scope: "account" | "subscription", id: string): Promise<void> {
    const key = subscriptionSecretId(scope, id);
    await this.options.secrets.delete(key); this.#knownSecrets.delete(key);
  }
  #fields(input: Readonly<Record<string, SpaceJsonValue>>, fields: readonly SourceField[], secret?: string, partial = false): Record<string, SpaceJsonValue> {
    const result = structuredClone(input) as Record<string, SpaceJsonValue>; // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
    for (const field of fields) {
      if (field.type === "secret") {
        if (field.key in result) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("filterSecret"));
        if (!partial && field.required && !secret) throw new SpaceServiceError("INVALID_ARGUMENT", "A source credential is required");
        continue;
      }
      if (result[field.key] === undefined && field.default !== undefined) result[field.key] = structuredClone(field.default); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
      const value = result[field.key];
      if (!partial && field.required && (value === undefined || value === "" || (Array.isArray(value) && !value.length))) throw new SpaceServiceError("INVALID_ARGUMENT", `Required source field is missing or empty: ${field.key}`);
      if (value === undefined) continue;
      const valid = field.type === "number" ? typeof value === "number" && Number.isFinite(value)
        : field.type === "boolean" ? typeof value === "boolean"
        : field.type === "list" ? Array.isArray(value)
        : typeof value === "string" && (field.type !== "select" || !field.options || field.options.some(option => option.value === value));
      if (!valid) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("filterInvalid", { key: field.key }));
    }
    return result;
  }
  #redact(message: string, extra: readonly (string | undefined)[] = []): string {
    let result = message;
    for (const secret of [...this.#knownSecrets.values(), ...extra].filter((value): value is string => Boolean(value)).sort((a, b) => b.length - a.length)) result = result.split(secret).join("[redacted]");
    return result;
  }
  #name(value: string): string { if (!value?.trim()) throw new SpaceServiceError("INVALID_ARGUMENT", this.#t("nameRequired")); return value.trim(); }
  #active(state: SpaceState): void { if (state.data.archived) throw new SpaceServiceError("ARCHIVED", this.#t("spaceArchived")); }
  #assertSpaceId(id: string): void { if (!isSpaceId(id) || !/^spc_[A-Za-z0-9_-]+$/.test(id)) throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid Space id"); }

  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    await Promise.allSettled([...this.#runtimes.values()].map(runtime => runtime.dispose()));
    await this.#tail;
    await Promise.allSettled([...this.#background]);
    await Promise.all([...this.#spaces.values()].map(state => state.events.close()));
    this.#channelReceipts.clear();
    this.#runtimes.clear(); this.#spaces.clear(); this.#knownSecrets.clear(); this.#observers.clear(); this.#statuses.clear(); this.#subscriptionSpace.clear(); this.#accountHealth.clear(); this.#kindHealth.clear();
  }
}

/** 有账号字段的来源就是渠道（V1-07 第 2 节），不另设标记。 */
function isChannelSource(definition: SourceDefinition): boolean { return definition.configSchema.account.length > 0; }
/** Space 被删：是默认 Space 就清空 `spaceId`，在 `routes` 里的项删掉。 */
function withoutSpace(account: SourceAccount, spaceId: string): SourceAccount {
  const { spaceId: current, ...rest } = account;
  return {
    ...rest, ...(current && current !== spaceId ? { spaceId: current } : {}),
    routes: Object.fromEntries(Object.entries(account.routes).filter(([, target]) => target !== spaceId)),
    updatedAt: new Date().toISOString(),
  };
}
/**
 * 自动名字「{来源名} · {标识}」（C6）。标识取 `channel.nameFrom` 指的账号字段；字段名以 Id 结尾的（飞书的 appId）是一长串
 * 不透明编号，只取前 8 位，邮箱、用户名这类照原样放。取不到标识就只用来源名。
 */
export function channelAutoName(definition: SourceDefinition, config: Readonly<Record<string, SpaceJsonValue>>): string {
  const key = definition.channel?.nameFrom;
  const raw = key ? config[key] : undefined;
  let value = typeof raw === "string" ? raw.trim() : "";
  if (key && /id$/i.test(key) && value.length > 8) value = value.slice(0, 8);
  return value ? `${definition.displayName} · ${value}` : definition.displayName;
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); }
  return value;
}
export function createSubscriptionService(options: SubscriptionServiceOptions): Subscriptions { return new Subscriptions(options); }
