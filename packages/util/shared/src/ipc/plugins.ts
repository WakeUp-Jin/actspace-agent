// 扩展 › 插件 页 IPC（`plugins.*`）。

/**
 * The bundled Python the bash tool exposes as `actspace-python` (`pythonRuntime.getStatus`), shown under the
 * 命令行 plugin row. `runtime` is null when this build ships none (development without `pnpm python-runtime:prepare`).
 */
export interface PythonRuntimeStatus {
  runtime: {
    version: string;
    /** Absolute path of the runtime root, for the "where is it" line. */
    root: string;
    corePackages: string[];
  } | null;
  /** The on-demand data extension (numpy, pandas, markitdown …). */
  extension: {
    packages: string[];
    state: "missing" | "installing" | "ready" | "failed";
    /** Wheels done out of total while installing. */
    progress?: { completed: number; total: number };
    /** Why the last install failed; cleared when a new one starts. */
    error?: string;
    /** Where hand-placed wheels are picked up from on offline machines. */
    localWheelsDirectory: string;
  };
}

/** One row of the 扩展 › 插件 page (`plugins.list`), computed in main from the plugin catalog, the startup switches and settings. */
export interface PluginListItem {
  /** Catalog Entry id; also the key of `settings.tools.plugins`. */
  id: string;
  title: string;
  description: string;
  scope: "global" | "session";
  /** Capability directory under `packages/`, such as `context`. */
  directory: string;
  canDisable: boolean;
  /** Whether the plugin was loaded at this launch. */
  loaded: boolean;
  /** The switch value in settings (what the next launch will load). */
  enabled: boolean;
  /** Why the plugin cannot do its job on this machine (for example the CLI it wraps is not installed); absent when available. */
  unavailableReason?: string;
  /** Current plugin settings (defaults filled in), keyed by setting name; only plugins that have settings carry it. */
  settings?: Record<string, string>;
  /** The saved settings differ from what this launch loaded; they apply after a restart. */
  settingsPendingRestart?: boolean;
}

/** When a change takes effect, as `PluginEdits` reports it (`EffectiveTiming`). */
export type PluginEffectiveTiming = "next-step" | "idle" | "restart";

/** One plugin inside a self-written bundle, for the bundle row's detail. */
export interface PluginBundlePlugin {
  /** Entry id: the built-in plugin it replaces, or the id it inserts. */
  id: string;
  side: "harness" | "host";
  /** Plugin folder inside the bundle. */
  folder: string;
  state: "运行中" | "未启用" | "被替换" | "加载失败" | "本次未加载";
  /** When a change to this plugin takes effect. */
  effective: PluginEffectiveTiming;
  /** Tool names the plugin adds. */
  tools: string[];
}

/** A self-written plugin bundle (`plugins.getBundles`); read from the Harness repository at the approved commit. */
export interface PluginBundleItem {
  /** Bundle name; also its folder in the repository. */
  name: string;
  /** The `harness.yml` switch: the next start (or the next step) loads the bundle. */
  enabled: boolean;
  /** `running` loaded and working; `failed` was skipped with an error; `disabled` switched off; `not-loaded` is enabled but this start did not load it (for example the built-in level). */
  status: "running" | "failed" | "disabled" | "not-loaded";
  plugins: PluginBundlePlugin[];
  /** Context targets changed by this bundle; absent on older Hosts. */
  textEntries?: number;
  skills?: number;
  /** Set with `failed`: the error as the Host recorded it. */
  failure?: { message: string; stack?: string };
  /** The latest timing among the bundle's plugins; what a switch change will take. */
  effective?: PluginEffectiveTiming;
}

/** A built-in plugin row's mark: which bundle replaced it, or what turned it off. */
export interface PluginBuiltinMark {
  /** Built-in entry id (the `PluginListItem.id`). */
  id: string;
  /** The bundle whose plugin replaced this one. */
  replacedBy?: string;
  /** What disabled it: a bundle's name, or `harness.yml` for the profile's own overrides. */
  disabledBy?: string;
}

/** The launcher level this start ran at; `builtin` and `last-good` mean a fallback happened. */
export type PluginLaunchLevel = "pending" | "approved" | "last-good" | "builtin";

/** The latest fallback recorded in `approved.json`. */
export interface PluginFallbackInfo {
  /** ISO time; the toast is shown once per value. */
  at: string;
  scope: "bundle" | "harness" | "host";
  bundle?: string;
  commit: string;
  failure: { message: string; stack?: string; pluginId?: string };
}

/** The "自写插件包" group of the 扩展 › 插件 page (`plugins.getBundles`). Works without a running Host: it is read from the repository and `approved.json`. */
export interface PluginBundlesState {
  /** Whether the Host is running; false means this is read straight from the repository. */
  hostRunning: boolean;
  harnessUsers?: number;
  pendingIdle?: { edit: string; commit: string } | null;
  /** Level this start ran at; null before a start succeeded. */
  level: PluginLaunchLevel | null;
  bundles: PluginBundleItem[];
  builtinMarks: PluginBuiltinMark[];
  /** The latest fallback record, if any. */
  fallback: PluginFallbackInfo | null;
  /**
   * The edit whose restart load failed and is still unresolved (status `restart-failed`, main has not moved on since); null if none.
   * While it exists, a fallback to the approved level keeps showing its reason; discarding, fixing or superseding the edit clears it.
   */
  fallbackEdit: string | null;
  /** An approved edit waiting for a restart, if any. */
  pendingRestart: { edit: string; commit: string } | null;
  /** The settings switch 「停用全部自写插件」 (what the next start will do). */
  customDisabled: boolean;
  /** The value this start ran with. */
  customDisabledAtStart: boolean;
}

export type PluginSetBundleEnabledInput = { bundle: string; enabled: boolean };

/** What `plugins.setBundleEnabled` reports; `failures` carry the Host's message and judgement. */
export interface PluginSetBundleEnabledResult {
  application: "pending-idle" | "applied" | "restart-required" | "conflict" | "check-failed" | "rejected" | "build-failed" | "load-failed" | "unavailable";
  effective?: PluginEffectiveTiming;
  failures?: { message: string; judgement?: string }[];
  /** The Host's next-step text. */
  nextStep: string;
}
