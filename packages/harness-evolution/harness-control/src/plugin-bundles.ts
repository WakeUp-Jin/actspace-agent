/**
 * `plugins.getBundles` / `plugins.setBundleEnabled`: the 「自写插件包」group of the 扩展 › 插件 page, mapped from
 * `harness_inspect` (`plugins` and `runtime` queries). The same mapping serves a running Host (live `PluginEdits`) and a
 * Host that never started (the runtime's offline inspector reads the repository and `approved.json` from disk).
 */
import {HostError, isRecord, type HostResult} from "@actspace/shared/host-protocol";
import {install,type Registry} from "@actspace/host-methods";
type PluginBundlesState=HostResult<"plugins.getBundles">;
type PluginSetBundleEnabledResult=HostResult<"plugins.setBundleEnabled">;
type PluginBundleItem=PluginBundlesState["bundles"][number];
type PluginBundlePlugin=PluginBundleItem["plugins"][number];
type PluginBuiltinMark=PluginBundlesState["builtinMarks"][number];
type PluginEffectiveTiming=PluginBundlePlugin["effective"];
type PluginFallbackInfo=NonNullable<PluginBundlesState["fallback"]>;
type PluginLaunchLevel=NonNullable<PluginBundlesState["level"]>;
/** The part of `harness_inspect`'s `plugins` view this page reads. */
type PluginsViewLike = {
  readonly groups: readonly {
    readonly name: string;
    readonly enabled: boolean;
    readonly failure?: { readonly message: string; readonly stack?: string };
    readonly plugins: readonly {
      readonly id: string;
      readonly side: "harness" | "host";
      readonly folder?: string;
      readonly state: PluginBundlePlugin["state"];
      readonly replacedBy?: string;
      readonly disabledBy?: string;
      readonly failure?: { readonly message: string; readonly stack?: string };
      readonly effective: PluginEffectiveTiming;
      readonly tools: readonly string[];
    }[];
  }[];
};

/** The part of its `runtime` view this page reads. */
type RuntimeViewLike = {
  readonly level: PluginLaunchLevel | null;
  readonly lastFallback: PluginFallbackInfo | null;
  readonly pending: { readonly edit: string; readonly commit: string } | null;
};

/** The part of its `edits` view this page reads. `InspectEdit` has no "attempted commit", so a failed edit is matched to the record by plugin id. */
type EditsViewLike = {
  /** How many leases hold the running Harness (sessions, background subagents, approval cards); absent from an offline inspector. */
  readonly harnessUsers?: number;
  readonly edits?: readonly {
    readonly name: string;
    readonly status: string;
    readonly behindMain?: number;
    readonly failure?: { readonly pluginId?: string };
  }[];
};

/**
 * The part of its `context` view this page reads: who touched each text entry. `appendedBy`, `replacedBy` and a bundle-owned
 * entry (a Skill the bundle added) are the only ways a bundle shows up; Skill entries are `skills/<name>`.
 */
export type ContextViewLike = {
  readonly groups?: Readonly<Record<string, readonly {
    readonly id: string;
    readonly owner?: { readonly kind: string; readonly bundle?: string };
    readonly appendedBy?: readonly string[];
    readonly replacedBy?: string;
  }[]>>;
};

export type PluginBundleInspector = { inspect(input: { query: "plugins" | "runtime" | "edits" | "context" }): Promise<unknown> };

/** Per bundle: how many ordinary text entries it changed and how many Skills it added or replaced. */
export function contextCounts(view: ContextViewLike | undefined): ReadonlyMap<string, { textEntries: number; skills: number }> {
  const counts = new Map<string, { textEntries: number; skills: number }>();
  for (const entries of Object.values(view?.groups ?? {})) {
    for (const entry of entries) {
      const bundles = new Set([...(entry.appendedBy ?? []), ...(entry.replacedBy ? [entry.replacedBy] : []), ...(entry.owner?.kind === "bundle" && entry.owner.bundle ? [entry.owner.bundle] : [])]);
      for (const bundle of bundles) {
        const count = counts.get(bundle) ?? { textEntries: 0, skills: 0 };
        if (entry.id.startsWith("skills/")) count.skills += 1; else count.textEntries += 1;
        counts.set(bundle, count);
      }
    }
  }
  return counts;
}

