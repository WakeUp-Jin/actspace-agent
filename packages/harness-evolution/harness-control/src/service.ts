import { randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { HarnessGenerations, recordFallback, type HarnessCandidate, type HarnessLease, type HarnessMountRequest, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { homePath } from "@actspace/shared";
import { serviceKey, type PluginArtifact } from "@actspace/cordis-adapter";
import { resolveHarnessPatch, harnessOptionalFallbacks } from "@actspace/composition";
import { HarnessControlError, type ApplyFailure, type ApplyResult, type AuthorizationRequest, type HarnessControlOptions, type HarnessPatchRequest, type SelectionDescription, type SelectionRecord, type StartupReport } from "./contracts.js";
import { checkAuthorization } from "./authorization.js";
import { describeMount, loadArtifact, validateCandidate } from "./candidate.js";
import { SelectionStore, selectionHash } from "./selection-store.js";
import { bundleEntryIds, errorText, findCulprit, operationBundle, withoutBundle } from "./startup.js";
type Candidate = { readonly handle: HarnessCandidate; readonly description: SelectionDescription };
/** Host 给 harness-control 插件的选项；`context` 由插件自己补上。 */
export const HARNESS_CONTROL_HOST_PORT = serviceKey<Omit<HarnessControlOptions, "context">>("actspace.host.harness-control");
/** Host-owned coordinator. The raw generation manager never escapes this boundary. */
export class HarnessControl {
  readonly #manager: HarnessGenerations;
  readonly #store: SelectionStore;
  readonly #candidates = new Map<string, Candidate>();
  readonly #blocked = new Map<string, unknown>();
  #gate: Promise<unknown> = Promise.resolve();
  #closing = false;
  #close?: Promise<void>;
  #startup?: StartupReport;
  constructor(private readonly options: HarnessControlOptions) {
    this.#manager = new HarnessGenerations(options.context, options.observeMount ? { observe: options.observeMount } : {});
    this.#store = new SelectionStore(homePath(options.dataRoot, "harnessState"), options.runtimeId);
  }
  async initialize(): Promise<void> {
    try {
      await this.#store.open();
      const startupFailure = this.#blocked.get("*");
      if (startupFailure instanceof HarnessControlError && startupFailure.code === "STORE_LOCKED") this.#blocked.delete("*");
      const launch = this.options.launch;
      for (const id of new Set(this.#store.records.map(r => r.harnessId))) {
        if (launch && id === "main") continue;
        const record = this.#store.latest(id)!;
        try {
          const request = await this.#load(record.description);
          await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
          const candidate = await this.#manager.prepare(id, record.previousRevision, request);
          if (candidate.executionDigest !== record.executionDigest) { await this.#manager.discard(candidate); throw new Error("Recovered execution digest differs"); }
          this.#manager.restore(candidate, record.revision);
        } catch (error) { this.#blocked.set(id, error); }
      }
      if (launch) {
        await this.#launchMain(launch);
        for (const error of this.#blocked.values()) this.#diagnostic(error);
        return;
      }
      const pristine = this.#store.latest("main");
      const ownedBuiltinHistory = this.#store.records.every(record => record.harnessId === "main" && record.authorization.actor === "Host"
        && (record.authorization.decisionId === "trusted-bootstrap" && record.requestDigest === "bootstrap"
          || record.authorization.decisionId === "trusted-builtin-upgrade" && record.requestDigest === "builtin-upgrade"));
      const recoveryFailure = this.#blocked.get("main");
      const canUpgrade = !recoveryFailure || recoveryFailure instanceof HarnessControlError && recoveryFailure.code === "RESTART_REQUIRED";
      if (pristine && ownedBuiltinHistory && canUpgrade && this.options.upgradePristineBuiltin?.(structuredClone(pristine))) {
        // This is a Host application upgrade, never a model-requested authorization bypass.
        const request = this.#bindHost(await this.options.builtin());
        await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
        const handle = await this.#manager.prepare("main", pristine.revision, request);
        if (handle.executionDigest === pristine.executionDigest && request.hostContractDigest === pristine.description.hostContractDigest) {
          await this.#manager.discard(handle);
        } else {
          const record = this.#record(`builtin-upgrade:${randomUUID()}`, "builtin-upgrade", { handle, description: describeMount(request) }, { actor: "Host", decisionId: "trusted-builtin-upgrade" });
          await this.#store.append(record);
          if (this.#manager.inspect().some(r => r.harnessId === "main" && r.state === "current")) this.#manager.activate(handle);
          else this.#manager.restore(handle, record.revision);
          this.#blocked.delete("main");
        }
      }
      if (!this.#store.latest("main")) {
        const request = this.#bindHost(await this.options.builtin());
        await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
        const handle = await this.#manager.prepare("main", 0, request);
        const record = this.#record(`bootstrap:${randomUUID()}`, "bootstrap", { handle, description: describeMount(request) }, { actor: "Host", decisionId: "trusted-bootstrap" });
        await this.#store.append(record);
        this.#manager.activate(handle);
      }
      for (const error of this.#blocked.values()) this.#diagnostic(error);
    } catch (error) { this.#blocked.set("*", error); this.#diagnostic(error); }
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
      if (!selection) return;
      try {
        await recordFallback(this.options.dataRoot, { at: new Date(this.options.now?.() ?? Date.now()).toISOString(), scope, ...(bundle ? { bundle } : {}), commit: selection.commit,
          failure: { message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}), ...(bundle ? { pluginId: `custom.${bundle}` } : {}) } });
      } catch (cause) { this.#diagnostic(cause); }
    };
    const skip = async (bundle: string, error: unknown) => {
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
        if (patch.operations.some(op => operationBundle(op) === item.bundle)) await skip(item.bundle, { message: item.message });
      }
      for (const [bundle, artifactId] of Object.entries(selection.bundles)) {
        if (!patch.operations.some(op => operationBundle(op) === bundle)) continue;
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
        if (!current || current.operations.length === 0) throw error;
        const remaining = [...loaded.keys()].filter(bundle => current.operations.some(op => operationBundle(op) === bundle));
        const culprit = findCulprit(error, remaining.map(bundle => ({ bundle, artifactId: loaded.get(bundle)!.artifactId, pluginId: loaded.get(bundle)!.manifest.plugin.pluginId, entryIds: bundleEntryIds(current, bundle) })));
        if (culprit === undefined) {
          builtinOnly = { message: errorMessage(error), ...(error instanceof Error && error.stack ? { stack: error.stack } : {}) };
          await fallback("harness", error);
          patch = undefined;
        } else await skip(culprit, error);
      }
    }
    this.#startup = { level: launch.level, ...(selection ? { commit: selection.commit } : {}), skipped, ...(builtinOnly ? { builtinOnly } : {}) };
    const latest = this.#store.latest("main");
    if (latest && latest.executionDigest === handle.executionDigest && latest.description.hostContractDigest === request.hostContractDigest) {
      this.#manager.restore(handle, latest.revision);
      return;
    }
    const record = this.#record(`launch:${randomUUID()}`, `launch:${launch.level}:${selection?.commit ?? "builtin"}`, { handle, description: describeMount(request) }, { actor: "Host", decisionId: "trusted-launch" });
    await this.#store.append(record);
    this.#manager.restore(handle, record.revision);
  }
  /** Built-in mount request plus a patch over it, keeping only the artifacts the result uses. */
  #withPatch(builtin: HarnessMountRequest, patch: Patch, custom: readonly PluginArtifact[]): HarnessMountRequest {
    const all = [...builtin.artifacts.values(), ...custom];
    const composition = resolveHarnessPatch(builtin.composition, patch, all);
    const selected = all.filter(a => composition.entries.some(e => e.artifactId === a.artifactId));
    return { ...builtin, composition, artifacts: new Map(selected.map(a => [a.manifest.plugin.pluginId, a])) };
  }
  /**
   * Way two (design 14 §3): mounts a whole new `main` from the built-in Harness plus `selection` and
   * makes it current. Running conversations keep their lease on the old generation; the next lease
   * gets the new one. On failure `main` is unchanged and the failure names the plugin when it can.
   */
  async applySwap(selection: StartupSelection, context: { edit: string }): Promise<ApplyResult> {
    this.#assertOpen();
    const prepared = await this.#editRequest(selection, "apply-swap");
    if (!prepared.ok) return prepared;
    const { request, artifacts } = prepared;
    return this.#exclusive(async () => {
      const revision = this.#store.latest("main")?.revision ?? 0;
      let handle: HarnessCandidate;
      try { handle = await this.#manager.prepare("main", revision, request); }
      catch (error) { return { ok: false, failure: applyFailure("apply-swap", error, artifacts, selection.harnessPatch) }; }
      const record = this.#record(`edit:${context.edit}:${randomUUID()}`, `edit:${selectionHash(selection)}`, { handle, description: describeMount(request) }, { actor: "Host", decisionId: `plugin-edit:${context.edit}` });
      try {
        await this.#store.append(record);
        if (this.#manager.inspect().some(r => r.harnessId === "main" && r.state === "current")) this.#manager.activate(handle);
        else this.#manager.restore(handle, record.revision);
        this.#blocked.delete("main");
      } catch (error) {
        try { await this.#manager.discard(handle); } catch (cleanup) { this.#diagnostic(cleanup); }
        return { ok: false, failure: applyFailure("apply-swap", error, artifacts, selection.harnessPatch) };
      }
      // perf-allow: once per applied plugin edit (user-approved), the same copies commit() hands out.
      try { this.options.onSelection?.(structuredClone(record)); } catch (error) { this.#diagnostic(error); }
      // perf-allow: once per applied plugin edit, a small selection record.
      return { ok: true, record: structuredClone(record) };
    });
  }
  /**
   * Changes `main` in place (design 14 §3, way one): the current generation keeps its id, turns in
   * progress see the changed entries at their next step. A failing entry leaves `main` as it was.
   * Codec, shared service or Host contract changes are refused here; they need `applySwap` or a restart.
   */
  async applyInPlace(selection: StartupSelection, context: { edit: string }): Promise<ApplyResult> {
    this.#assertOpen();
    const prepared = await this.#editRequest(selection, "apply-in-place");
    if (!prepared.ok) return prepared;
    const { request, artifacts } = prepared;
    return this.#exclusive(async () => {
      const previous = this.#store.latest("main");
      if (!previous) return { ok: false, failure: applyFailure("apply-in-place", new Error("No current Harness to change in place"), artifacts, selection.harnessPatch) };
      let replaced: { readonly revision: number; readonly generationId: string; readonly executionDigest: string };
      try { replaced = await this.#manager.replaceInPlace("main", previous.revision, request); }
      catch (error) { return { ok: false, failure: applyFailure("apply-in-place", error, artifacts, selection.harnessPatch) }; }
      const handle: HarnessCandidate = { harnessId: "main", expectedRevision: previous.revision, generationId: replaced.generationId, executionDigest: replaced.executionDigest };
      const record = this.#record(`edit:${context.edit}:${randomUUID()}`, `edit:${selectionHash(selection)}`, { handle, description: describeMount(request) }, { actor: "Host", decisionId: `plugin-edit:${context.edit}` });
      try { await this.#store.append(record); }
      catch (error) {
        // Not recorded: put the tree back so memory matches the stored selection.
        try { await this.#manager.replaceInPlace("main", record.revision, await this.#load(previous.description)); } catch (cleanup) { this.#diagnostic(cleanup); }
        return { ok: false, failure: applyFailure("apply-in-place", error, artifacts, selection.harnessPatch) };
      }
      this.#blocked.delete("main");
      // perf-allow: once per applied plugin edit (user-approved), the same copies commit() hands out.
      try { this.options.onSelection?.(structuredClone(record)); } catch (error) { this.#diagnostic(error); }
      // perf-allow: once per applied plugin edit, a small selection record.
      return { ok: true, record: structuredClone(record) };
    });
  }
  /** The built-in Harness plus the selection's bundles, validated like any candidate. */
  async #editRequest(selection: StartupSelection, stage: ApplyFailure["stage"]): Promise<{ ok: true; request: HarnessMountRequest; artifacts: PluginArtifact[] } | { ok: false; failure: ApplyFailure }> {
    let artifacts: PluginArtifact[] = [];
    try {
      const builtin = this.#bindHost(await this.options.builtin());
      artifacts = await Promise.all(Object.entries(selection.bundles).filter(([bundle]) => selection.harnessPatch?.operations.some(op => operationBundle(op) === bundle)).map(([, id]) => loadArtifact(this.options.artifactRoot, id)));
      const request = selection.harnessPatch && selection.harnessPatch.operations.length > 0 ? this.#withPatch(builtin, selection.harnessPatch, artifacts) : builtin;
      await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
      return { ok: true, request, artifacts };
    } catch (error) { return { ok: false, failure: applyFailure(stage, error, artifacts, selection.harnessPatch) }; }
  }
  inspect(harnessId = "main") {
    return structuredClone({ current: this.#store.latest(harnessId), history: this.#store.records.filter(r => r.harnessId === harnessId),
      candidates: [...this.#candidates].filter(([, c]) => c.handle.harnessId === harnessId).map(([candidateId, c]) => ({ candidateId, ...c.handle })),
      blocked: String(this.#store.failure ?? this.#blocked.get("*") ?? this.#blocked.get(harnessId) ?? ""), instances: this.#manager.inspect() });
  }
  async artifactUsage() {
    const ids = (await readdir(this.options.artifactRoot)).filter(id => /^sha256-[a-f0-9]{64}$/.test(id)).sort();
    return Promise.all(ids.map(async artifactId => {
      try {
        const artifact = await loadArtifact(this.options.artifactRoot, artifactId);
        const sizes = await Promise.all(["artifact.json", ...artifact.manifest.files.map(file => file.path)].map(file => stat(join(artifact.root, file))));
        return { artifactId, fileCount: sizes.length, bytes: sizes.reduce((total, file) => total + file.size, 0) };
      } catch (error) { return { artifactId, error: String(error) }; }
    }));
  }
  async prepare(input: HarnessPatchRequest) {
    this.#assertOpen();
    input = structuredClone(input);
    const current = this.#baseline(input.harnessId, input.expectedRevision);
    if (!current || current.executionDigest !== input.baseExecutionDigest) throw new HarnessControlError("BASELINE_CONFLICT", "Harness baseline digest changed");
    const all = await Promise.all([...new Set([...current.description.artifactIds, ...input.artifactIds])].map(id => loadArtifact(this.options.artifactRoot, id)));
    let composition;
    try { composition = resolveHarnessPatch(current.description.composition, input.patch, all); }
    catch (cause) { throw new HarnessControlError("INVALID_PATCH", "Cannot resolve Harness patch", { cause }); }
    const selected = all.filter(a => composition.entries.some(e => e.artifactId === a.artifactId));
    return this.#prepare(input.harnessId, input.expectedRevision, { composition, artifacts: new Map(selected.map(a => [a.manifest.plugin.pluginId, a])), sharedServices: current.description.sharedServices });
  }
  async #prepare(harnessId: string, revision: number, request: HarnessMountRequest) {
    this.#assertOpen();
    request = this.#bindHost(request);
    await validateCandidate(request, this.options.compatibility, this.options.sharedServices);
    const handle = await this.#manager.prepare(harnessId, revision, request);
    if (this.#closing) { await this.#manager.discard(handle); this.#assertOpen(); }
    const candidateId = handle.generationId;
    this.#candidates.set(candidateId, { handle, description: describeMount(request) });
    return Object.freeze({ candidateId, ...handle, report: { fallbacks: harnessOptionalFallbacks(request.composition, this.options.compatibility), entryOrder: request.composition.entries.filter(e => e.enabled && e.state !== "skipped").map(e => e.entryId) } });
  }
  activate(activationId: string, candidateId: string, context?: unknown): Promise<SelectionRecord> {
    return this.#activate(activationId, candidateId, context, selectionHash({ candidateId }));
  }
  async #activate(activationId: string, candidateId: string, context: unknown, requestDigest: string): Promise<SelectionRecord> {
    this.#assertOpen();
    const previous = this.#store.records.find(r => r.activationId === activationId);
    if (previous) {
      if (previous.requestDigest !== requestDigest) throw new HarnessControlError("REQUEST_CONFLICT", "Activation identity reused for another candidate");
      return structuredClone(previous);
    }
    const candidate = this.#candidate(candidateId);
    if (!activationId) throw new HarnessControlError("REQUEST_CONFLICT", "Activation identity required");
    if (!this.options.authorize) throw new HarnessControlError("AUTHORIZATION_REQUIRED", "Host activation authorizer is not configured");
    const request: AuthorizationRequest = { activationId, candidateId, harnessId: candidate.handle.harnessId, executionDigest: candidate.handle.executionDigest, expectedRevision: candidate.handle.expectedRevision };
    const decision = await this.options.authorize(Object.freeze(request), context);
    return this.#exclusive(async () => {
      const repeated = this.#store.records.find(r => r.activationId === activationId);
      if (repeated) {
        if (repeated.requestDigest !== requestDigest) throw new HarnessControlError("REQUEST_CONFLICT", "Activation identity conflict");
        return structuredClone(repeated);
      }
      this.#candidate(candidateId);
      this.#baseline(request.harnessId, request.expectedRevision);
      checkAuthorization(request, decision, this.options.now?.() ?? Date.now());
      const record = this.#record(activationId, requestDigest, candidate, decision);
      try {
        await this.#store.append(record);
        // No await after persistence: acquire/discard/close share this gate.
        const current = this.#manager.inspect().some(r => r.harnessId === request.harnessId && r.state === "current");
        if (current) this.#manager.activate(candidate.handle);
        else this.#manager.restore(candidate.handle, record.revision);
        this.#blocked.delete(request.harnessId);
        this.#candidates.delete(candidateId);
      } catch (error) { this.#blocked.set(request.harnessId, error); throw error; }
      try { this.options.onSelection?.(structuredClone(record)); } catch (error) { this.#diagnostic(error); }
      return structuredClone(record);
    });
  }
  discard(candidateId: string): Promise<void> {
    return this.#exclusive(async () => { const candidate = this.#candidate(candidateId); this.#candidates.delete(candidateId); return candidate; })
      .then(candidate => this.#manager.discard(candidate.handle));
  }
  async recoverBuiltin(activationId: string, expectedRevision: number, context?: unknown): Promise<SelectionRecord> {
    const repeated = this.#store.records.find(r => r.activationId === activationId);
    if (repeated) {
      if (repeated.harnessId !== "main" || repeated.previousRevision !== expectedRevision || !repeated.requestDigest.startsWith("recover:")) throw new HarnessControlError("REQUEST_CONFLICT", "Recovery identity conflict");
      return structuredClone(repeated);
    }
    this.#baseline("main", expectedRevision);
    const candidate = await this.#prepare("main", expectedRevision, await this.options.builtin());
    try { return await this.#activate(activationId, candidate.candidateId, context, `recover:${selectionHash({ expectedRevision })}`); }
    finally {
      if (this.#candidates.has(candidate.candidateId)) {
        try { await this.discard(candidate.candidateId); } catch (error) { this.#diagnostic(error); }
      }
    }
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
      return this.#manager.acquire(harnessId, generationId);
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
  #candidate(id: string): Candidate {
    const candidate = this.#candidates.get(id);
    if (!candidate) throw new HarnessControlError("CANDIDATE_NOT_READY", "Candidate is unavailable");
    return candidate;
  }
  #baseline(id: string, revision: number): SelectionRecord | undefined {
    const current = this.#store.latest(id);
    if ((current?.revision ?? 0) !== revision) throw new HarnessControlError("BASELINE_CONFLICT", "Harness selection changed");
    return current;
  }
  #record(activationId: string, requestDigest: string, candidate: Candidate, authorization: { actor: string; decisionId: string }): SelectionRecord {
    return { schemaVersion: 1, activationId, requestDigest, harnessId: candidate.handle.harnessId, previousRevision: candidate.handle.expectedRevision,
      revision: candidate.handle.expectedRevision + 1, executionDigest: candidate.handle.executionDigest, description: candidate.description,
      authorization: { actor: authorization.actor, decisionId: authorization.decisionId }, timestamp: new Date(this.options.now?.() ?? Date.now()).toISOString() };
  }
  async #load(description: SelectionDescription): Promise<HarnessMountRequest> {
    if (description.hostContractDigest !== selectionHash(this.options.compatibility)) throw new HarnessControlError("RESTART_REQUIRED", "Persisted Host contract fingerprint differs; prepare a compatible selection");
    const artifacts = await Promise.all(description.artifactIds.map(id => loadArtifact(this.options.artifactRoot, id)));
    return { hostContractDigest: description.hostContractDigest, composition: description.composition, artifacts: new Map(artifacts.map(a => [a.manifest.plugin.pluginId, a])), sharedServices: description.sharedServices };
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
    judgement: stage === "apply-swap" ? "新的一份 Harness 挂载失败，正在用的那一份没有变。" : "原地替换失败，已经换回旧版本。",
    nextStep: "按错误里的文件和插件改代码，再提交。",
  };
}
