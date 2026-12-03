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

/**
 * Where an edit is. The first four are version 1's. A passive edit (proposed by the Harness engineer, V2-01 §8.2) adds the rest:
 *
 * ```
 * editing ──submit passes──▶ evaluating ──▶ pending-review ──approve──▶ approved-queued ──▶ pending-idle / pending-restart ──▶ applied (record removed)
 *    ▲                          │ worse                 │ reject → archived              │
 *    └──────────────────────────┘                       └───────────────────────────────┴─ sync conflict or check fails → expired
 * ```
 *
 * - `evaluating`: build done, `harness.evaluation` is running in the background; the edit holds no lock and no waiting slot.
 * - `pending-review`: waits for the user on the Harness self-improvement page; the review is stored next to the record.
 * - `approved-queued`: approved, but the single waiting slot (`approved.json` `pending`) is taken; continues when the earlier edit is applied.
 * - `expired`: on approval `main` had moved and the re-sync or re-check failed; `statusNote` says why. The worktree stays.
 * - `apply-failed`: approved, but applying it failed at a timing other than restart (next step or idle); old version keeps running, `failure` says where. Retryable.
 * - `restart-failed`: unchanged: applying it failed while loading after a restart.
 *
 * "生效失败" on the page is `apply-failed` or `restart-failed`. A *passive* edit that fails to apply goes to `apply-failed`; an *active* edit that fails at idle still goes back to `editing` with `failure` as in version 1.
 * Old records only have the first four values and read unchanged.
 */
export type EditStatus =
  | "editing"
  | "evaluating"
  | "pending-review"
  | "approved-queued"
  | "pending-idle"
  | "pending-restart"
  | "expired"
  | "apply-failed"
  | "restart-failed";

/** Who started the edit. A record without `trigger` is an active edit (version 1 never wrote the field). */
export type EditTrigger = { kind: "active" } | { kind: "passive"; /** The Harness engineer run that proposed it. */ runId: string; /** The Agent the run works on (`main`: the base, i.e. ordinary Sessions). Absent on older records: the base. */ agentId?: string };

/** One in-progress edit, kept under `edits/<name>.json` under `<dataRoot>/harness/state/`. */
export type EditRecord = {
  schemaVersion: 1;
  name: string;
  purpose: string;
  branch: string;
  worktree: string;
  baseCommit: string;
  sessionId: string;
  /**
   * The Agent whose harness this edit changes (an `agt_` id). Absent (or `main`): the base, as before Agents existed.
   * `name` is then the repository-wide key (`editKey`); `displayName` is the name the Agent chose.
   */
  agentId?: string;
  /** What the Agent called the edit; `name` carries the Agent's tag in front when `agentId` is set. */
  displayName?: string;
  /** `agentId` was reserved by an edit in a base Session: the Agent is created (and the Session handed over) when the edit is approved. */
  growth?: true;
  /** The name the user gave the Agent when approving a growth edit (kept while the approval waits in the queue). */
  agentName?: string;
  status: EditStatus;
  /** Active (the user asked in a conversation) or passive (a Harness engineer run). Absent means active. */
  trigger?: EditTrigger;
  /** Why the edit is `expired`, or why applying it failed; shown on the page. */
  statusNote?: string;
  /** When `status` last changed, ISO. */
  statusChangedAt?: string;
  /** The approved commit this edit undoes (`plugin_edit_start` `revert`); the merge commit is then a 回滚. */
  revert?: string;
  failure?: EditFailure;
  /** Set with `pending-restart`: the commit fields worked out at submit, used when the restart merges the edit. */
  pendingMerge?: Omit<import("./merge.js").MergeInput, "trigger">;
};

/** The trigger of a record: version 1 records have none and are active. */
export function editTrigger(record: Pick<EditRecord, "trigger">): EditTrigger {
  return record.trigger ?? { kind: "active" };
}

export type SubmitApplication =
  | "applied"
  | "pending-idle"
  | "restart-required"
  | "conflict"
  | "check-failed"
  | "rejected"
  | "build-failed"
  | "load-failed"
  /** 被动修改：提交后进入评估，结果出来再进待审核。 */
  | "evaluating";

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