const BUILTIN_GROUP = "内置";
const TIMING_ORDER: readonly PluginEffectiveTiming[] = ["next-step", "idle", "restart"];

export async function readBundlesState(input: {
  readonly inspector: PluginBundleInspector;
  readonly hostRunning: boolean;
  /** The settings switch now; what the next start will do. */
  readonly customDisabled: boolean;
  /** The value this start ran with. */
  readonly customDisabledAtStart: boolean;
}): Promise<PluginBundlesState> {
  const [plugins, runtime, edits, context] = await Promise.all([
    input.inspector.inspect({ query: "plugins" }),
    input.inspector.inspect({ query: "runtime" }),
    // The edit list only refines the fallback banner; a failed read must not hide the rest of the page.
    input.inspector.inspect({ query: "edits" }).catch(() => ({ edits: [] })),
    // The text registry only exists while the Host runs (the offline inspector throws); without it the rows just omit the counts.
    input.inspector.inspect({ query: "context" }).catch(() => undefined),
  ]) as [PluginsViewLike, RuntimeViewLike, EditsViewLike, ContextViewLike | undefined];
  return mapBundlesState(plugins, runtime, edits, input, context);
}

export function mapBundlesState(
  plugins: PluginsViewLike,
  runtime: RuntimeViewLike,
  edits: EditsViewLike,
  input: { readonly hostRunning: boolean; readonly customDisabled: boolean; readonly customDisabledAtStart: boolean },
  context?: ContextViewLike,
): PluginBundlesState {
  const bundles: PluginBundleItem[] = [];
  const counts = contextCounts(context);
  const marks = new Map<string, { id: string; replacedBy?: string; disabledBy?: string }>();
  for (const group of plugins.groups) {
    if (group.name === BUILTIN_GROUP) {
      for (const plugin of group.plugins) {
        // One mark per entry id: the Harness and Host sides of the same entry are merged.
        const replacedBy = plugin.state === "被替换" && plugin.replacedBy ? plugin.replacedBy.split("/")[0]! : undefined;
        const disabledBy = plugin.state === "未启用" ? plugin.disabledBy : undefined;
        if (replacedBy === undefined && disabledBy === undefined) continue;
        marks.set(plugin.id, { ...marks.get(plugin.id), id: plugin.id, ...(replacedBy ? { replacedBy } : {}), ...(disabledBy ? { disabledBy } : {}) });
      }
      continue;
    }
    bundles.push(bundleOf(group, counts.get(group.name)));
  }
  const { pendingRestart, pendingIdle } = splitPending(runtime.pending, edits);
  return {
    hostRunning: input.hostRunning,
    ...(typeof edits.harnessUsers === "number" ? { harnessUsers: edits.harnessUsers } : {}),
    pendingIdle,
    level: runtime.level,
    bundles,
    builtinMarks: [...marks.values()] satisfies PluginBuiltinMark[],
    fallback: runtime.lastFallback,
    fallbackEdit: unresolvedFailedEdit(runtime.lastFallback, edits),
    pendingRestart,
    customDisabled: input.customDisabled,
    customDisabledAtStart: input.customDisabledAtStart,
  };
}

/**
 * `approved.json.pending` serves both waits: an edit waiting for the Harness to go idle (`pending-idle`) and one waiting for a restart.
 * They are told apart by the status of the edit of the same name; when that edit cannot be found (the edit list failed to read), it counts as waiting for a restart.
 */
