/** When a change takes effect after it is applied. */
export type EffectiveTiming = "next-step" | "idle" | "restart";

/** Where in the submit process a failure happened. */
export type EditStage = "sync" | "check" | "build" | "apply" | "restart-load";

/** One failure reported back to the Agent: where it happened, what went wrong, and what to do next. */
export type EditFailure = {
  stage: EditStage;
  pluginId?: string;
  file?: string;
  line?: number;
  column?: number;
  message: string;
  stack?: string;
  judgement?: string;
  nextStep: string;
};

/** `bundles/<name>/package.json`. `type` is always `"module"`: the type check and the build treat every `.ts` file as ESM. */
export type BundlePackage = { name: string; version: string; description: string; type: "module" };

/** One operation in a bundle's `patch.yml` or the profile's `overrides`. */
export type BundlePatchOp =
  | { insert: { id: string; plugin: string } }
  | { replace: { target: string; plugin: string } }
  | { disable: string }
  | { config: { target: string; config: Record<string, unknown> } };

/** `bundles/<name>/plugins/<plugin>/manifest.json`. Static data; the Host never runs code to read it. */
export type CustomPluginManifest = {
  id: string;
  title: string;
  description: string;
  host: { required: string[]; optional: string[] };
  injects: string[];
  optionalInjects?: string[];
  contributions: { services: string[]; tools: string[]; events: string[]; contextSources?: string[] };
  /** Entry file relative to the plugin folder; exports `apply(ctx, config)`. Defaults to `plugin.ts`. A copied built-in keeps its own layout (e.g. `src/plugin.ts`). */
  entry?: string;
  /** Written by the Host when it copies a built-in plugin. */
  copiedFrom?: { plugin: string; version: string };
};

/** `harness.yml`: enabled bundles in order, then the profile's own overrides. */
export type HarnessProfile = { bundles: string[]; overrides: BundlePatchOp[] };

export type EditStatus = "editing" | "pending-idle" | "pending-restart" | "restart-failed";

/** One in-progress edit, kept under `edits/<name>.json` under `<dataRoot>/harness/state/`. */
export type EditRecord = {
  schemaVersion: 1;
  name: string;
  purpose: string;
  branch: string;
  worktree: string;
  baseCommit: string;
  sessionId: string;
  status: EditStatus;
  /** The approved commit this edit undoes (`plugin_edit_start` `revert`); the merge commit is then a 回滚. */
  revert?: string;
  failure?: EditFailure;
  /** Set with `pending-restart`: the commit fields worked out at submit, used when the restart merges the edit. */
  pendingMerge?: Omit<import("./merge.js").MergeInput, "trigger">;
};

export type SubmitApplication =
  | "applied"
  | "pending-idle"
  | "restart-required"
  | "conflict"
  | "check-failed"
  | "rejected"
  | "build-failed"
  | "load-failed";

export type SubmitResult = {
  application: SubmitApplication;
  /** What the edit is for (the edit record's `purpose`); `plugin_edit_submit` writes it as a `目的：` line. */
  purpose?: string;
  effective?: EffectiveTiming;
  commit?: string;
  summary?: string;
  conflicts?: string[];
  /** Set with `restart-required`: the Host plugins this edit touches. */
  hostPlugins?: string[];
  failures?: EditFailure[];
  nextStep: string;
};
