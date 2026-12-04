import { HarnessGenerations, recordFallback, currentHarnessCommit, forgetHarnessCommit, publishHarnessCommit, type HarnessCandidate, type HarnessLease, type HarnessMountRequest, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { homePath } from "@actspace/shared";
import { serviceKey, type PluginArtifact } from "@actspace/cordis-adapter";
import { resolveHarnessPatch } from "@actspace/composition";
import { DEFAULT_IDLE_UNLOAD_MS, HarnessControlError, type ApplyFailure, type ApplyResult, type HarnessControlOptions, type HarnessLaunch, type SelectionRecord, type StartupReport } from "./contracts.js";
import { describeMount, loadArtifact, validateCandidate } from "./candidate.js";
import { SelectionStore, selectionHash } from "./selection-store.js";
import { bundleEntryIds, errorText, findCulprit, operationBundle, patchUsesBundle, contextBundleNames, withoutBundle } from "./startup.js";
/** Host 给 harness-control 插件的选项；`context` 由插件自己补上。 */
export const HARNESS_CONTROL_HOST_PORT = serviceKey<Omit<HarnessControlOptions, "context">>("actspace.host.harness-control");
/** The base Harness: mounted at startup, followed by the launcher, never unloaded. Every other id is an Agent's. */
const BASE = "main";

/**
 * Host-owned coordinator. The raw generation manager never escapes this boundary.
 *
 * Several Harnesses can be loaded at once, one per id. `main` is the base and is mounted by `initialize`;
 * any other id (an Agent's) is loaded by `ensure` (or by its first `acquire`), changed and blocked on its
 * own, and unloaded after `idleUnloadMs` without a user. Each id has its own serial gate, so loading one
 * Harness (about 0.2 s) never delays another id's `acquire`. Methods that take an id default to `main`.
 */
export class HarnessControl {
  readonly #manager: HarnessGenerations;
  readonly #store: SelectionStore;
  /** Work waiting for an id to become idle (applying a plugin edit); one slot per id. */
  readonly #idle = new Map<string, () => Promise<void>>();
  readonly #deferred = new Map<string, () => void>();
  /** `"*"` blocks every id (the selection store itself is unusable); any other key blocks that id only. */
  readonly #blocked = new Map<string, unknown>();
  readonly #gates = new Map<string, Promise<unknown>>();
  readonly #unloadTimers = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly token: object }>();
  #startupRetry?: Promise<void>;
  #closing = false;
  #close?: Promise<void>;
  readonly #startups = new Map<string, StartupReport>();
  constructor(private readonly options: HarnessControlOptions) {
    this.#manager = new HarnessGenerations(options.context, { onIdle: id => this.#onIdle(id), ...(options.observeMount ? { observe: options.observeMount } : {}) });
    this.#store = new SelectionStore(homePath(options.dataRoot, "harnessState"), options.runtimeId);
  }
  async initialize(): Promise<void> {
    try {
      await this.#store.open();
      const startupFailure = this.#blocked.get("*");
      if (startupFailure instanceof HarnessControlError && startupFailure.code === "STORE_LOCKED") this.#blocked.delete("*");
    } catch (error) { this.#blocked.set("*", error); this.#diagnostic(error); if (this.options.launch?.level === "pending") throw error; return; }
    // A base that cannot start blocks the base only: an Agent's Harness is built on its own.
    try { await this.#launch(BASE, this.options.launch ?? { level: "builtin" }); }
    catch (error) { this.#blocked.set(BASE, error); this.#diagnostic(error); if (this.options.launch?.level === "pending") throw error; }
  }
  /** What startup did with the custom bundles of `harnessId`; `undefined` without a launcher choice. */
  // perf-allow: read when the plugin page or harness_inspect asks, a short report.
  startupReport(harnessId = BASE): StartupReport | undefined { const report = this.#startups.get(harnessId); return report ? structuredClone(report) : undefined; }
  /**
   * Mounts `main` from the built-in Harness plus the launcher's selection. A failing bundle is found
   * from the error (artifact path, plugin id, entry id; else the last one), left out, recorded as a
   * `bundle` fallback, and the rest mounted again. When only the profile overrides are left and they
   * still fail, only the built-in Harness is mounted (`harness` fallback). A failing built-in Harness
   * throws: nothing lower exists.
   */
  async #launch(harnessId: string, launch: HarnessLaunch, step: (name: string) => void = () => undefined): Promise<void> {
    step("读取内置 harness");
    const builtin = this.#bindHost(await this.options.builtin(harnessId));
    const selection = launch.selection;
    const skipped: { bundle: string; message: string; stack?: string; dependsOn?: string }[] = [];
    let builtinOnly: StartupReport["builtinOnly"];
    let patch: Patch | undefined = selection?.harnessPatch;
    const loaded = new Map<string, PluginArtifact>();
    const fallback = async (scope: "bundle" | "harness", error: unknown, bundle?: string) => {
      // Each Harness records into its own approved state: `main` into the Host-wide file, an Agent into its own.
      if (!selection || launch.readOnly) return;
      try {
        await recordFallback(this.options.dataRoot, { at: new Date(this.options.now?.() ?? Date.now()).toISOString(), scope, ...(bundle ? { bundle } : {}), commit: selection.commit,
          failure: { message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}), ...(bundle ? { pluginId: `custom.${bundle}` } : {}) } }, { harnessId });
      } catch (cause) { this.#diagnostic(cause); }
    };
    const skip = async (bundle: string, error: unknown) => {
      if (launch.level === "pending") throw error instanceof Error ? error : new Error(errorMessage(error));
      const removal = withoutBundle(patch!, bundle);
      patch = removal.patch;
      loaded.delete(bundle);
      skipped.push({ bundle, message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) });
      await fallback("bundle", error, bundle);
      for (const dependent of removal.dependents) {
        loaded.delete(dependent);
        const reason = new Error(`插件包 ${dependent} 依赖被跳过的插件包 ${bundle} 插入的条目，一起跳过。`);
        skipped.push({ bundle: dependent, message: reason.message, dependsOn: bundle });
        await fallback("bundle", reason, dependent);
      }
    };
    step("加载插件包");
    if (selection && patch) {
      for (const item of launch.skip ?? []) {
        if (patchUsesBundle(patch, item.bundle)) await skip(item.bundle, { message: item.message });
      }
      for (const [bundle, artifactId] of Object.entries(selection.bundles)) {
        if (!patchUsesBundle(patch, bundle)) continue;
        try { loaded.set(bundle, await loadArtifact(this.options.artifactRoot, artifactId)); }
        catch (error) { await skip(bundle, error); }
      }
    }
    const revision = this.#store.latest(harnessId)?.revision ?? 0;
    let request: HarnessMountRequest;
    let handle: HarnessCandidate;
    for (;;) {
      const current = patch;
      try {
        step("校验");
        request = current && current.operations.length > 0 ? this.#withPatch(builtin, current, [...loaded.values()]) : builtin;
        await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
        step("挂载");
        handle = await this.#manager.prepare(harnessId, revision, request);
        break;
      } catch (error) {
        if (launch.level === "pending" || !current || current.operations.length === 0) throw error;
        const remaining = [...loaded.keys()].filter(bundle => patchUsesBundle(current, bundle));
        const culprit = findCulprit(error, remaining.map(bundle => ({ bundle, artifactId: loaded.get(bundle)!.artifactId, pluginId: loaded.get(bundle)!.manifest.plugin.pluginId, entryIds: bundleEntryIds(current, bundle) })));
        if (culprit === undefined) {
          builtinOnly = { message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) };
          await fallback("harness", error);
          patch = undefined;
        } else await skip(culprit, error);
      }
    }
    step("记录版本");
    // The published commit is per Harness: `main` follows the Host-wide approved one, an Agent its own.
    publishHarnessCommit(this.options.dataRoot, selection?.commit ?? "builtin", harnessId);
    this.#startups.set(harnessId, { level: launch.level, ...(selection ? { commit: selection.commit } : {}), skipped, ...(builtinOnly ? { builtinOnly } : {}) });
    const latest = this.#store.latest(harnessId);
    // Loaded again after an unload with the same content: back under the same revision.
    if (latest && latest.executionDigest === handle.executionDigest) {
      this.#manager.restore(handle, latest.revision);
      return;
    }
    try {
      const record = this.#record(`launch:${launch.level}:${selection?.commit ?? "builtin"}`, handle);
      await this.#store.append(record);
      this.#manager.restore(handle, record.revision);
    } catch (error) { await this.#manager.discard(handle).catch(cleanup => this.#diagnostic(cleanup)); throw error; }
  }
  /** Built-in mount request plus a patch over it, keeping only the artifacts the result uses. */
  #withPatch(builtin: HarnessMountRequest, patch: Patch, custom: readonly PluginArtifact[]): HarnessMountRequest {
    const all = [...builtin.artifacts.values(), ...custom];
    const composition = resolveHarnessPatch(builtin.composition, patch, all);
    const context = new Set(contextBundleNames(patch).map(name => `custom.${name}`));
    const selected = all.filter(a => context.has(a.manifest.plugin.pluginId) || composition.entries.some(e => e.artifactId === a.artifactId));
    return { ...builtin, composition, artifacts: new Map(selected.map(a => [a.manifest.plugin.pluginId, a])) };
  }
  /**
   * Changes `harnessId` (default `main`) in place (design V1-03 §3, way one): the current generation keeps
   * its id, turns in progress see the changed entries at their next step. A failing entry leaves it as it
   * was. Codec, shared service or Host contract changes are refused here; they need a restart. A Harness
   * that is not loaded cannot be changed in place: `ensure` it first.
   */
  async applyInPlace(selection: StartupSelection, context: { edit: string }, harnessId = BASE): Promise<ApplyResult> {
    this.#assertOpen();
    const prepared = await this.#editRequest(selection, "apply", harnessId);
    if (!prepared.ok) return prepared;
    const { request, artifacts } = prepared;
    return this.#exclusive(() => this.#applyPrepared(harnessId, selection, context, request, artifacts), harnessId);
  }
  async #applyPrepared(harnessId: string, selection: StartupSelection, context: { edit: string }, request: HarnessMountRequest, artifacts: PluginArtifact[]): Promise<ApplyResult> {
      const previousRequest = this.#manager.running(harnessId);
      const previous = this.#store.latest(harnessId);
      if (!previous) return { ok: false, failure: applyFailure("apply", new Error("No current Harness to change in place"), artifacts, selection.harnessPatch) };
      let replaced: { readonly revision: number; readonly generationId: string; readonly executionDigest: string };
      try { replaced = await this.#manager.replaceInPlace(harnessId, previous.revision, request); }
      catch (error) { return { ok: false, failure: applyFailure("apply", error, artifacts, selection.harnessPatch) }; }
      const handle: HarnessCandidate = { harnessId, expectedRevision: previous.revision, generationId: replaced.generationId, executionDigest: replaced.executionDigest };
      const record = this.#record(`edit:${context.edit}`, handle);
      try { await this.#store.append(record); }
      catch (error) {
        // Not recorded: put the tree back so memory matches the stored selection.
        try { await this.#manager.replaceInPlace(harnessId, record.revision, previousRequest!); } catch (cleanup) { this.#diagnostic(cleanup); }
        return { ok: false, failure: applyFailure("apply", error, artifacts, selection.harnessPatch) };
      }
      publishHarnessCommit(this.options.dataRoot, selection.commit, harnessId);
      this.#blocked.delete(harnessId);
      // perf-allow: once per applied plugin edit (user-approved), the same copies commit() hands out.
      try { this.options.onSelection?.(structuredClone(record)); } catch (error) { this.#diagnostic(error); }
      // perf-allow: once per applied plugin edit, a small selection record.
      return { ok: true, record: structuredClone(record) };
  }
  /** The built-in Harness plus the selection's bundles, validated like any candidate. */
  async #editRequest(selection: StartupSelection, stage: ApplyFailure["stage"], harnessId = BASE): Promise<{ ok: true; request: HarnessMountRequest; artifacts: PluginArtifact[] } | { ok: false; failure: ApplyFailure }> {
    let artifacts: PluginArtifact[] = [];
    try {
      const builtin = this.#bindHost(await this.options.builtin(harnessId));
      artifacts = await Promise.all(Object.entries(selection.bundles).filter(([bundle]) => selection.harnessPatch && patchUsesBundle(selection.harnessPatch, bundle)).map(([, id]) => loadArtifact(this.options.artifactRoot, id)));
      const request = selection.harnessPatch && selection.harnessPatch.operations.length > 0 ? this.#withPatch(builtin, selection.harnessPatch, artifacts) : builtin;
      await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
      return { ok: true, request, artifacts };
    } catch (error) { return { ok: false, failure: applyFailure(stage, error, artifacts, selection.harnessPatch) }; }
  }
  inspect(harnessId = BASE) {
    return structuredClone({ current: this.#manager.running(harnessId) && this.#store.latest(harnessId) ? { ...this.#store.latest(harnessId)!, description: describeMount(this.#manager.running(harnessId)!) } : undefined, history: this.#store.records.filter(r => r.harnessId === harnessId),
      blocked: String(this.#store.failure ?? this.#blocked.get("*") ?? this.#blocked.get(harnessId) ?? ""), instances: this.#manager.inspect() });
  }
  running(harnessId = BASE) { return this.#manager.running(harnessId)?.composition; }
  users(harnessId = BASE): number { return this.#manager.users(harnessId); }
  /** Register without waiting. A zero transition reserves the serial queue synchronously. One slot per id. */
  onIdle(work: (apply: (selection: StartupSelection, context: { edit: string }) => Promise<ApplyResult>) => Promise<void>, deferred?: () => void, harnessId = BASE): () => void {
    const task = async () => work(async (selection, context) => {
      const prepared = await this.#editRequest(selection, "apply", harnessId);
      return prepared.ok ? this.#applyPrepared(harnessId, selection, context, prepared.request, prepared.artifacts) : prepared;
    });
    this.#idle.set(harnessId, task);
    if (deferred) this.#deferred.set(harnessId, deferred); else this.#deferred.delete(harnessId);
    this.#enqueueIdle(harnessId);
    return () => { if (this.#idle.get(harnessId) === task) { this.#idle.delete(harnessId); this.#deferred.delete(harnessId); } };
  }
  #enqueueIdle(harnessId: string): void {
    const task = this.#idle.get(harnessId);
    if (this.#closing || !task || this.users(harnessId) !== 0) return;
    void this.#exclusive(async () => {
      if (this.#idle.get(harnessId) !== task) return;
      if (this.users(harnessId) !== 0) { this.#deferred.get(harnessId)?.(); return; }
      this.#idle.delete(harnessId);
      this.#deferred.delete(harnessId);
      await task();
    }, harnessId).catch(error => this.#diagnostic(error));
  }
  /** A Harness lost its last user: run what waited for idleness, and start the unload countdown of an Agent's Harness. */
  #onIdle(harnessId: string): void {
    this.#enqueueIdle(harnessId);
    this.#armUnload(harnessId);
  }
  #cancelUnload(harnessId: string): void {
    const pending = this.#unloadTimers.get(harnessId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#unloadTimers.delete(harnessId);
  }
  /** Unloads a loaded Agent Harness that stays without a user for `idleUnloadMs`. The base is never unloaded. */
  #armUnload(harnessId: string): void {
    if (harnessId === BASE || this.#closing) return;
    this.#cancelUnload(harnessId);
    const token = {};
    const timer = setTimeout(() => {
      if (this.#closing || this.#unloadTimers.get(harnessId)?.token !== token) return;
      void this.#exclusive(async () => {
        // A user, or a newer countdown, came in while this waited for the gate.
        if (this.#unloadTimers.get(harnessId)?.token !== token) return;
        this.#unloadTimers.delete(harnessId);
        await this.#unload(harnessId);
      }, harnessId).catch(error => this.#diagnostic(error));
    }, this.options.idleUnloadMs ?? DEFAULT_IDLE_UNLOAD_MS);
    timer.unref?.();
    this.#unloadTimers.set(harnessId, { timer, token });
  }
  /**
   * Loads the Harness of `harnessId` if it is not loaded (first use, or after an idle unload), from what
   * `selectionFor` returns. Waits only on this id's gate. Fails with an error that names the Harness and
   * the step; the id stays blocked until a later `ensure` or `acquire` loads it. `main` is mounted by
   * `initialize`: for it this only checks that it is usable.
   */
  async ensure(harnessId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#admit(harnessId);
      await this.#loadIfMissing(harnessId);
    }, harnessId);
  }
  /**
   * Unloads the Harness of `harnessId` when nobody uses it, so the next `ensure` loads it again (under the
   * same revision when its content is unchanged). Returns false while it has users or is not loaded. The
   * base `main` cannot be unloaded.
   */
  unload(harnessId: string): Promise<boolean> {
    if (harnessId === BASE) throw new HarnessControlError("BASE_NOT_UNLOADABLE", "The base Harness main is never unloaded", { harnessId });
    return this.#exclusive(() => this.#unload(harnessId), harnessId);
  }
  async #unload(harnessId: string): Promise<boolean> {
    this.#cancelUnload(harnessId);
    const retired = await this.#manager.retire(harnessId);
    if (retired) { this.#startups.delete(harnessId); forgetHarnessCommit(this.options.dataRoot, harnessId); }
    return retired;
  }
  /** Checks that run before any use of an id: a store that cannot be used blocks all; `main` stays blocked if it failed to start. */
  async #admit(harnessId: string): Promise<void> {
    await this.#retryLockedStartup();
    const blocked = this.#blocked.get("*") ?? (harnessId === BASE ? this.#blocked.get(BASE) : undefined);
    if (blocked) throw new HarnessControlError("RECOVERY_BLOCKED", "Harness execution is blocked", { cause: blocked });
    await this.#store.assertOwned();
  }
  /** Inside the id's gate. A failed load blocks this id only, and the next call tries it again. */
  async #loadIfMissing(harnessId: string): Promise<void> {
    if (harnessId === BASE || this.#manager.running(harnessId)) return;
    let step = "读取启动选择";
    try {
      let launch = (await this.options.selectionFor?.(harnessId)) ?? { level: "builtin" as const };
      for (;;) {
        try { await this.#launch(harnessId, launch, name => { step = name; }); break; }
        catch (error) {
          // A version that does not load (the `pending` one; lower levels skip their failing bundles inside `#launch`) falls to the next
          // level of this Agent's own state. The hook records the failure there; without it, or at the bottom, the id is blocked.
          const lower = launch.level === "builtin" ? undefined : await this.options.onLaunchFailed?.(harnessId, launch, error);
          if (lower === undefined) throw error;
          step = "读取启动选择";
          launch = lower;
        }
      }
      await this.options.onLaunched?.(harnessId, launch);
    } catch (error) {
      const failure = new HarnessControlError("PREPARE_FAILED", `Harness ${harnessId} 装载失败（${step}）：${errorMessage(error)}`, { cause: error, harnessId, step });
      this.#blocked.set(harnessId, failure);
      this.#diagnostic(failure);
      throw failure;
    }
    this.#blocked.delete(harnessId);
    this.#armUnload(harnessId);
  }
  /**
   * Startup that only failed because the previous Host still owned the selection store is retried; anything
   * else (artifact, contract, durability recovery) stays blocked. Callers that read `inspect().blocked` before
   * acquiring (session HMR binding) call this first, so a restart does not leave the queue paused.
   */
  retryStartup(): Promise<void> {
    return this.#exclusive(() => this.#retryLockedStartup(), BASE);
  }
  async #retryLockedStartup(): Promise<void> {
    // A failed initial lease owns no records or generation. Retry through the
    // same gate; never bypass artifact, contract, or durability recovery errors.
    const startupFailure = this.#blocked.get("*");
    if (startupFailure instanceof HarnessControlError && startupFailure.code === "STORE_LOCKED") await (this.#startupRetry ??= this.initialize().finally(() => { this.#startupRetry = undefined; }));
  }
  async acquire(harnessId: string, signal?: AbortSignal, generationId?: string): Promise<HarnessLease> {
    signal?.throwIfAborted();
    const pending = this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#admit(harnessId);
      signal?.throwIfAborted();
      // An Agent's Harness is loaded by its first use; a pinned generation is never loaded here.
      if (!generationId) await this.#loadIfMissing(harnessId);
      signal?.throwIfAborted();
      const lease = this.#manager.acquire(harnessId, generationId);
      this.#cancelUnload(harnessId);
      const commit = currentHarnessCommit(this.options.dataRoot, harnessId);
      return { ...lease, ...(commit ? { commit } : {}) };
    }, harnessId);
    if (!signal) return pending;
    return new Promise<HarnessLease>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void pending.then(async lease => {
        if (signal.aborted) { try { await lease.release(); } catch (error) { this.#diagnostic(error); } }
        else resolve(lease);
      }, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
  acquireForScope(scope: HarnessLease["scope"], signal?: AbortSignal): Promise<HarnessLease> {
    const identity = this.#manager.identityForScope(scope);
    return this.acquire(identity.harnessId, signal, identity.generationId);
  }
  close(): Promise<void> {
    if (this.#close) return this.#close;
    this.#closing = true;
    for (const harnessId of [...this.#unloadTimers.keys()]) this.#cancelUnload(harnessId);
    return this.#close = (async () => { await Promise.all([...this.#gates.values()]); try { await this.#manager.close(); } finally { await this.#store.close(); } })();
  }
  /** One serial queue per Harness id: a slow load or change of one id never holds up another. */
  #exclusive<T>(fn: () => Promise<T>, harnessId = BASE): Promise<T> {
    this.#assertOpen();
    const next = (this.#gates.get(harnessId) ?? Promise.resolve()).then(fn);
    const tail = next.then(() => undefined, () => undefined);
    this.#gates.set(harnessId, tail);
    void tail.then(() => { if (this.#gates.get(harnessId) === tail) this.#gates.delete(harnessId); });
    return next;
  }
  #record(source: string, handle: HarnessCandidate): SelectionRecord {
    return { schemaVersion: 2, harnessId: handle.harnessId, revision: handle.expectedRevision + 1,
      executionDigest: handle.executionDigest, source, timestamp: new Date(this.options.now?.() ?? Date.now()).toISOString() };
  }
  #bindHost(request: HarnessMountRequest): HarnessMountRequest { return { ...request, hostContractDigest: selectionHash(this.options.compatibility) }; }
  #assertOpen(): void { if (this.#closing) throw new HarnessControlError("CLOSED", "Harness control is closed"); }
  #diagnostic(error: unknown): void { try { this.options.onDiagnostic?.(error); } catch { /* diagnostic observers cannot change selection */ } }
}
export const HARNESS_CONTROL_SERVICE = serviceKey<HarnessControl>("harness.control");

function errorMessage(error: unknown): string {
  const text = errorText(error).split("\n").filter(line => !/^\s+at /.test(line)).join("\n").trim();
  return text || String(error);
}

function applyFailure(stage: ApplyFailure["stage"], error: unknown, artifacts: readonly PluginArtifact[], patch: Patch | undefined): ApplyFailure {
  const bundles = [...new Set((patch?.operations ?? []).map(operationBundle).filter((name): name is string => name !== undefined))];
  const identities = bundles.flatMap(bundle => {
    const artifact = artifacts.find(a => a.manifest.plugin.pluginId === `custom.${bundle}`);
    return artifact ? [{ bundle, artifactId: artifact.artifactId, pluginId: artifact.manifest.plugin.pluginId, entryIds: bundleEntryIds(patch!, bundle) }] : [];
  });
  const culprit = findCulprit(error, identities);
  return {
    stage, ...(culprit ? { pluginId: `custom.${culprit}` } : {}),
    message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    judgement: "原地替换失败，已经换回旧版本。",
    nextStep: "按错误里的文件和插件改代码，再提交。",
  };
}
