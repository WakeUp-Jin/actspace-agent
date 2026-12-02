import { HarnessGenerations, recordFallback, currentHarnessCommit, publishHarnessCommit, type HarnessCandidate, type HarnessLease, type HarnessMountRequest, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { homePath } from "@actspace/shared";
import { serviceKey, type PluginArtifact } from "@actspace/cordis-adapter";
import { resolveHarnessPatch } from "@actspace/composition";
import { HarnessControlError, type ApplyFailure, type ApplyResult, type HarnessControlOptions, type SelectionRecord, type StartupReport } from "./contracts.js";
import { describeMount, loadArtifact, validateCandidate } from "./candidate.js";
import { SelectionStore, selectionHash } from "./selection-store.js";
import { bundleEntryIds, errorText, findCulprit, operationBundle, patchUsesBundle, contextBundleNames, withoutBundle } from "./startup.js";
/** Host 给 harness-control 插件的选项；`context` 由插件自己补上。 */
export const HARNESS_CONTROL_HOST_PORT = serviceKey<Omit<HarnessControlOptions, "context">>("actspace.host.harness-control");
/** Host-owned coordinator. The raw generation manager never escapes this boundary. */
export class HarnessControl {
  readonly #manager: HarnessGenerations;
  readonly #store: SelectionStore;
  #idle?: () => Promise<void>;
  #deferred?: () => void;
  readonly #blocked = new Map<string, unknown>();
  #gate: Promise<unknown> = Promise.resolve();
  #closing = false;
  #close?: Promise<void>;
  #startup?: StartupReport;
  constructor(private readonly options: HarnessControlOptions) {
    this.#manager = new HarnessGenerations(options.context, { onIdle: id => { if (id === "main") this.#enqueueIdle(); }, ...(options.observeMount ? { observe: options.observeMount } : {}) });
    this.#store = new SelectionStore(homePath(options.dataRoot, "harnessState"), options.runtimeId);
  }
  async initialize(): Promise<void> {
    try {
      await this.#store.open();
      const startupFailure = this.#blocked.get("*");
      if (startupFailure instanceof HarnessControlError && startupFailure.code === "STORE_LOCKED") this.#blocked.delete("*");
      await this.#launchMain(this.options.launch ?? { level: "builtin" });
    } catch (error) { this.#blocked.set("*", error); this.#diagnostic(error); if (this.options.launch?.level === "pending") throw error; }
  }
  /** What startup did with the custom bundles; `undefined` without a launcher choice. */
  // perf-allow: read when the plugin page or harness_inspect asks, a short report.
  startupReport(): StartupReport | undefined { return this.#startup ? structuredClone(this.#startup) : undefined; }
  /**
   * Mounts `main` from the built-in Harness plus the launcher's selection. A failing bundle is found
   * from the error (artifact path, plugin id, entry id; else the last one), left out, recorded as a
   * `bundle` fallback, and the rest mounted again. When only the profile overrides are left and they
   * still fail, only the built-in Harness is mounted (`harness` fallback). A failing built-in Harness
   * throws: nothing lower exists.
   */
  async #launchMain(launch: NonNullable<HarnessControlOptions["launch"]>): Promise<void> {
    const builtin = this.#bindHost(await this.options.builtin());
    const selection = launch.selection;
    const skipped: { bundle: string; message: string; stack?: string; dependsOn?: string }[] = [];
    let builtinOnly: StartupReport["builtinOnly"];
    let patch: Patch | undefined = selection?.harnessPatch;
    const loaded = new Map<string, PluginArtifact>();
    const fallback = async (scope: "bundle" | "harness", error: unknown, bundle?: string) => {
      if (!selection || launch.readOnly) return;
      try {
        await recordFallback(this.options.dataRoot, { at: new Date(this.options.now?.() ?? Date.now()).toISOString(), scope, ...(bundle ? { bundle } : {}), commit: selection.commit,
          failure: { message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}), ...(bundle ? { pluginId: `custom.${bundle}` } : {}) } });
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
    const revision = this.#store.latest("main")?.revision ?? 0;
    let request: HarnessMountRequest;
    let handle: HarnessCandidate;
    for (;;) {
      const current = patch;
      try {
        request = current && current.operations.length > 0 ? this.#withPatch(builtin, current, [...loaded.values()]) : builtin;
        await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
        handle = await this.#manager.prepare("main", revision, request);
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
    publishHarnessCommit(this.options.dataRoot, selection?.commit ?? "builtin");
    this.#startup = { level: launch.level, ...(selection ? { commit: selection.commit } : {}), skipped, ...(builtinOnly ? { builtinOnly } : {}) };
    const latest = this.#store.latest("main");
    if (latest && latest.executionDigest === handle.executionDigest) {
      this.#manager.restore(handle, latest.revision);
      return;
    }
    const record = this.#record(`launch:${launch.level}:${selection?.commit ?? "builtin"}`, handle);
    await this.#store.append(record);
    this.#manager.restore(handle, record.revision);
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
   * Changes `main` in place (design V1-03 §3, way one): the current generation keeps its id, turns in
   * progress see the changed entries at their next step. A failing entry leaves `main` as it was.
   * Codec, shared service or Host contract changes are refused here; they need a restart.
   */
  async applyInPlace(selection: StartupSelection, context: { edit: string }): Promise<ApplyResult> {
    this.#assertOpen();
    const prepared = await this.#editRequest(selection, "apply");
    if (!prepared.ok) return prepared;
    const { request, artifacts } = prepared;
    return this.#exclusive(() => this.#applyPrepared(selection, context, request, artifacts));
  }
  async #applyPrepared(selection: StartupSelection, context: { edit: string }, request: HarnessMountRequest, artifacts: PluginArtifact[]): Promise<ApplyResult> {
      const previousRequest = this.#manager.running();
      const previous = this.#store.latest("main");
      if (!previous) return { ok: false, failure: applyFailure("apply", new Error("No current Harness to change in place"), artifacts, selection.harnessPatch) };
      let replaced: { readonly revision: number; readonly generationId: string; readonly executionDigest: string };
      try { replaced = await this.#manager.replaceInPlace("main", previous.revision, request); }
      catch (error) { return { ok: false, failure: applyFailure("apply", error, artifacts, selection.harnessPatch) }; }
      const handle: HarnessCandidate = { harnessId: "main", expectedRevision: previous.revision, generationId: replaced.generationId, executionDigest: replaced.executionDigest };
      const record = this.#record(`edit:${context.edit}`, handle);
      try { await this.#store.append(record); }
      catch (error) {
        // Not recorded: put the tree back so memory matches the stored selection.
        try { await this.#manager.replaceInPlace("main", record.revision, previousRequest!); } catch (cleanup) { this.#diagnostic(cleanup); }
        return { ok: false, failure: applyFailure("apply", error, artifacts, selection.harnessPatch) };
      }
      publishHarnessCommit(this.options.dataRoot, selection.commit);
      this.#blocked.delete("main");
      // perf-allow: once per applied plugin edit (user-approved), the same copies commit() hands out.
      try { this.options.onSelection?.(structuredClone(record)); } catch (error) { this.#diagnostic(error); }
      // perf-allow: once per applied plugin edit, a small selection record.
      return { ok: true, record: structuredClone(record) };
  }
  /** The built-in Harness plus the selection's bundles, validated like any candidate. */
  async #editRequest(selection: StartupSelection, stage: ApplyFailure["stage"]): Promise<{ ok: true; request: HarnessMountRequest; artifacts: PluginArtifact[] } | { ok: false; failure: ApplyFailure }> {
    let artifacts: PluginArtifact[] = [];
    try {
      const builtin = this.#bindHost(await this.options.builtin());
      artifacts = await Promise.all(Object.entries(selection.bundles).filter(([bundle]) => selection.harnessPatch && patchUsesBundle(selection.harnessPatch, bundle)).map(([, id]) => loadArtifact(this.options.artifactRoot, id)));
      const request = selection.harnessPatch && selection.harnessPatch.operations.length > 0 ? this.#withPatch(builtin, selection.harnessPatch, artifacts) : builtin;
      await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
      return { ok: true, request, artifacts };
    } catch (error) { return { ok: false, failure: applyFailure(stage, error, artifacts, selection.harnessPatch) }; }
  }
  inspect(harnessId = "main") {
    return structuredClone({ current: this.#manager.running(harnessId) && this.#store.latest(harnessId) ? { ...this.#store.latest(harnessId)!, description: describeMount(this.#manager.running(harnessId)!) } : undefined, history: this.#store.records.filter(r => r.harnessId === harnessId),
      blocked: String(this.#store.failure ?? this.#blocked.get("*") ?? this.#blocked.get(harnessId) ?? ""), instances: this.#manager.inspect() });
  }
  running() { return this.#manager.running()?.composition; }
  users(): number { return this.#manager.users(); }
  /** Register without waiting. A zero transition reserves the serial queue synchronously. */
  onIdle(work: (apply: (selection: StartupSelection, context: { edit: string }) => Promise<ApplyResult>) => Promise<void>, deferred?: () => void): () => void {
    const task = async () => work(async (selection, context) => {
      const prepared = await this.#editRequest(selection, "apply");
      return prepared.ok ? this.#applyPrepared(selection, context, prepared.request, prepared.artifacts) : prepared;
    });
    this.#idle = task;
    this.#deferred = deferred;
    this.#enqueueIdle();
    return () => { if (this.#idle === task) this.#idle = undefined; };
  }
  #enqueueIdle(): void {
    if (this.#closing || !this.#idle || this.users() !== 0) return;
    const task = this.#idle;
    void this.#exclusive(async () => {
      if (this.#idle !== task) return;
      if (this.users() !== 0) { this.#deferred?.(); return; }
      this.#idle = undefined;
      await task();
    }).catch(error => this.#diagnostic(error));
  }
  /**
   * Startup that only failed because the previous Host still owned the selection store is retried; anything
   * else (artifact, contract, durability recovery) stays blocked. Callers that read `inspect().blocked` before
   * acquiring (session HMR binding) call this first, so a restart does not leave the queue paused.
   */
  retryStartup(): Promise<void> {
    return this.#exclusive(() => this.#retryLockedStartup());
  }
  async #retryLockedStartup(): Promise<void> {
    // A failed initial lease owns no records or generation. Retry through the
    // same gate; never bypass artifact, contract, or durability recovery errors.
    const startupFailure = this.#blocked.get("*");
    if (startupFailure instanceof HarnessControlError && startupFailure.code === "STORE_LOCKED") await this.initialize();
  }
  async acquire(harnessId: string, signal?: AbortSignal, generationId?: string): Promise<HarnessLease> {
    signal?.throwIfAborted();
    const pending = this.#exclusive(async () => {
      signal?.throwIfAborted();
      await this.#retryLockedStartup();
      const blocked = this.#blocked.get("*") ?? this.#blocked.get(harnessId);
      if (blocked) throw new HarnessControlError("RECOVERY_BLOCKED", "Harness execution is blocked", { cause: blocked });
      await this.#store.assertOwned();
      signal?.throwIfAborted();
      const lease = this.#manager.acquire(harnessId, generationId);
      return { ...lease, ...(currentHarnessCommit(this.options.dataRoot) ? { commit: currentHarnessCommit(this.options.dataRoot) } : {}) };
    });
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
    return this.#close = (async () => { await this.#gate; try { await this.#manager.close(); } finally { await this.#store.close(); } })();
  }
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    this.#assertOpen();
    const next = this.#gate.then(fn);
    this.#gate = next.catch(() => undefined);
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
