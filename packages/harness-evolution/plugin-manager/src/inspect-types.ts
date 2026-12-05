import type { FallbackRecord, LaunchLevel } from "@actspace/boot";
import type { PluginManifest } from "@actspace/cordis-adapter";
import type { CustomPluginManifest, EditFailure, EditStatus, EffectiveTiming, HarnessHistory } from "@actspace/harness-repo";

// `harness_inspect`'s input and views. Types only: the plugin entry (`plugin.ts`, `tools.ts`) uses them, and a copy of
// that entry must not pull in Host modules (`inspect.ts` builds the views from harness-repo).

export type InspectQuery = "entries" | "plugins" | "runtime" | "edits" | "history" | "context";
export type InspectInput = { query?: InspectQuery; plugin?: string; entry?: string };

/** What only the Host knows about this run, for `harness_inspect`. */
export type PluginEditsInspection = {
  /** The app's version (the runtime package's). */
  appVersion: string;
  /** The `actspace-docs` skill folder. */
  docsRoot?: string;
  /** The settings switch that starts the built-in Harness only. */
  customDisabled?: boolean;
};

export type PluginState = "运行中" | "未启用" | "被替换" | "加载失败" | "本次未加载";

export type InspectPlugin = {
  /** Entry id: the catalog id of a built-in plugin, the `insert` id or `replace` target of a custom one. */
  id: string;
  side: "harness" | "host";
  source: "内置" | `插件包 ${string}`;
  /** Plugin folder inside the bundle, for custom plugins. */
  folder?: string;
  pluginId: string;
  version: string;
  state: PluginState;
  /** Set with `被替换`: `<bundle>/<plugin folder>`. */
  replacedBy?: string;
  /** Set with `未启用` when a `disable` operation turned this built-in plugin off: the bundle's name, or `harness.yml` for the profile's own overrides. */
  disabledBy?: string;
  /** Set with `加载失败`: the error as the Host recorded it. */
  failure?: { message: string; stack?: string; dependsOn?: string };
  tools: string[];
  provides: string[];
  injects: string[];
  optionalInjects?: string[];
  /** Entries that use a service this one provides. Check before disabling or replacing it. */
  dependents: string[];
  effective: EffectiveTiming;
  effectiveReason: string;
  /** A copied built-in plugin: the version it was copied from and the built-in's version now. */
  copy?: { from: string; copiedVersion: string; builtinVersion: string | null; stale: boolean; note?: string };
};

export type InspectPluginDetail = InspectPlugin & {
  config: unknown;
  manifest: PluginManifest | CustomPluginManifest;
  /** Where its source is: the read-only copy for a built-in, the folder in the repository for a custom one. */
  sourceLocation: { root: string; entry: string; readOnly: boolean };
};

export type InspectGroup = { name: string; enabled: boolean; failure?: { message: string; stack?: string }; plugins: InspectPlugin[] };

export type InspectPluginsView = {
  query: "plugins";
  /** The commit the plugin list was read from (the approved one, or `main` before anything was approved). */
  commit: string | null;
  profile: { bundles: string[]; overrides: number } | null;
  groups: InspectGroup[];
  /** Problems reading the repository at that commit. */
  failures?: EditFailure[];
  plugin?: InspectPluginDetail;
};

export type InspectRuntimeView = {
  query: "runtime";
  appVersion: string;
  paths: { home: string; repo: string; worktrees: string; docs: string | null; sources: string; types: string };
  approvedCommit: string | null;
  mainCommit: string | null;
  /** Commits on `main` that were not approved (someone changed the repository outside the edit flow). Startup loads the approved commit. */
  unapproved: { approvedCommit: string | null; mainCommit: string; commits: string[]; judgement: string; nextStep: string } | null;
  /** Level this start used: pending, approved, last-good or builtin. */
  level: LaunchLevel | null;
  startedCommit: string | null;
  lastFallback: FallbackRecord | null;
  customDisabled: boolean;
  pending: { edit: string; commit: string } | null;
};

export type InspectEdit = {
  name: string;
  purpose: string;
  worktree: string;
  baseCommit: string;
  branch: string;
  status: EditStatus;
  statusText: string;
  /** Commits on `main` the edit's branch does not have yet; submit brings them in. */
  behindMain: number;
  failure?: EditFailure;
};

export type InspectEditsView = { query: "edits"; harnessUsers: number; edits: InspectEdit[] };
export type InspectHistoryView = { query: "history" } & HarnessHistory;
export type InspectOverview = {
  query: "overview";
  appVersion: string;
  bundles: { enabled: number; disabled: number };
  edits: { name: string; purpose: string; status: string }[];
  docs: string | null;
  next: string;
  context?: { modified: number; resident: import("@actspace/shared").ContextResidentUsage };
  /** Why the current Harness's context could not be inspected; no context counts are fabricated. */
  contextUnavailable?: string;
};
export type InspectContextView = { query: "context"; resident: import("@actspace/shared").ContextResidentUsage; warnings: readonly import("@actspace/shared").ContextTextWarning[]; groups: Readonly<Record<string, readonly import("@actspace/shared").ContextTextEntrySummary[]>>; entry?: import("@actspace/shared").ContextTextEntryDetail };
export type InspectResult = InspectContextView | { query: "entries"; entries: readonly import("@actspace/bundle").CompositionEntry[] } | InspectOverview | InspectPluginsView | InspectRuntimeView | InspectEditsView | InspectHistoryView;