function splitPending(pending: RuntimeViewLike["pending"], view: EditsViewLike): { pendingRestart: PluginBundlesState["pendingRestart"]; pendingIdle: PluginBundlesState["pendingIdle"] } {
  if (pending === null) return { pendingRestart: null, pendingIdle: null };
  const idle = (view.edits ?? []).some((edit) => edit.name === pending.edit && edit.status === "pending-idle");
  return idle ? { pendingRestart: null, pendingIdle: pending } : { pendingRestart: pending, pendingIdle: null };
}

/**
 * The edit behind the latest fallback while it is unresolved: a `restart-failed` edit that main has not moved past (`behindMain` 0).
 * Prefers the one whose failing plugin is the record's; without a plugin id on either side, any such edit.
 * Discarding the edit, fixing and resubmitting it (its status changes), or another approved edit merging (main moves on) clears it.
 */
function unresolvedFailedEdit(fallback: PluginFallbackInfo | null, view: EditsViewLike): string | null {
  if (fallback === null) return null;
  const failed = (view.edits ?? []).filter((edit) => edit.status === "restart-failed" && (edit.behindMain ?? 0) === 0);
  const pluginId = fallback.failure.pluginId;
  const same = pluginId === undefined ? undefined : failed.find((edit) => edit.failure?.pluginId === pluginId);
  return (same ?? failed.find((edit) => pluginId === undefined || edit.failure?.pluginId === undefined))?.name ?? null;
}

function bundleOf(group: PluginsViewLike["groups"][number], contextCount?: { textEntries: number; skills: number }): PluginBundleItem {
  const plugins: PluginBundlePlugin[] = group.plugins.flatMap((plugin) => plugin.folder === undefined ? [] : [{ id: plugin.id, side: plugin.side, folder: plugin.folder, state: plugin.state, effective: plugin.effective, tools: [...plugin.tools] }]);
  const failedPlugin = group.plugins.find((plugin) => plugin.state === "加载失败");
  const failure = group.failure ?? failedPlugin?.failure;
  let status: PluginBundleItem["status"];
  if (!group.enabled) status = "disabled";
  else if (failure !== undefined || failedPlugin !== undefined) status = "failed";
  else if (group.plugins.some((plugin) => plugin.state === "运行中")) status = "running";
  // A context-only bundle has no plugin to be 「running」; the registry holding its entries is what running means.
  else if (group.plugins.length === 0 && contextCount !== undefined) status = "running";
  else status = "not-loaded";
  const effective = plugins.reduce<PluginEffectiveTiming | undefined>((latest, plugin) => latest === undefined || TIMING_ORDER.indexOf(plugin.effective) > TIMING_ORDER.indexOf(latest) ? plugin.effective : latest, undefined);
  return {
    name: group.name,
    enabled: group.enabled,
    status,
    plugins,
    ...(contextCount?.textEntries ? { textEntries: contextCount.textEntries } : {}),
    ...(contextCount?.skills ? { skills: contextCount.skills } : {}),
    ...(status === "failed" ? { failure: failure ?? { message: "加载失败" } } : {}),
    ...(effective ? { effective } : {}),
  };
}

type SubmitLike = {
  /** `evaluating` 只出现在 Harness 工程师的被动修改里；用户在扩展页开关插件是主动修改，不会拿到它。 */
  readonly application: Exclude<PluginSetBundleEnabledResult["application"], "unavailable"> | "evaluating";
  readonly effective?: PluginEffectiveTiming;
  readonly failures?: readonly { readonly message: string; readonly judgement?: string }[];
  readonly nextStep: string;
};

export function mapSetBundleResult(result: SubmitLike): PluginSetBundleEnabledResult {
  if (result.application === "evaluating") throw new Error("开关插件是主动修改，不应进入评估。");
  return {
    application: result.application,
    ...(result.effective ? { effective: result.effective } : {}),
    ...(result.failures?.length ? { failures: result.failures.map((failure) => ({ message: failure.message, ...(failure.judgement ? { judgement: failure.judgement } : {}) })) } : {}),
    nextStep: result.nextStep,
  };
}

