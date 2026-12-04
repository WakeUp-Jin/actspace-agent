import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import {
  homePath, isSpaceId, SpaceServiceError,
  type ContextTextGetter, type ExternalEvent, type SourceAccount, type SourceAccountInput, type SourceAccountSaved, type SubscriptionSaved, type SourceConfiguration, type SourceDefinition,
  type SourceField, type SourceHealth, type SourceReceiveResult, type SourceRegistration, type SourceRuntimeAccount,
  type SourceTestInput, type SourceTestResult, type SpaceDeliverPort, type SpaceJsonValue, type SubscriptionChange,
  type SubscriptionInput, type SubscriptionPatch, type SubscriptionProposal, type SubscriptionProposalInput,
  type SubscriptionService, type SubscriptionStatus, type SubscriptionView, type Unsubscribe,
  type ReplyExternalRequest, type ReplyExternalResult, type ReplyRetryRequest,
} from "@actspace/shared";
import { SpaceEvents, type EventEntry, type EventRow, type StoredReply } from "./events.js";
import { SourceRuntime } from "./runtime.js";
import { SubscriptionStorage, type GlobalSubscriptions, type SpaceSubscriptions } from "./storage.js";
import { subscriptionSecretId, type SubscriptionSecrets } from "./service-keys.js";
import { formatExternalEvent, replyFailureText, subscriptionText, type SubscriptionTextName } from "./texts.js";

type SpaceState = { data: SpaceSubscriptions; events: SpaceEvents };
export interface SubscriptionServiceOptions {
  readonly dataRoot: string;
  readonly secrets: SubscriptionSecrets;
  readonly space: SpaceDeliverPort;
  /** 渲染给模型看的文字；没有就用 `texts.ts` 里的默认文字。 */
  readonly getText?: ContextTextGetter;
}

export class Subscriptions implements SubscriptionService {
  readonly #storage: SubscriptionStorage;
  #global: GlobalSubscriptions = { schemaVersion: 1, accounts: [], sourceState: {} };
  #spaces = new Map<string, SpaceState>();
  #runtimes = new Map<string, SourceRuntime>();
  #statuses = new Map<string, SubscriptionStatus>();
  #observers = new Map<string, Set<(change: SubscriptionChange) => void>>();
  #knownSecrets = new Map<string, string>();
  #subscriptionSpace = new Map<string, string>();
  #open?: Promise<void>;
  #tail: Promise<unknown> = Promise.resolve();
  #disposed = false;
  #timer?: ReturnType<typeof setTimeout>;
  #background = new Set<Promise<unknown>>();
  #inFlight = new Map<string, Promise<void>>();