export function unavailableSetBundleResult(message: string): PluginSetBundleEnabledResult {
  return { application: "unavailable", failures: [{ message }], nextStep: "重启应用后再试。" };
}

export interface BundleOptions {
  inspector():Promise<PluginBundleInspector>;
  disabledBundles?(): readonly string[];
  setBundleDisabled?(name: string, disabled: boolean): Promise<void>;
  customDisabled():boolean;
  customDisabledAtStart:boolean;
  setBundleEnabled?(bundle:string,enabled:boolean):Promise<SubmitLike>;
}
type Reader = Omit<BundleOptions, "setBundleEnabled" | "setBundleDisabled">;
async function inspectBundles(options: Reader, hostRunning: boolean) {
  const state = await readBundlesState({
    inspector: await options.inspector(), hostRunning,
    customDisabled: options.customDisabled(), customDisabledAtStart: options.customDisabledAtStart,
  });
  const disabled = new Set(options.disabledBundles?.());
  return { ...state, bundles: state.bundles.map(item => disabled.has(item.name)
    ? { ...item, enabled: false, status: "disabled" as const } : item) };
}
/** The recovery profile and the live plugin share one read method. */
export function registerRecoveryBundleMethod(registry: Registry, options: Reader) {
  return mountBundles(registry, options);
}
export function registerBundleMethods(registry: Registry, options: BundleOptions) {
  const remove = mountBundles(registry, options, options);
  const off = registry.onProfileReady?.(() => {
    const pending = registry.pendingBundle;
    if (!pending || !options.setBundleEnabled) return;
    // Replay only the recorded target, never toggle relative to the current value.
    void registry.commitDomain?.(pending.expectedRevision, async () => {
      const result = await applyBundle(options, pending);
      if (!["applied","restart-required","pending-idle"].includes(result.application))
        throw new Error(result.nextStep);
    }, {bundle:pending.bundle, enabled:pending.enabled}).catch(error => console.error("插件开关恢复失败", error));
  });
  return () => { off?.(); remove(); };
}
// Plugin tool errors cross module boundaries, so use the same names as plugin-manager.
const inputErrors = new Set(["ToolInputError", "EditInputError", "InspectInputError", "CopyBuiltinError"]);
async function applyBundle(options: BundleOptions, p: {bundle:string; enabled:boolean}) {
  if (!options.setBundleEnabled) return unavailableSetBundleResult("服务尚未启动。");
  const recovering = p.enabled && options.disabledBundles?.().includes(p.bundle);
  if (recovering) {
    if (!options.setBundleDisabled) throw new Error("恢复设置不可用");
    await options.setBundleDisabled(p.bundle, false);
  }
  let result: PluginSetBundleEnabledResult;
  try {
    result = mapSetBundleResult(await options.setBundleEnabled(p.bundle, p.enabled));
  } catch (error) {
    if (isRecord(error) && typeof error.name === "string" && inputErrors.has(error.name))
      return { application: "rejected" as const, nextStep: "请检查插件包后重试。" };
    // A lost reply may follow a successful merge.
    throw new HostError("RECOVERY_BLOCKED", "插件开关结果未确认，请重启服务以恢复。", true);
  }
  if (recovering && ["applied", "restart-required", "pending-idle"].includes(result.application))
    return { ...result, application: "restart-required" as const, nextStep: "重启后生效。" };
  return result;
}
function mountBundles(registry: Registry, reader: Reader, options?: BundleOptions) {
  return install(registry, on => {
    on("plugins.getBundles", {}, () => inspectBundles(reader, !!options?.setBundleEnabled));
    if (!options) return;
    on("plugins.setBundleEnabled",{bundle:"s",enabled:"b"},p=>applyBundle(options,p));
  });
}