  constructor(private readonly options: SubscriptionServiceOptions) { this.#storage = new SubscriptionStorage(options.dataRoot); }

  open(): Promise<void> {
    this.#open ??= this.#initialize();
    return this.#open;
  }
  async #initialize(): Promise<void> {
    this.#global = await this.#storage.readGlobal();
    let directories: import("node:fs").Dirent[];
    try { directories = await readdir(homePath(this.options.dataRoot, "spaces"), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; directories = []; }
    for (const directory of directories) {
      if (directory.isDirectory() && isSpaceId(directory.name)) await this.#loadSpace(directory.name);
    }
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
    const events = new SpaceEvents(this.options.dataRoot, spaceId);
    await events.open();
    const state = { data, events };
    this.#spaces.set(spaceId, state);
    for (const subscription of data.subscriptions) this.#subscriptionSpace.set(subscription.id, spaceId);
    return state;
  }

  #mutate<T>(action: () => Promise<T>): Promise<T> {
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
    return this.#mutate(() => this.#create(spaceId, input));
  }
  async #create(spaceId: string, input: SubscriptionInput, proposalId?: string): Promise<SubscriptionSaved> {
    const state = await this.#loadSpace(spaceId);
    this.#active(state);
    const registration = this.#source(input.source);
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
    await this.#refresh();
    return this.#saved(this.#view(record), generated ? secret : undefined);
  }
  update(spaceId: string, subscriptionId: string, patch: SubscriptionPatch): Promise<SubscriptionSaved> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId);
      const old = this.#subscription(state, subscriptionId);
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
      await this.#refresh();
      return this.#saved(this.#view(record), generated ? secret : undefined);
    });
  }
  delete(spaceId: string, subscriptionId: string): Promise<void> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId);
      this.#subscription(state, subscriptionId);
      const data = { ...state.data, subscriptions: state.data.subscriptions.filter(item => item.id !== subscriptionId) };
      await this.#persistSecret("subscription", subscriptionId, undefined, () => this.#storage.writeSpace(spaceId, data));
      state.data = data;
      this.#subscriptionSpace.delete(subscriptionId);
      this.#statuses.delete(subscriptionId);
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
        get: async key => { await this.open(); return structuredClone(this.#global.sourceState[kind]?.[key]); }, // perf-allow: source cursor/configuration API; no session or event history
        set: (key, value) => this.#mutate(async () => {
          const data = { ...this.#global, sourceState: { ...this.#global.sourceState, [kind]: { ...this.#global.sourceState[kind], [key]: structuredClone(value) } } }; // perf-allow: source cursor/configuration API; no session or event history
          await this.#storage.writeGlobal(data); this.#global = data;
        }),
        delete: key => this.#mutate(async () => {
          const sourceState = { ...this.#global.sourceState[kind] }; delete sourceState[key];
          const data = { ...this.#global, sourceState: { ...this.#global.sourceState, [kind]: sourceState } };
          await this.#storage.writeGlobal(data); this.#global = data;
        }),
      },
      event => this.#receive(kind, event),
      health => this.#report(kind, health),
      () => "Source connection failed; check the source configuration",
    );
    this.#runtimes.set(kind, runtime);
    this.#run(this.#mutate(async () => { await this.#refresh(); this.#kick(); }));
    return () => {
      if (this.#runtimes.get(kind) !== runtime) return;
      this.#runtimes.delete(kind);
      runtime.stop();
      this.#run(runtime.dispose());
      this.#report(kind, { state: "stopped" });
    };
  }

  listAccounts(): Promise<readonly SourceAccount[]> {
    return this.#mutate(async () => structuredClone(this.#global.accounts)); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
  }
  saveAccount(input: SourceAccountInput): Promise<SourceAccountSaved> {
    return this.#mutate(async () => {
      const fields = this.#source(input.kind).definition.configSchema.account;
      const old = input.id ? this.#global.accounts.find(account => account.id === input.id) : undefined;
      if (input.id && !old) throw new SpaceServiceError("NOT_FOUND", "Source account does not exist");
      if (old && old.kind !== input.kind) throw new SpaceServiceError("INVALID_ARGUMENT", "Source account kind cannot change");
      const id = old?.id ?? `acc_${randomUUID()}`;
      const { value: secret, generated } = await this.#prepareSecret("account", id, input.secret, fields);
      const now = new Date().toISOString();
      const account: SourceAccount = {
        id, kind: input.kind, name: this.#name(input.name), config: this.#fields(input.config, fields, secret),
        hasSecret: Boolean(secret), createdAt: old?.createdAt ?? now, updatedAt: now,
      };
      const data = { ...this.#global, accounts: [...this.#global.accounts.filter(item => item.id !== id), account] };
      await this.#persistSecret("account", id, secret, () => this.#storage.writeGlobal(data)); this.#global = data;
      await this.#refresh();
      return this.#saved(structuredClone(account), generated ? secret : undefined); // perf-allow: configuration CRUD or public snapshot; not a per-request journal clone
    });
  }
  deleteAccount(accountId: string): Promise<void> {
    return this.#mutate(async () => {
      if (!this.#global.accounts.some(account => account.id === accountId)) throw new SpaceServiceError("NOT_FOUND", "Source account does not exist");
      for (const state of this.#spaces.values()) {
        if (state.data.subscriptions.some(subscription => subscription.account === accountId)) throw new SpaceServiceError("CONFLICT", "Source account is still used by a subscription");
      }
      const data = { ...this.#global, accounts: this.#global.accounts.filter(account => account.id !== accountId) };
      await this.#persistSecret("account", accountId, undefined, () => this.#storage.writeGlobal(data)); this.#global = data;
      await this.#refresh();
    });
  }

  async test(source: string, input: SourceTestInput): Promise<SourceTestResult> {
    await this.open();
    const plugin = this.#source(source).plugin;
    if (!plugin.test) return { ok: false, message: "This source does not support connection tests" };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // perf-allow: one connection-test form, not a journal or history
      const testInput = structuredClone(input);
      if (testInput.account && !testInput.account.secret && this.#global.accounts.some(account => account.id === testInput.account?.id && account.kind === source)) {
        const secret = await this.#getSecret("account", testInput.account.id);
        Object.assign(testInput, { account: { ...testInput.account, ...(secret ? { secret } : {}) } });
      }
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
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId); this.#active(state);
      const fields = this.#source(input.source).definition.configSchema.filter;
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
    return this.#mutate(async () => {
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
  forgetSpace(spaceId: string): Promise<void> {
    return this.#mutate(async () => {
      const state = await this.#loadSpace(spaceId);
      state.data.archived = true;
      await this.#refresh();
      for (const subscription of state.data.subscriptions) {
        await this.#deleteSecret("subscription", subscription.id);
        this.#subscriptionSpace.delete(subscription.id);
        this.#statuses.delete(subscription.id);
      }
      // Drain deliveries that started before archive before closing/removing their log.
      await Promise.allSettled([...this.#inFlight].filter(([key]) => (JSON.parse(key) as string[])[0] === spaceId).map(([, task]) => task));
      await state.events.close();
      await this.#storage.forgetSpace(spaceId);
      this.#spaces.delete(spaceId);
      this.#observers.delete(spaceId);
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
        if (state.events.entries.has(event.id)) { duplicate = true; continue; }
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
      if (entry.reply && entry.reply.text === request.text) return this.#replyResult(entry.reply);
      if (entry.reply?.state === "pending") throw new SpaceServiceError("CONFLICT", this.#t("replyPending"));
      const reply: StoredReply = { id: `rpl_${randomUUID()}`, text: request.text, attempt: 0, state: "pending" };
      await this.#appendReply(request.spaceId, state, entry, reply);
      this.#kick();
      return this.#replyResult(reply);
    }).then(async result => {
      // Attempt the initial send immediately, but never wait through the retry delays.
      await this.flushPending();
      const state = this.#spaces.get(request.spaceId);
      const entry = state?.events.entries.get(request.eventId);
      return entry?.reply?.id === result.replyId ? this.#replyResult(entry.reply) : result;
    });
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
      return this.#replyResult(next);
    }).then(async result => {
      await this.flushPending();
      const entry = this.#spaces.get(request.spaceId)?.events.entries.get(request.eventId);
      return entry?.reply?.id === result.replyId ? this.#replyResult(entry.reply) : result;
    });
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

  async #refresh(): Promise<void> {
    for (const [kind, runtime] of this.#runtimes) {
      const subscriptions: SourceConfiguration["subscriptions"][number][] = [];
      const accounts = new Map<string, SourceRuntimeAccount>();
      for (const [spaceId, state] of this.#spaces) {
        for (const subscription of state.data.subscriptions) {
          if (subscription.source !== kind) continue;
          if (!subscription.enabled || state.data.archived) {
            this.#status(spaceId, subscription.id, { state: subscription.enabled ? "stopped" : "disabled" }); continue;
          }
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
      runtime.update(deepFreeze({ accounts: [...accounts.values()], subscriptions }));
    }
    for (const [spaceId, state] of this.#spaces) for (const subscription of state.data.subscriptions) {
      if (!subscription.enabled || state.data.archived) this.#status(spaceId, subscription.id, { state: subscription.enabled ? "stopped" : "disabled" });
      else if (!this.#runtimes.has(subscription.source)) this.#status(spaceId, subscription.id, { state: "stopped", reason: "Source plugin is not registered" });
    }
  }
  #report(kind: string, health: SourceHealth): void {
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
    this.#runtimes.clear(); this.#spaces.clear(); this.#knownSecrets.clear(); this.#observers.clear(); this.#statuses.clear(); this.#subscriptionSpace.clear();
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); }
  return value;
}
export function createSubscriptionService(options: SubscriptionServiceOptions): Subscriptions { return new Subscriptions(options); }
