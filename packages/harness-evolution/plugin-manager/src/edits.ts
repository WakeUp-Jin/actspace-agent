import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, publishHarnessCommit, type ApprovedState, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import type { PluginArtifact, SharedArtifactModule } from "@actspace/cordis-adapter";
import type { ApplyResult, SelectionRecord, StartupReport } from "@actspace/harness-control";
import { EDIT_NAME_MAX, repairLegacyAgentGuidance, withMainRepoWrite } from "@actspace/harness-repo";
import {
  agentProfileFile, agentSource, AGENT_CONTEXT_BUNDLE, AGENT_CONTEXT_FILES, BASE_AGENT_ID, editBelongsTo, editKey, INITIAL_PROFILE, isBaseAgent, reserveAgentId, sharedPackageFailures,
  buildReview, checkContextFiles, contextReviewChanges, contextBundleNamesInRepo, gitSource, changedEntries, changedHostEntries, changedPathsBetween, checkComposition, classifyEffective, commitWorktree, discardEdit, EditInputError, editTrigger, ensureRepo, evolutionHistory, harnessPaths,
  headOf, history, isContextBundleListChange, listEdits, MAIN_BRANCH, mergeEdit, readEdit, readRepoAt, readReview, resolveComposition, runGit, setProfileBundle, settleArtifactChanges, startEdit, syncWithMain, touchedParts, writeEdit, writeReview,
  type BuiltinEntries, type BuiltinSources, type CheckCompositionInput, type CommitKind, type DiscardMeta, type DiscardResult, type EditFailure, type EditRecord, type EditStatus, type EditTrigger, type EffectiveTiming,
  type RepoContent, type ResolvedPatches, type StartEditInput, type StartEditResult, type SubmitResult, type TouchedParts,
} from "@actspace/harness-repo";
import {
  evaluationOutcomeProblem, harnessRevisionKey,
  type AgentConfigSummary, type ContextTextGetter, type ContextTextsView, type ContextTextVariables, type EvaluationOutcome, type EvolutionApplyResult, type EvolutionEditDetail, type EvolutionHistoryEntry, type HarnessEvaluationService, type HarnessEvaluationVersion,
} from "@actspace/shared";
import { type HostReadableFiles, type HostWritableRoots } from "@actspace/tool-runtime";
import { truncatePluginEditReview, type PluginEditEvidence, type PluginEditReview } from "@actspace/shared/runtime-v2";
import { reviewContextWarnings } from "./context-warnings.js";
import { buildBundle, checkImports, checkTypes, hostDigest, readBundleSources } from "./build.js";
import { editStatusText, editView, pluginsView, type InspectInput, type InspectResult, type InspectRuntimeView, type PluginEditsInspection } from "./inspect.js";
import { environmentProblem, EVALUATION_WORSE_NOTE, evaluationVerification, notEvaluated, renderWorseNotice, toEvolutionDetail, UNSUPPORTED_MESSAGE, worseNote } from "./passive.js";
import { COORDINATOR_NO_EVOLUTION, pluginEditText, type PluginEditTextName } from "./texts.js";
import { finishPendingEdit, HOST_EDIT_SESSION, queueRestartNotice, type FinishPendingResult, type PendingOutcome } from "./restart.js";

type Composition = CheckCompositionInput["base"]["composition"];

/** The running Harness, as `HarnessControl` gives it. */
export type PluginEditsHarness = {
  /** The composition a Harness runs now (`HarnessControl.inspect(id).current.description.composition`); `undefined` for an Agent whose Harness is not loaded. `harnessId` is `main` (the default) or an Agent id. */
  running(harnessId?: string): Composition | undefined;
  applyInPlace(selection: StartupSelection, context: { edit: string }, harnessId?: string): Promise<ApplyResult>;
  users(harnessId?: string): number;
  onIdle(work: (apply: (selection: StartupSelection, context: { edit: string }) => Promise<ApplyResult>) => Promise<void>, deferred?: () => void, harnessId?: string): () => void;
  /** What happened to the custom bundles when a Harness mounted this start (`HarnessControl.startupReport(id)`). */
  startup?(harnessId?: string): StartupReport | undefined;
};

/** Where one Session's plugin edits go. */
export type EditTarget = { kind: "base" } | { kind: "agent"; agentId: string } | { kind: "coordinator" };

/**
 * The roster and Session side of per-Agent evolution (design V1-02 §6, §8). Without it every edit is the base's.
 * A Session of an Agent edits that Agent; a base Session's edit grows a new Agent (created when the edit is approved);
 * a coordinator Session does not evolve in the first version.
 */
export type PluginEditsAgents = {
  targetOf(sessionId: string): EditTarget | Promise<EditTarget>;
  exists(agentId: string): Promise<boolean>;
  /** The Agent's name for the approval card; `undefined` when it has none (an Agent that does not exist yet). */
  nameOf?(agentId: string): Promise<string | undefined>;
  /**
   * After merging and persisting the approved selection, creates the Agent with the reserved id (`scope: "session"`: a local one that belongs to
   * `sessionId`; `"global"`: it goes to the roster). Publishing the roster's `added` event announces successful growth to the UI.
   */
  create(input: { agentId: string; name: string; description: string; sessionId: string; scope: "session" | "global" }): Promise<void>;
  /** Hands the Session to the Agent (after the merge). */
  adopt?(sessionId: string, agentId: string): Promise<void>;
  remove?(agentId: string): Promise<void>;
};

/** Which Agent a call is for. `sessionId` resolves it through `PluginEditsAgents.targetOf`; `agentId` says it outright (the Host's own edits). */
export type EditScope = { agentId?: string; sessionId?: string };

/** The user's answer to a plugin edit: approved, denied (with what they wrote), or the turn was stopped while asking. */
export type PluginEditDecision = { approved: true } | { approved: false; reason?: string; stopped?: true };

/** Asks the user once (T4.2 `requestPluginEdit`). `context` is the submitting tool call's context. */
export type PluginEditApproval = (review: PluginEditReview, context: unknown) => Promise<PluginEditDecision>;

export type PluginEditsOptions = {
  /** The Runtime's data root: the plugin repository, worktrees, edit records and `approved.json` all live under `<dataRoot>/harness/`. */
  dataRoot: string;
  artifactRoot: string;
  /** Shared modules of the running app; their specifiers are what plugin code may import besides relative paths and `node:`. */
  sharedModules: readonly SharedArtifactModule[];
  /** `plugin-types/` of the running app. */
  typesRoot: string;
  /** `plugin-sources/` and the built-in manifests, for copying and for the review baseline. */
  builtin: BuiltinSources;
  /** The built-in Harness composition and its artifacts. */
  base: (agentId?: string) => Promise<CheckCompositionInput["base"]>;
  /** Built-in entry ids by side (catalog `loaders`). */
  builtinEntries: BuiltinEntries;
  /** Host services, events, shared modules and codecs the composition is checked against. */
  compatibility: CheckCompositionInput["host"];
  /** Entry ids that set when a change takes effect (design V1-02 §6.2). */
  timing: { kernelEntries: ReadonlySet<string>; contextSourceEntries: ReadonlySet<string>; selfEntries: ReadonlySet<string> };
  harness: PluginEditsHarness;
  approve: PluginEditApproval;
  deliverNotices?: () => Promise<void>;
  /** The Host's context text table, which an Agent's text files are checked against too (an Agent's Harness registers the same built-in entries). */
  contextTexts?: () => import("@actspace/shared").ContextTextsService;
  /** The inspected Harness's read-only table (undefined: not loaded). Never substitutes the Host/main table for an Agent. */
  inspectContextTexts?: (agentId?: string) => import("@actspace/shared").ContextTextsView | undefined;
  /** Per-Agent evolution: where a Session's edits go and the roster side of growing a new Agent. */
  agents?: PluginEditsAgents;
  /** Worktrees are registered here for their editing session (writes and deletes pass without asking). */
  writableRoots?: Pick<HostWritableRoots, "add" | "remove">;
  /** The repository, the built-in sources and the types are registered here as read-only. */
  readableFiles?: Pick<HostReadableFiles, "addDirectory" | "removeDirectory">;
  /** App version, docs folder and the settings switch, for `harness_inspect`. */
  inspection?: PluginEditsInspection;
  /** Whether a Session is a Harness engineer's run (session header marker); its edits are passive (V2-01 §8). Without it every edit is active. */
  triggerOf?: (sessionId: string) => EditTrigger | undefined;
  /** What a passive edit is evaluated with (V2-02). Without it a passive edit goes to review as "未评估". */
  evaluation?: PluginEditsEvaluation;
  /** Errors of background work (evaluation, queued approvals); nobody awaits them. */
  onError?: (error: unknown) => void;
};

/** The evaluation side of the Host: the `harness.evaluation` service and the two selection files it compares. */
export type PluginEditsEvaluation = {
  /** `undefined` when the service is not mounted (then the edit is "not-evaluated"). May wait for it: at startup the Host mounts the evaluation plugin after the Runtime resumed the edits that were still evaluating. */
  service(): HarnessEvaluationService | undefined | Promise<HarnessEvaluationService | undefined>;
  /** Writes the selection files (`--harness` input) of the running Harness and of `candidate` under the edit's evaluation folder. */
  versions(input: { editName: string; candidate: StartupSelection; /** The Agent whose Harness is the baseline (absent: the base). */ agentId?: string }): Promise<{ current: HarnessEvaluationVersion; candidate: HarnessEvaluationVersion }>;
};

/** What a passive edit adds to `plugin_edit_submit`: why, and what it rests on (required for a passive edit). */
export type PassiveSubmitExtra = { reason?: string; evidence?: readonly PluginEditEvidence[]; replay?: readonly string[] };


/** A status change of an edit, for `subscribe` (the `harness.evolution` page follows the passive ones). */
export type PluginEditChange = { name: string; status: EditStatus | "removed"; passive: boolean; agentId?: string };

type Steps = { extra?: PassiveSubmitExtra; approval: { context: unknown } | null; merge?: { kind: CommitKind; bundle: string }; beforeApply?(): void };
/** The Agent an edit changes; `undefined` is the base. */
const agentOf = (record: Pick<EditRecord, "agentId">): string | undefined => (isBaseAgent(record.agentId) ? undefined : record.agentId);
type Checked = { context?: Awaited<ReturnType<typeof checkContextFiles>> & { before?: ContextTextsView }; repo: RepoContent; resolved: ResolvedPatches; composition: Composition };
type PrepareMode = "active" | "submit" | "approve";
type Prepared = {
  checked: Checked; base: CheckCompositionInput["base"]; state: ApprovedState; approvedCommit: string; decided: EffectiveTiming;
  kernelPlugins: string[]; hostPlugins: string[]; review: PluginEditReview;
};
type Prepare = { ok: true; value: Prepared } | { ok: false; result: SubmitResult };
type Built = { ok: true; selection: StartupSelection } | { ok: false; failures: EditFailure[] };
type Tail = {
  summary: string; merge?: { kind: CommitKind; bundle: string };
  /** Extra "验证" lines of the commit message (the evaluation, for a passive edit). */
  verification: string[];
  /** Passive: the result goes on the edit record, nothing is written back to a Session, and no caller waits for the idle apply. */
  passive: boolean;
  /** Passive and evaluated `passed`: the candidate's result becomes the baseline once it is applied. */
  adopt: boolean;
  fail: (application: SubmitResult["application"], failures: EditFailure[], extra?: Partial<SubmitResult>) => Promise<SubmitResult>;
};

/**
 * The edit flow of design V1-03 §1: start, submit (commit → sync → check → approve → build → apply →
 * merge), discard, and the settings switch that enables or disables a bundle. Every step that
 * touches the repository runs under one in-process lock. A failure stops the flow there: `main` is
 * unchanged, the worktree stays, and the result says where it stopped and what to do next.
 *
 * A *passive* edit (started in a Harness engineer's Session, V2-01 §8) splits the flow in two. The front half
 * (commit, sync, check, build) ends at `evaluating`: the call returns at once and the evaluation runs in the
 * background without holding the lock. Its outcome puts the edit into `pending-review` (with the outcome in the
 * review), or, when worse, back to `editing` with the report sent to the engineer's Session. The back half
 * (`decide`, `retry`, `abandon`) is called by the page, without a Session: approving re-syncs, re-checks and
 * rebuilds, then applies; its result stays on the edit record.
 */
export class PluginEdits {
  #gate: Promise<unknown> = Promise.resolve();
  #closed = false;
  readonly #cancelIdle = new Map<string, () => void>();
  readonly #pendingCompletions = new Map<string, Promise<SubmitResult>>();
  readonly #worktrees = new Map<string, string>();
  readonly #readable: string[] = [];
  readonly #evaluations = new Map<string, AbortController>();
  readonly #tasks = new Set<Promise<void>>();
  readonly #listeners = new Set<(change: PluginEditChange) => void>();

  constructor(private readonly options: PluginEditsOptions) {}

  /** Registers read-only roots and resumes existing edits. A fresh installation needs Git only on its first edit. */
  open(): Promise<void> {
    return this.#exclusive(async () => {
      const { repo } = harnessPaths(this.options.dataRoot);
      if (existsSync(join(repo, ".git"))) {
        // Finish interrupted initialization and repair legacy guidance before existing edits resume.
        await ensureRepo(this.options.dataRoot);
        await withMainRepoWrite(this.options.dataRoot, () => repairLegacyAgentGuidance(this.options.dataRoot));
      }
      for (const root of [repo, this.options.builtin.sourcesRoot, this.options.typesRoot]) {
        this.options.readableFiles?.addDirectory(root);
        this.#readable.push(root);
      }
      const edits = await listEdits(this.options.dataRoot);
      for (const edit of edits) this.#allow(edit);
      // After a restart: an evaluation that was cut off runs again; approvals that waited for the slot go on.
      for (const edit of edits) if (edit.status === "evaluating") this.#resumeEvaluation(edit.name);
      this.#scheduleDrain();
    });
  }

  /** Follows the status of every edit (changes, and removal once merged or archived). Returns the unsubscribe. */
  subscribe(listener: (change: PluginEditChange) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /**
   * `harness_inspect` (design V1-04 §2): without a query an overview; `plugins` the tree of built-in and custom plugins
   * (with `plugin`, one plugin's config, manifest and source); `runtime` paths, commits and how this start went;
   * `edits` the open edits; `history` recent commits and discarded edits.
   */
  async inspect(input: InspectInput = {}, scope: EditScope = {}): Promise<InspectResult> {
    const agent = (await this.#target(scope)).agentId;
    return this.#inspect(input, agent, scope.sessionId);
  }

  /** The edits `harness_inspect` lists: the Agent's own; in a base Session also the growth edit of that Session (its Agent does not exist yet). */
  async #visibleEdits(agent: string | undefined, sessionId: string | undefined): Promise<EditRecord[]> {
    return (await listEdits(this.options.dataRoot)).filter(record => editBelongsTo(record, agent) || (agent === undefined && sessionId !== undefined && record.growth === true && record.sessionId === sessionId));
  }

  #inspectionTexts(agent: string | undefined): import("@actspace/shared").ContextTextsView | undefined {
    return this.options.inspectContextTexts ? this.options.inspectContextTexts(agent) : agent === undefined ? this.options.contextTexts?.() : undefined;
  }

  async #inspect(input: InspectInput, agent: string | undefined, sessionId?: string): Promise<InspectResult> {
    if (input.plugin !== undefined && input.query !== "plugins") throw new EditInputError("plugin 只能和 query: \"plugins\" 一起用。");
    if (input.entry !== undefined && input.query !== "context") throw new EditInputError(`entry 只能和 query: "context" 一起用，现在 query 是 ${input.query ?? "没填"}。`);
    const { dataRoot } = this.options;
    const paths = harnessPaths(dataRoot);
    const appVersion = this.options.inspection?.appVersion ?? "unknown";
    const docs = this.options.inspection?.docsRoot ?? null;
    const contextUnavailable = agent === undefined
      ? "上下文文本登记表没有启动；请启动 Host 后查询。"
      : "这个 Agent 的 Harness 尚未加载，暂时无法查询它的上下文文本；请先在它的会话中运行一轮后重试。";
    switch (input.query) {
      case undefined: {
        const edits = await this.#visibleEdits(agent, sessionId);
        const repo = await this.#readApproved(agent);
        const texts = this.#inspectionTexts(agent);
        return {
          query: "overview", appVersion,
          bundles: { enabled: repo.value?.bundles.size ?? 0, disabled: repo.value?.disabledBundles.length ?? 0 },
          edits: edits.map((record) => ({ name: record.displayName ?? record.name, purpose: record.purpose, status: editStatusText(record.status) })),
          ...(texts ? { context: { modified: texts.list().filter(entry => entry.owner.kind === "bundle" || entry.appendedBy.length || entry.replacedBy).length, resident: texts.snapshot().resident } } : { contextUnavailable }),
          docs, next: "查询项：entries（运行中的完整条目表）、plugins（插件树，可带 plugin 看单个插件）、runtime（路径、提交、这次启动）、edits（进行中的修改）、history（最近的提交）、context（文本登记表：每个文本条目的默认文本、追加和覆盖，加常驻用量；可带 entry）。",
        };
      }
      case "plugins": {
        const repo = await this.#readApproved(agent);
        const entryFile = input.plugin === undefined ? undefined : await builtinEntryFile(this.options.builtin.sourcesRoot, input.plugin);
        return pluginsView({
          repo: repo.value, commit: repo.commit, ...(repo.failures ? { failures: repo.failures } : {}),
          builtinEntries: this.options.builtinEntries, builtinManifests: this.options.builtin.builtinManifests,
          running: this.options.harness.running(agent)?.entries, state: await readApprovedState(this.options.dataRoot, agent), startup: this.options.harness.startup?.(agent),
          customDisabled: this.options.inspection?.customDisabled ?? false, timing: this.options.timing,
          sourcesRoot: this.options.builtin.sourcesRoot, repoRoot: paths.repo, builtinEntryFile: (id) => (id === input.plugin ? entryFile : undefined),
        }, input.plugin);
      }
      case "context": {
        const texts = this.#inspectionTexts(agent);
        if (!texts) throw new EditInputError(contextUnavailable);
        const snapshot = texts.snapshot();
        const detail = input.entry ? texts.entry(input.entry) : undefined;
        const entries = detail ? [detail] : texts.list(input.entry);
        const groups: Record<string, import("@actspace/shared").ContextTextEntrySummary[]> = {};
        for (const entry of entries) (groups[entry.id.split("/")[0]!] ??= []).push(entry);
        return { query: "context", resident: snapshot.resident, warnings: snapshot.warnings, groups, ...(detail ? { entry: detail } : {}) };
      }
      case "entries": return { query: "entries", entries: this.options.harness.running(agent)?.entries ?? [] };
      case "runtime": return this.#runtimeView(appVersion, docs, agent);
      case "edits": {
        const edits = await this.#visibleEdits(agent, sessionId);
        return { query: "edits", harnessUsers: this.options.harness.users(agent) ?? 0, edits: await Promise.all(edits.map(async (record) => editView(record, await behindMain(paths.repo, record.branch)))) };
      }
      case "history": return { query: "history", ...forAgent(await history(dataRoot, "all"), agent) };
      default: throw new EditInputError(`不认识的查询项 ${String(input.query)}。可以用 entries、plugins、runtime、edits、history、context，或者不带 query 看概览。`);
    }
  }

  async #runtimeView(appVersion: string, docs: string | null, agent?: string): Promise<InspectRuntimeView> {
    const paths = harnessPaths(this.options.dataRoot);
    const state = await readApprovedState(this.options.dataRoot, agent);
    const main = (await headOf(paths.repo)) ?? null;
    const approved = state.approved?.commit ?? null;
    const baseline = approved ?? (main && await rootCommit(paths.repo));
    let unapproved: InspectRuntimeView["unapproved"] = null;
    // An Agent's part of the repository is not a comparison of commit ids: main also moves for other Agents' edits.
    if (agent === undefined && main && baseline && main !== baseline) {
      const commits = (await runGit(paths.repo, ["log", "--format=%h %s", `${baseline}..${MAIN_BRANCH}`])).stdout.split("\n").filter(Boolean);
      if (commits.length > 0) {
        unapproved = {
          approvedCommit: approved, mainCommit: main, commits,
          judgement: `仓库的 main 有 ${commits.length} 条提交没有经过审批，启动时加载的是已批准的提交 ${approved ?? "（还没有）"}。`,
          nextStep: "要保留这些改动，开一个修改把它们走一遍提交流程；不要的话，从 main 上撤掉它们。",
        };
      }
    }
    const startup = this.options.harness.startup?.(agent);
    return {
      query: "runtime", appVersion,
      paths: { home: paths.home, repo: paths.repo, worktrees: paths.worktrees, docs, sources: this.options.builtin.sourcesRoot, types: this.options.typesRoot },
      approvedCommit: approved, mainCommit: main, unapproved,
      level: startup?.level ?? null, startedCommit: startup?.commit ?? null,
      lastFallback: state.fallbacks.at(-1) ?? null,
      customDisabled: this.options.inspection?.customDisabled ?? false,
      pending: state.pending ? { edit: state.pending.edit, commit: state.pending.commit } : null,
    };
  }

  /** The repository at the approved commit (what runs), or at `main` before anything was approved; an Agent's own part for an Agent. */
  async #readApproved(agent?: string): Promise<{ value: RepoContent | null; commit: string | null; failures?: EditFailure[] }> {
    const { repo } = harnessPaths(this.options.dataRoot);
    if (!existsSync(join(repo, ".git"))) return { value: null, commit: null };
    const state = await readApprovedState(this.options.dataRoot, agent);
    const approved = state.approved?.commit;
    const commit = approved && approved !== "builtin" ? approved : (await headOf(repo)) ?? null;
    if (commit === null) return { value: null, commit: null };
    const read = await readRepoAt(this.options.dataRoot, commit, agent);
    return read.ok ? { value: read.value, commit } : { value: null, commit, failures: read.failures };
  }

  /** The registry's `get` when the Host has one; otherwise the defaults in `texts.ts` (library use and unit tests). */
  #getText(): ContextTextGetter | undefined {
    const texts = this.options.contextTexts?.();
    return texts ? (id, variables) => texts.get(id, variables) : undefined;
  }
  #getTextOption(): { getText?: ContextTextGetter } {
    const getText = this.#getText();
    return getText ? { getText } : {};
  }
  #t(name: PluginEditTextName, variables: ContextTextVariables = {}): string {
    return pluginEditText(name, variables, this.#getText());
  }

  /**
   * Which Agent a call is for. An explicit `agentId` wins; else the Session's owner through `agents.targetOf`; without that port, the base.
   * A coordinator Session does not evolve in the first version.
   */
  async #target(scope: EditScope): Promise<{ agentId?: string; kind: "base" | "agent" }> {
    if (scope.agentId !== undefined) return isBaseAgent(scope.agentId) ? { kind: "base" } : { agentId: scope.agentId, kind: "agent" };
    const agents = this.options.agents;
    if (!agents || scope.sessionId === undefined || scope.sessionId === HOST_EDIT_SESSION) return { kind: "base" };
    // A Harness engineer's Session works on the Agent its run is for, not on its own (base) owner.
    const trigger = this.options.triggerOf?.(scope.sessionId);
    if (trigger?.kind === "passive") return trigger.agentId !== undefined && !isBaseAgent(trigger.agentId) ? { agentId: trigger.agentId, kind: "agent" } : { kind: "base" };
    const target = await agents.targetOf(scope.sessionId);
    if (target.kind === "coordinator") throw new EditInputError(this.#t("coordinator-no-evolution"));
    return target.kind === "agent" ? { agentId: target.agentId, kind: "agent" } : { kind: "base" };
  }

  /**
   * Which Agent a new edit changes and under which id. A passive edit works on the Agent its run is for; an active one on its Session's
   * Agent. In a base Session (or an ordinary-Session proposal) the edit grows a new Agent: an id is reserved, the Agent is created when the edit is approved.
   * The same Session keeps one reservation; a passive proposal one per edit name.
   */
  async #startTarget(input: StartEditInput, trigger: EditTrigger | undefined): Promise<{ agentId?: string; growth?: true }> {
    if (input.agentId !== undefined) return isBaseAgent(input.agentId) ? {} : { agentId: input.agentId };
    if (!this.options.agents || input.sessionId === HOST_EDIT_SESSION) return {};
    if (trigger?.kind === "passive") {
      const agent = trigger.agentId;
      if (agent !== undefined && !isBaseAgent(agent)) return { agentId: agent };
    } else {
      const target = await this.#target({ sessionId: input.sessionId });
      if (target.agentId !== undefined) return { agentId: target.agentId };
    }
    // Growth: reuse this edit's (or this Session's) open reservation, so a resumed `plugin_edit_start` finds its worktree again.
    const passive = trigger?.kind === "passive";
    const open = (await listEdits(this.options.dataRoot)).find(record => record.growth === true && record.sessionId === input.sessionId && editTrigger(record).kind === (passive ? "passive" : "active") && (!passive || (record.displayName ?? record.name) === input.name));
    return { agentId: open?.agentId ?? reserveAgentId(), growth: true };
  }

  /** The record of `name` for this scope: the Agent's namespaced key, or the plain name; in a base Session also a growth edit of that Session. */
  async #locate(name: string, scope: EditScope): Promise<EditRecord> {
    const target = await this.#target(scope);
    const direct = await readEdit(this.options.dataRoot, editKey(target.agentId, name));
    if (direct) return direct;
    if (target.agentId === undefined && scope.sessionId !== undefined) {
      const grown = (await listEdits(this.options.dataRoot)).find(record => record.growth === true && record.sessionId === scope.sessionId && (record.displayName ?? record.name) === name);
      if (grown) return grown;
    }
    return this.#record(name);
  }

  /** `plugin_edit_start`: branch and worktree from the current `main`; the worktree becomes writable for this session. */
  start(input: StartEditInput): Promise<StartEditResult> {
    return this.#exclusive(async () => {
      const trigger = input.trigger ?? this.options.triggerOf?.(input.sessionId);
      const target = await this.#startTarget(input, trigger);
      const result = await startEdit(this.options.dataRoot, { ...input, ...(trigger ? { trigger } : {}), ...target }, this.options.builtin);
      this.#allow(result.record);
      this.#changed(result.record, result.record.status);
      return result;
    });
  }

  /**
   * `plugin_edit_submit`: the seven steps of design V1-03 §1. A passive edit takes `extra` (reason and evidence are
   * required) and ends the front half at `evaluating`; the evaluation and what follows run in the background.
   */
  submit(name: string, summary: string, context: unknown, extra: PassiveSubmitExtra = {}, scope: EditScope = {}): Promise<SubmitResult> {
    let key = name;
    return this.#exclusive<SubmitResult>(async () => {
      const record = await this.#locate(name, scope);
      key = record.name;
      // The purpose goes with the result: the approval line in a reloaded history reads it from the tool result text.
      if (editTrigger(record).kind === "passive") return { ...(await this.#submitPassive(record, summary, extra)), purpose: record.purpose };
      return { ...(await this.#submit(record, summary, { approval: { context }, extra })), purpose: record.purpose };
    }).then(async result => result.application === "pending-idle" && this.#pendingCompletions.get(key) ? await this.#pendingCompletions.get(key)! : result);
  }

  /**
   * `plugin_edit_discard`: keeps the worktree content as an archive ref, then removes the edit. A passive edit can be
   * discarded by its engineer while it is being edited, evaluated or expired; once it waits for the user it is theirs to decide.
   */
  discard(name: string, reason: string, scope: EditScope = {}): Promise<DiscardResult> {
    return this.#exclusive(async () => {
      const record = await this.#locate(name, scope);
      if (editTrigger(record).kind !== "passive") return this.#discardNow(record, reason);
      this.#assertStatus(record, ["editing", "evaluating", "expired"], "放弃");
      return this.#discardNow(record, reason, { result: "已放弃", ...(record.statusNote?.startsWith(EVALUATION_WORSE_NOTE) ? { because: "evaluation-worse" as const } : {}) });
    });
  }

  /**
   * The user's answer to a passive edit in `pending-review` (the page, no Session). Reject archives it with the
   * reason (`discardEdit`). Approve re-syncs, re-checks and rebuilds, then takes the waiting slot and applies; when the
   * slot is taken it waits as `approved-queued`; a conflict or a failed check makes it `expired`.
   */
  decide(name: string, decision: "approve" | "reject", reason?: string, agentName?: string): Promise<EvolutionApplyResult> {
    return this.#exclusive(async () => {
      let record = await this.#passiveRecord(name, ["pending-review"], decision === "approve" ? "批准" : "拒绝");
      if (decision === "approve") {
        const given = agentName?.trim();
        if (given && record.growth) record = { ...record, agentName: given };
        return this.#applyApproved(record);
      }
      const userReason = reason?.trim();
      await this.#discardNow(record, userReason || "用户拒绝", { result: "已拒绝", ...(userReason ? { userReason } : {}) });
      return { outcome: "rejected" };
    });
  }

  /** Runs the apply step again for a passive edit whose apply failed (`apply-failed`, or `restart-failed`). */
  retry(name: string): Promise<EvolutionApplyResult> {
    return this.#exclusive(async () => this.#applyApproved(await this.#passiveRecord(name, ["apply-failed", "restart-failed"], "重试")));
  }

  /** Archives a passive edit that expired or failed to apply, without a reason (the page's 放弃). */
  abandon(name: string): Promise<void> {
    return this.#exclusive(async () => {
      const record = await this.#passiveRecord(name, ["expired", "apply-failed", "restart-failed"], "放弃");
      await this.#discardNow(record, "已放弃", { result: "已放弃", ...(record.status === "expired" ? { because: "expired" as const } : {}) });
    });
  }

  /** Every passive edit that is on the page: waiting for review first, then the ones being processed. Edits still being written are not here. */
  async evolutionEdits(filter: { agentId?: string } = {}): Promise<EvolutionEditDetail[]> {
    const details: EvolutionEditDetail[] = [];
    for (const record of await listEdits(this.options.dataRoot)) {
      if (filter.agentId !== undefined && !editBelongsTo(record, filter.agentId)) continue;
      const detail = toEvolutionDetail(record, await this.#storedReview(record), await this.#agentLabel(record));
      if (detail) details.push(detail);
    }
    return details.sort((a, b) => Number(b.status === "pending-review") - Number(a.status === "pending-review"));
  }

  /** One passive edit's detail; `undefined` when it is gone, still being edited, or not a passive edit. */
  async evolutionEdit(name: string): Promise<EvolutionEditDetail | undefined> {
    const record = await readEdit(this.options.dataRoot, name);
    return record ? toEvolutionDetail(record, await this.#storedReview(record), await this.#agentLabel(record)) : undefined;
  }

  /** Which Agent a page row is about: its id and name, and whether approving it creates the Agent. */
  async #agentLabel(record: EditRecord): Promise<{ agentId: string; agentName?: string; createsAgent?: true } | undefined> {
    const agent = agentOf(record);
    if (agent === undefined) return undefined;
    const creates = record.growth === true && !(await this.options.agents?.exists(agent));
    const name = creates ? record.agentName : await this.options.agents?.nameOf?.(agent);
    return { agentId: agent, ...(name ? { agentName: name } : {}), ...(creates ? { createsAgent: true as const } : {}) };
  }

  /** The history page (V2-03 §3.6): applied, rejected and abandoned edits, active and passive, newest first. */
  evolutionHistory(filter: { agentId?: string } = {}): Promise<EvolutionHistoryEntry[]> {
    return evolutionHistory(this.options.dataRoot, filter);
  }


  /**
   * What the roster shows for an Agent: the packages its approved `harness.yml` enables, and the files of its own `context/`
   * folder (relative to it). Empty for an Agent with nothing approved yet, or when the repository cannot be read.
   */
  async agentConfig(agentId: string): Promise<AgentConfigSummary> {
    const { value } = await this.#readApproved(agentId);
    if (value === null) return { bundles: [], contextFiles: [] };
    const prefix = "context/";
    return {
      bundles: [...value.bundles.keys()].filter(name => name !== AGENT_CONTEXT_BUNDLE),
      contextFiles: (value.bundles.get(AGENT_CONTEXT_BUNDLE)?.files ?? []).filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length)),
    };
  }

  /**
   * The settings switch: the Host opens its own edit that only changes `harness.yml`'s `bundles`,
   * then checks, builds, applies and merges it without asking. On failure the Host's edit is
   * discarded (nobody else would finish it) and the result says why.
   */
  setBundleEnabled(bundle: string, enabled: boolean, scope: EditScope = {}): Promise<SubmitResult> {
    let key = "";
    let applying = false;
    return this.#exclusive<SubmitResult>(async () => {
      const verb = enabled ? "启用" : "停用";
      const agent = (await this.#target(scope)).agentId;
      const suffix = `-${Date.now().toString(36)}`;
      const name = `${enabled ? "enable" : "disable"}-${bundle}`.slice(0, EDIT_NAME_MAX - suffix.length).replace(/-+$/, "") + suffix;
      const { record } = await startEdit(this.options.dataRoot, { name, purpose: `${verb}插件包 ${bundle}`, sessionId: HOST_EDIT_SESSION, ...(agent ? { agentId: agent } : {}) });
      key = record.name;
      try {
        // An Agent's list of packages is its own `harness.yml` (not yet there for an Agent that never evolved).
        const file = join(record.worktree, ...(agent ? agentProfileFile(agent).split("/") : ["harness.yml"]));
        const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return INITIAL_PROFILE; throw error; });
        const next = setProfileBundle(text, bundle, enabled);
        if (next === text) {
          await discardEdit(this.options.dataRoot, record, "没有改动");
          return { application: "applied", nextStep: `插件包 ${bundle} 已经是${verb}状态。` };
        }
        await mkdir(join(file, ".."), { recursive: true });
        await writeFile(file, next);
        const result = await this.#submit(record, `${verb}插件包 ${bundle}`, {
          approval: null, merge: { kind: "修改", bundle }, beforeApply: () => { applying = true; },
        });
        if (result.application !== "applied" && result.application !== "restart-required" && result.application !== "pending-idle") await discardEdit(this.options.dataRoot, record, `${verb}失败`);
        return result;
      } catch (error) {
        try { await discardEdit(this.options.dataRoot, record, `${verb}出错`); } catch { /* the original error matters more */ }
        throw error;
      }
    }).then(async result => result.application === "pending-idle" && this.#pendingCompletions.get(key) ? await this.#pendingCompletions.get(key)! : result)
      .catch((cause): SubmitResult => {
        // Once activation or merge has begun even an input error in a hook may follow a successful write.
        if (applying) throw new Error("插件开关结果未确认", { cause });
        return { application: "rejected", nextStep: "未能准备插件修改，请检查插件包后重试。" };
      });
  }

  /**
   * The restart half of an Agent's Harness that was loaded with its `pending` version (the app quit before the idle apply): merges the edit
   * when it loaded, records the failure when it did not (`finishPendingEdit`), under the edit lock. The base does the same at startup (`launchWithFallback`).
   */
  finishPending(agentId: string | undefined, outcome: PendingOutcome): Promise<FinishPendingResult> {
    return this.#exclusive(async () => {
      const result = await finishPendingEdit({ dataRoot: this.options.dataRoot, ...(agentId && !isBaseAgent(agentId) ? { agentId } : {}) }, outcome);
      if (result.status !== "none") {
        await this.options.deliverNotices?.();
        await this.#refreshed(result.edit, false);
        this.#scheduleDrain();
      }
      return result;
    });
  }

  /** Stops the evaluations (they run again after the next start), waits for the step in progress, then unregisters every root this instance added. */
  async close(): Promise<void> {
    if (this.#closed) return;
    for (const cancel of this.#cancelIdle.values()) cancel();
    this.#cancelIdle.clear();
    for (const controller of this.#evaluations.values()) controller.abort();
    this.#closed = true;
    await this.#gate.catch(() => undefined);
    await Promise.allSettled([...this.#tasks]);
    for (const name of [...this.#worktrees.keys()]) this.#revoke(name);
    for (const root of this.#readable.splice(0)) this.options.readableFiles?.removeDirectory(root);
    this.#listeners.clear();
  }

  /** The active flow: commit, sync, check, ask the user, build, apply, merge. */
  async #submit(record: EditRecord, summary: string, steps: Steps): Promise<SubmitResult> {
    const prepared = await this.#prepare(record, summary, "active");
    if (!prepared.ok) return prepared.result;
    const review = truncatePluginEditReview({ ...prepared.value.review, reason: steps.extra?.reason ?? `用户要求：${record.purpose}`, ...(steps.extra?.evidence ? { evidence: steps.extra.evidence } : {}) });
    prepared.value.review = review;
    await writeReview(this.options.dataRoot, record.name, { schemaVersion: 1, commitSummary: summary, review });
    if (steps.approval) {
      const decision = await this.options.approve(review, steps.approval.context);
      if (!decision.approved) {
        const nextStep = decision.stopped
          ? "这一轮被停止了，修改还在，可以再次提交。"
          : `用户拒绝了这次修改${decision.reason ? `：${decision.reason}` : ""}。修改还在 worktree 里，按用户的意见改了再提交，或者用 plugin_edit_discard 放弃。`;
        return { application: "rejected", summary: review.summary.join("\n"), nextStep };
      }
    }
    const built = await this.#build(record, prepared.value);
    if (!built.ok) return this.#failed(record, "build-failed", built.failures);
    steps.beforeApply?.();
    return this.#tail(record, prepared.value, built.selection, {
      summary, ...(steps.merge ? { merge: steps.merge } : {}), verification: [], passive: false, adopt: false,
      fail: (application, failures, extra) => this.#failed(record, application, failures, extra),
    });
  }

  /** The passive front half: commit, sync, check, build; then the evaluation starts in the background and the call returns. */
  async #submitPassive(record: EditRecord, summary: string, extra: PassiveSubmitExtra): Promise<SubmitResult> {
    const { dataRoot } = this.options;
    this.#assertStatus(record, ["editing", "expired"], "提交");
    const reason = extra.reason?.trim();
    if (!reason) throw new EditInputError("被动修改提交时必须写 reason：一句话说明为什么要改这里。");
    if (!extra.evidence || extra.evidence.length === 0) throw new EditInputError("被动修改提交时必须写 evidence：至少一条依据（可以带 sessionId，指向出问题的会话）。");
    const prepared = await this.#prepare(record, summary, "submit");
    if (!prepared.ok) return prepared.result;
    const built = await this.#build(record, prepared.value);
    if (!built.ok) return this.#failed(record, "build-failed", built.failures);
    const review = truncatePluginEditReview({ ...prepared.value.review, reason, evidence: extra.evidence.map(item => ({ ...item })), ...(extra.replay ? { replaySessions: extra.replay } : {}) });
    await writeReview(dataRoot, record.name, { schemaVersion: 1, commitSummary: summary.trim() || `修改 ${record.name}`, review });
    const next = await this.#transition(record, "evaluating");
    this.#revoke(record.name);
    this.#startEvaluation(next, built.selection, review.hostPlugins);
    return {
      application: "evaluating", effective: review.effective, summary: review.summary.join("\n"),
      ...(review.hostPlugins.length > 0 ? { hostPlugins: [...review.hostPlugins] } : {}),
      nextStep: "已提交评估：评估在后台跑，要等一阵。评估通过，或者评估不到、没评估，修改进入待审核，由用户决定；评估变差，报告会送回这个会话，到时再改再提交，或者放弃。现在可以结束这一轮。",
    };
  }

  /** Steps 0–3 and the review: the waiting slot (active only), commit, sync, check, when it takes effect, what the user is shown. */
  async #prepare(record: EditRecord, summary: string, mode: PrepareMode): Promise<Prepare> {
    const { dataRoot } = this.options;
    // Approving does not touch the record on a failure: the caller turns it into `expired`.
    const fail = (application: SubmitResult["application"], failures: EditFailure[], extra: Partial<SubmitResult> = {}): Promise<Prepare> =>
      (mode === "approve" ? Promise.resolve(this.#failure(application, failures, extra)) : this.#failed(record, application, failures, extra)).then(result => ({ ok: false as const, result }));

    const agent = agentOf(record);
    const state = await readApprovedState(dataRoot, agent);
    // A passive edit waits for the slot after the user approves (`#applyApproved`), not here.
    if (mode === "active" && state.pending) {
      return fail("check-failed", [{
        stage: "check", message: `有一个修改在等待生效：${state.pending.edit}。`,
        judgement: `有一个修改在等待生效：${state.pending.edit}。生效后再提交，或者先放弃它。`,
        nextStep: `等待生效或请用户重启应用；或者用 plugin_edit_discard 放弃 ${state.pending.edit}，再提交这次修改。`,
      }]);
    }

    // 1 commit
    if (mode !== "approve") {
      const committed = await commitWorktree(record, summary);
      if (committed.status === "empty") return { ok: false, result: { application: "check-failed", failures: [{ stage: "check", message: "没有可以提交的改动。", nextStep: committed.nextStep }], nextStep: committed.nextStep } };
      if (committed.status === "unresolved") return fail("conflict", committed.failures, { conflicts: committed.failures.flatMap((item) => (item.file ? [item.file] : [])) });
    }

    // 2 sync
    const synced = await syncWithMain(record);
    if (synced.status === "conflict") {
      // Approving leaves nothing half-merged in the worktree: the edit expires and stays as it was committed.
      if (mode === "approve") await runGit(record.worktree, ["merge", "--abort"]).catch(() => undefined);
      return fail(synced.result.application, synced.result.failures ?? [], { ...synced.result });
    }

    // 3 check
    const { repo } = harnessPaths(dataRoot);
    const approvedCommit = state.approved?.commit ?? (await rootCommit(repo)) ?? MAIN_BRANCH;
    const checked = await this.#check(record, approvedCommit);
    if (!checked.ok) return fail("check-failed", checked.failures);

    const base = await this.options.base(agent);
    const before = this.options.harness.running(agent) ?? base.composition;
    // The check composes stand-in artifacts, so against what runs every custom entry would look replaced: keep only the entries this edit touches.
    const touched = await this.#touchedSinceApproved(state.approved?.commit, record.branch, checked.value.repo, agent);
    const compared = [
      ...changedEntries(before.entries, checked.value.composition.entries),
      ...changedHostEntries(state.approved?.hostPatch ?? emptyPatch("custom-bundles-host"), checked.value.resolved.host),
    ];
    const textBundles = checked.value.context?.before?.snapshot().bundles ?? (agent === undefined ? this.options.contextTexts?.().snapshot().bundles : undefined) ?? [];
    const changes = touched ? settleArtifactChanges(compared, checked.value.resolved.custom, touched, new Set([...contextBundleNamesInRepo(checked.value.repo), ...textBundles.map(bundle => bundle.name), ...(touched?.contextOwners ?? [])])) : compared;
    const contextSources = new Set([...this.options.timing.contextSourceEntries, ...checked.value.resolved.custom.filter((item) => (item.plugin.manifest.contributions.contextSources ?? []).length > 0).map((item) => item.entryId)]);
    const timing = classifyEffective(changes, { before: before.entries, after: checked.value.composition.entries, kernelEntries: this.options.timing.kernelEntries, contextSourceEntries: contextSources, selfEntries: this.options.timing.selfEntries });
    // An Agent's Harness has no restart of its own: what would wait for a restart waits for the Agent's next idle moment instead.
    const decided: EffectiveTiming = agent !== undefined && timing.effective === "restart" ? "idle" : timing.effective;
    // Enabling a text-only bundle only rewrites the bundle list of `context-files`: no kernel code changed, so it is not listed (the timing above still counts it).
    const kernelPlugins = changes.filter((change) => change.side === "harness" && this.options.timing.kernelEntries.has(change.entryId) && !isContextBundleListChange(change)).map((change) => change.entryId);
    const hostPlugins = changes.filter((change) => change.side === "host").map((change) => change.entryId);

    // 4 the review the user is shown
    const contextBefore = checked.value.context?.before ?? this.options.contextTexts?.();
    const contextPaths = checked.value.context ? await changedPathsBetween(dataRoot, agent ? MAIN_BRANCH : approvedCommit, record.branch, agent) : [];
    const context = checked.value.context && contextBefore ? contextReviewChanges(contextBefore, checked.value.context.view, contextPaths) : undefined;
    const warnings = checked.value.context && contextBefore ? reviewContextWarnings(checked.value.context.warnings, contextPaths, context ?? [], contextBefore, checked.value.context.view) : [];
    const review = await buildReview({ dataRoot, edit: record, approvedCommit, sourcesRoot: this.options.builtin.sourcesRoot, timing: { effective: decided, kernelPlugins, hostPlugins }, ...(agent ? { agentId: agent, diffBase: MAIN_BRANCH } : {}), ...(context ? { context } : {}) });
    if (!review.ok) return fail("check-failed", [{ stage: "check", message: review.message, nextStep: "按消息改正后再提交。" }]);
    if (agent) {
      const creates = record.growth === true && !(await this.options.agents?.exists(agent));
      const name = creates ? record.agentName ?? agentNameFor(record) : await this.options.agents?.nameOf?.(agent);
      review.review = { ...review.review, agent: { id: agent, ...(name ? { name } : {}), ...(creates ? { isNew: true } : {}) } };
    }
    if (warnings.length) review.review = { ...review.review, summary: [...review.review.summary, ...warnings.map(warning => `上下文提醒：${warning.bundle ?? ""}/${warning.path ?? warning.entryId ?? ""}：${warning.message}`)] };
    return { ok: true, value: { checked: checked.value, base, state, approvedCommit, decided, kernelPlugins, hostPlugins, review: review.review } };
  }

  /** Step 5: builds every bundle the composition uses, checks the result against the Host once more, and works out the selection to apply. */
  async #build(record: EditRecord, prepared: Prepared): Promise<Built> {
    const { dataRoot } = this.options;
    const { repo } = harnessPaths(dataRoot);
    const { checked, base } = prepared;
    const built = new Map<string, PluginArtifact>();
    const staged = await this.#stage(record);
    try {
      for (const bundle of previewBundles(checked.resolved, checked.repo)) {
        const result = await buildBundle({ bundleRoot: staged.rootOf(bundle), sharedModules: this.options.sharedModules, artifactRoot: this.options.artifactRoot });
        if (!result.ok) return { ok: false, failures: result.failures };
        built.set(bundle, result.artifact);
      }
    } finally { await staged.dispose(); }
    const final = resolveComposition({ builtin: this.options.builtinEntries, profile: checked.repo.profile, bundles: checked.repo.bundles, artifacts: built });
    if (!final.ok) return { ok: false, failures: final.failures };
    // The check above used stand-in artifacts; the built ones also carry their shared-module imports.
    const recheck = checkComposition({ base, patches: final.value, host: this.options.compatibility });
    if (!recheck.ok) return { ok: false, failures: recheck.failures.map((failure) => ({ ...failure, stage: "build" as const })) };
    const branchHead = (await headOf(repo, record.branch)) ?? record.branch;
    return {
      ok: true,
      selection: {
        commit: branchHead,
        hostDigest: hostDigest(this.options.sharedModules),
        bundles: Object.fromEntries([...built].map(([bundle, artifact]) => [bundle, artifact.artifactId])),
        hostEntries: [...new Set(final.value.host.operations.map((op) => (op.kind === "insert" ? op.entry.entryId : op.target)))],
        ...(final.value.harness.operations.length > 0 ? { harnessPatch: final.value.harness } : {}),
        ...(final.value.host.operations.length > 0 ? { hostPatch: final.value.host } : {}),
      },
    };
  }

  /** Steps 6–7: apply (now, when idle, or after a restart) and merge. */
  async #tail(record: EditRecord, prepared: Prepared, selection: StartupSelection, tail: Tail): Promise<SubmitResult> {
    const { dataRoot } = this.options;
    const { decided, review, hostPlugins, state, approvedCommit } = prepared;
    const agent = agentOf(record);
    const verification = ["检查通过", "构建成功", EFFECTIVE_TEXT[decided], ...tail.verification];
    const summary = tail.summary;

    // An Agent whose Harness is not loaded (a new one, or one unloaded after being idle) has nothing to apply in place: its next turn loads the approved version.
    if (agent !== undefined && this.options.harness.running(agent) === undefined) return this.#tailUnloaded(record, prepared, selection, tail, verification);

    // 6 apply
    if (decided === "restart" || decided === "idle") {
      // The merge waits for the restart (`finishPendingEdit`); its commit fields are worked out now, with the review at hand.
      const merge = tail.merge ?? (await this.#mergeLabel(record, approvedCommit, review));
      const pendingMerge = { ...merge, summary, changes: review.summary, verification };
      await writeApprovedState(dataRoot, { ...(await readApprovedState(dataRoot, agent)), pending: { ...selection, edit: record.name } }, agent);
      const { failure: _cleared, statusNote: _note, ...rest } = record;
      const waiting = { ...rest, status: decided === "idle" ? "pending-idle" as const : "pending-restart" as const, statusChangedAt: new Date().toISOString(), pendingMerge };
      await writeEdit(dataRoot, waiting);
      this.#changed(waiting, waiting.status);
      if (decided === "idle") {
        let resolveCompletion: ((result: SubmitResult) => void) | undefined;
        let rejectCompletion: ((error: unknown) => void) | undefined;
        const pendingResult: SubmitResult = { application: "pending-idle", effective: "idle", nextStep: tail.passive ? "已批准；等进行中的对话都结束后生效。" : "已批准；等进行中的对话都结束后生效；这一轮里还用不到新行为；结果会写回这个会话。" };
        // A passive edit's result goes on its record; nobody waits for it.
        if (!tail.passive && this.options.harness.users(agent) === 0) {
          const completion = new Promise<SubmitResult>((resolve, reject) => { resolveCompletion = resolve; rejectCompletion = reject; });
          this.#pendingCompletions.set(record.name, completion);
          void completion.then(() => undefined, () => undefined).finally(() => { if (this.#pendingCompletions.get(record.name) === completion) this.#pendingCompletions.delete(record.name); });
        } else this.#pendingCompletions.delete(record.name);
        const cancelIdle = this.options.harness.onIdle(apply => this.#exclusive(async () => {
          const current = await readApprovedState(dataRoot, agent);
          if (current.pending?.edit !== record.name) { resolveCompletion?.(pendingResult); return; }
          const applied = await apply(selection, { edit: record.name });
          const outcome = await finishPendingEdit({ dataRoot, mode: "idle", ...(agent ? { agentId: agent } : {}), restore: () => this.#restoreApproved(state.approved, record.name, agent, apply) }, applied.ok ? { ok: true } : { ok: false, failure: applied.failure, error: Object.assign(new Error(applied.failure.message), { stack: applied.failure.stack }), ...(applied.failure.pluginId ? { pluginId: applied.failure.pluginId } : {}) });
          if (outcome.status === "applied") {
            this.#revoke(record.name);
            if (tail.adopt && applied.ok) await this.#adoptBaseline(record.name, applied.record);
          }
          await this.options.deliverNotices?.();
          await this.#refreshed(record.name, tail.passive);
          this.#scheduleDrain();
          resolveCompletion?.(outcome.status === "applied" ? { application: "applied", effective: "idle", commit: outcome.commit, nextStep: "已生效。" } : { application: "load-failed", effective: "idle", ...(!applied.ok ? { failures: [applied.failure] } : {}), nextStep: "未生效；详情用 harness_inspect 查 edits。" });
        }).catch(error => { rejectCompletion?.(error); throw error; }), () => resolveCompletion?.(pendingResult), agent);
        this.#cancelIdle.set(agent ?? BASE_AGENT_ID, () => { cancelIdle?.(); resolveCompletion?.(pendingResult); });
        return pendingResult;
      }
      return {
        application: "restart-required", effective: "restart", summary: review.summary.join("\n"), hostPlugins,
        nextStep: `这次修改涉及 Host 插件（${hostPlugins.join("、")}），重启应用后生效。请用户重启；重启后的结果会写回这个会话，也能在 harness_inspect 的 edits 里查到。`,
      };
    }
    const effective = decided;
    const applied = await this.options.harness.applyInPlace(selection, { edit: record.name }, agent);
    if (!applied.ok) return tail.fail("load-failed", [{ ...applied.failure }]);

    // 7 merge
    const merge = tail.merge ?? (await this.#mergeLabel(record, approvedCommit, review));
    const merged = await mergeEdit(dataRoot, record, { ...merge, summary, changes: review.summary, verification }, this.#getTextOption());
    if (merged.status !== "merged") {
      const restored = await this.#restoreApproved(state.approved, record.name, agent);
      const failures = merged.status === "blocked" ? merged.failures : [{ stage: "sync" as const, message: "这次修改和 main 一样，没有可合并的内容。", nextStep: merged.nextStep }];
      return tail.fail("conflict", restored ? failures : [...failures, { stage: "sync", message: "合并没有完成，运行中的 Harness 也没能换回已批准的版本；重启应用会加载已批准的版本。", nextStep: "按上一条错误处理后重新提交。" }]);
    }
    publishHarnessCommit(dataRoot, merged.commit, agent);
    await writeApprovedState(dataRoot, { ...(await readApprovedState(dataRoot, agent)), approved: { ...selection, commit: merged.commit } }, agent);
    this.#revoke(record.name);
    this.#changed(record, "removed");
    if (tail.adopt) await this.#adoptBaseline(record.name, applied.record);
    return {
      application: "applied", effective, commit: merged.commit, summary: review.summary.join("\n"),
      nextStep: "已生效：这一轮的下一步就能用到新的插件。",
    };
  }

  /**
   * An approved edit of an Agent whose Harness is not loaded. Nothing runs that could fail to switch: the merge and the approved state are
   * written now, and the Agent's next turn loads the approved version (and falls back to its last good one if it does not load). A growth edit first
   * merges and saves the selection before creating the Agent (roster, with the reserved id) and handing the Session to it. A failed merge publishes no growth.
   */
  async #tailUnloaded(record: EditRecord, prepared: Prepared, selection: StartupSelection, tail: Tail, verification: string[]): Promise<SubmitResult> {
    const { dataRoot } = this.options;
    const agent = agentOf(record)!;
    const { review, approvedCommit } = prepared;
    const agents = this.options.agents;
    const creates = record.growth === true && !(await agents?.exists(agent));
    const passive = editTrigger(record).kind === "passive";
    if (creates && !agents) return tail.fail("load-failed", [{ stage: "apply", message: this.#t("agent-roster-missing"), nextStep: this.#t("agent-roster-missing-next-step") }]);
    const merge = tail.merge ?? (await this.#mergeLabel(record, approvedCommit, review));
    const merged = await mergeEdit(dataRoot, record, { ...merge, summary: tail.summary, changes: review.summary, verification: [...verification.slice(0, 2), "下一轮生效", ...tail.verification] }, this.#getTextOption());
    if (merged.status !== "merged") {
      const failures = merged.status === "blocked" ? merged.failures : [{ stage: "sync" as const, message: "这次修改和 main 一样，没有可合并的内容。", nextStep: merged.nextStep }];
      return tail.fail("conflict", failures);
    }
    publishHarnessCommit(dataRoot, merged.commit, agent);
    await writeApprovedState(dataRoot, { ...(await readApprovedState(dataRoot, agent)), approved: { ...selection, commit: merged.commit } }, agent);
    if (creates) {
      try { await agents!.create({ agentId: agent, name: record.agentName ?? agentNameFor(record), description: record.purpose, sessionId: record.sessionId, scope: passive ? "global" : "session" }); }
      catch (error) { return tail.fail("load-failed", [{ stage: "apply", message: this.#t("agent-create-failed", { error: error instanceof Error ? error.message : String(error) }), nextStep: this.#t("agent-create-failed-next-step") }]); }
    }
    this.#revoke(record.name);
    this.#changed(record, "removed");
    // The Session belongs to the new Agent from here on; a Session that is gone does not undo the approval.
    if (creates && !passive) await agents?.adopt?.(record.sessionId, agent).catch(error => this.options.onError?.(error));
    return { application: "applied", effective: "next-step", commit: merged.commit, summary: review.summary.join("\n"), nextStep: this.#t(creates ? "agent-created" : "agent-updated") };
  }

  /** A failed step of the active flow: the failure goes on the record, and the result says where it stopped. */
  async #failed(record: EditRecord, application: SubmitResult["application"], failures: EditFailure[], extra: Partial<SubmitResult> = {}): Promise<SubmitResult> {
    const first = failures[0];
    if (first) await writeEdit(this.options.dataRoot, { ...record, failure: first });
    return this.#failure(application, failures, extra);
  }

  #failure(application: SubmitResult["application"], failures: EditFailure[], extra: Partial<SubmitResult> = {}): SubmitResult {
    return { application, failures, nextStep: failures[0]?.nextStep ?? "按错误改了再提交。", ...extra };
  }

  // ── Passive back half ──

  /** Approve and retry: re-sync, re-check, rebuild, then take the waiting slot and apply (or wait for the slot). The result stays on the record. */
  async #applyApproved(record: EditRecord): Promise<EvolutionApplyResult> {
    const { dataRoot } = this.options;
    const stored = await this.#storedReview(record);
    if (!stored) return this.#applyFailed(record, [{ stage: "apply", message: "审阅内容没有了（review.json 缺失），不能批准。", nextStep: "放弃这个修改，让 Harness 工程师重新提出。" }]);
    const state = await readApprovedState(dataRoot, agentOf(record));
    if (state.pending) {
      await this.#transition(record, "approved-queued");
      return { outcome: "approved", effective: stored.review.effective, applied: false };
    }
    const prepared = await this.#prepare(record, "", "approve");
    if (!prepared.ok) return this.#expire(record, prepared.result.failures?.[0]?.message ?? prepared.result.nextStep);
    const built = await this.#build(record, prepared.value);
    if (!built.ok) return this.#applyFailed(record, built.failures);
    // The timing and the files may have changed with `main`; what the engineer wrote and the evaluation stay.
    const review = truncatePluginEditReview({
      ...prepared.value.review,
      ...(stored.review.reason ? { reason: stored.review.reason } : {}),
      ...(stored.review.evidence ? { evidence: stored.review.evidence } : {}),
      ...(stored.review.evaluation ? { evaluation: stored.review.evaluation } : {}),
      ...(stored.review.replay ? { replay: stored.review.replay } : {}),
      ...(stored.review.replaySessions ? { replaySessions: stored.review.replaySessions } : {}),
    });
    await writeReview(dataRoot, record.name, { ...stored, review });
    const result = await this.#tail(record, { ...prepared.value, review }, built.selection, {
      summary: stored.commitSummary, verification: [evaluationVerification(stored.review.evaluation)], passive: true, adopt: stored.review.evaluation?.status === "passed",
      fail: (application, failures, extra) => this.#applyFailed(record, failures).then(() => this.#failure(application, failures, extra)),
    });
    switch (result.application) {
      case "applied": return { outcome: "approved", effective: result.effective ?? prepared.value.decided, applied: true };
      case "pending-idle": case "restart-required": return { outcome: "approved", effective: prepared.value.decided, applied: false };
      default: return { outcome: "failed", message: result.failures?.[0]?.message ?? result.nextStep };
    }
  }

  /** The approval cannot go on: `main` moved and the re-sync or re-check failed. The worktree stays; `abandon` archives it. */
  async #expire(record: EditRecord, message: string): Promise<EvolutionApplyResult> {
    this.#allow(await this.#transition(record, "expired", message));
    return { outcome: "expired", message };
  }

  /** Applying failed after the approval; the old version keeps running and `retry` runs the step again. */
  async #applyFailed(record: EditRecord, failures: EditFailure[]): Promise<EvolutionApplyResult> {
    const failure = failures[0] ?? { stage: "apply" as const, message: "生效失败。", nextStep: "重试，或者放弃这个修改。" };
    await this.#transition(record, "apply-failed", failure.message, { failure });
    return { outcome: "failed", message: failure.message };
  }

  /** Approvals that waited for the slot go on, oldest first, while the slot is free. */
  #scheduleDrain(): void {
    if (this.#closed) return;
    void this.#exclusive(() => this.#drain()).catch(error => this.options.onError?.(error));
  }

  async #drain(): Promise<void> {
    // Each Harness has its own waiting slot: the oldest queued approval whose Agent's slot is free goes first.
    let queued: EditRecord | undefined;
    for (const record of (await listEdits(this.options.dataRoot)).filter(record => record.status === "approved-queued").sort((a, b) => (a.statusChangedAt ?? "").localeCompare(b.statusChangedAt ?? ""))) {
      if (!(await readApprovedState(this.options.dataRoot, agentOf(record))).pending) { queued = record; break; }
    }
    if (!queued) return;
    await this.#applyApproved(queued);
    await this.#drain();
  }

  // ── Evaluation ──

  /** Starts the evaluation of a passive edit in the background (V2-02): it does not hold the lock; its outcome comes back through `#finishEvaluation`. */
  #startEvaluation(record: EditRecord, selection: StartupSelection, hostPlugins: readonly string[]): void {
    const controller = new AbortController();
    this.#evaluations.set(record.name, controller);
    const aborted = new Promise<never>((_resolve, reject) => controller.signal.addEventListener("abort", () => reject(new Error("评估被取消")), { once: true }));
    const task: Promise<void> = (async () => {
      let outcome: EvaluationOutcome;
      try { outcome = await Promise.race([this.#evaluate(record.name, selection, hostPlugins, controller.signal), aborted]); }
      catch (error) {
        if (controller.signal.aborted) return;
        this.options.onError?.(error);
        outcome = notEvaluated("error", `评估出错：${error instanceof Error ? error.message : String(error)}`);
      }
      if (controller.signal.aborted || this.#closed) return;
      await this.#exclusive(() => this.#finishEvaluation(record.name, outcome));
    })().catch(error => this.options.onError?.(error)).finally(() => {
      if (this.#evaluations.get(record.name) === controller) this.#evaluations.delete(record.name);
      this.#tasks.delete(task);
    });
    this.#tasks.add(task);
  }

  /** After a restart cut an evaluation off: work out the candidate again (sync, check, build) and run it again. */
  #resumeEvaluation(name: string): void {
    void this.#exclusive(async () => {
      const record = await readEdit(this.options.dataRoot, name);
      if (!record || record.status !== "evaluating") return;
      const prepared = await this.#prepare(record, "", "approve");
      if (!prepared.ok) { await this.#expire(record, prepared.result.failures?.[0]?.message ?? prepared.result.nextStep); return; }
      const built = await this.#build(record, prepared.value);
      if (!built.ok) { await this.#expire(record, built.failures[0]?.message ?? "构建失败。"); return; }
      this.#startEvaluation(record, built.selection, prepared.value.review.hostPlugins);
    }).catch(error => this.options.onError?.(error));
  }

  /** One evaluation: Host plugins in the change, no service or a missing environment, then `harness.evaluation`. Anything but a result is `not-evaluated`. */
  async #evaluate(name: string, selection: StartupSelection, hostPlugins: readonly string[], signal: AbortSignal): Promise<EvaluationOutcome> {
    // The evaluation runs the command-line Harness in a container: Host plugins are out of its reach (V2-03 §3.4).
    if (hostPlugins.length > 0) return { status: "unsupported", message: UNSUPPORTED_MESSAGE };
    const evaluation = this.options.evaluation;
    const service = await evaluation?.service();
    if (!evaluation || !service) return notEvaluated("environment", "评估服务没有启动（harness.evaluation 不可用）。");
    const problem = environmentProblem(await service.checkEnvironment());
    if (problem) return notEvaluated("environment", problem);
    const agent = agentOf((await readEdit(this.options.dataRoot, name)) ?? {});
    const versions = await evaluation.versions({ editName: name, candidate: selection, ...(agent ? { agentId: agent } : {}) });
    const stored = await readReview(this.options.dataRoot, name);
    const outcome = await service.evaluate({ editName: name, current: versions.current, candidate: versions.candidate, hostPlugins,
      ...(stored?.review.reason ? { reason: stored.review.reason } : {}), ...(stored?.review.replaySessions ? { replay: stored.review.replaySessions } : {}) }, signal);
    const invalid = evaluationOutcomeProblem(outcome);
    return invalid ? notEvaluated("error", `评估服务返回的结果不合法：${invalid}`) : outcome;
  }

  /** The evaluation is over. Worse: back to `editing`, the report goes to the engineer's Session. Anything else: into review with the outcome. */
  async #finishEvaluation(name: string, outcome: EvaluationOutcome): Promise<void> {
    const { dataRoot } = this.options;
    const record = await readEdit(dataRoot, name);
    if (!record || record.status !== "evaluating") return;
    if (outcome.status === "worse") {
      const stored = await readReview(dataRoot, name);
      if (stored) await writeReview(dataRoot, name, { ...stored, review: { ...stored.review, evaluation: outcome, ...(outcome.replay ? { replay: outcome.replay } : {}) } });
      const next = await this.#transition(record, "editing", worseNote(outcome.report));
      this.#allow(next);
      await queueRestartNotice(dataRoot, { at: new Date().toISOString(), edit: name, sessionId: record.sessionId, status: "evaluation-worse", template: { id: "message/plugin-edit/evaluation-worse", variables: { edit: name, purpose: stored?.review.purpose ?? record.purpose, report: renderWorseNotice(name, stored?.review.purpose ?? record.purpose, outcome.report).split("\n").slice(1, -1).join("\n") } } }, agentOf(record));
      await this.options.deliverNotices?.();
      return;
    }
    const stored = await readReview(dataRoot, name);
    if (!stored) { await this.#expire(record, "审阅内容没有了（review.json 缺失），评估结果没处放。"); return; }
    await writeReview(dataRoot, name, { ...stored, review: { ...stored.review, evaluation: outcome, ...(outcome.replay ? { replay: outcome.replay } : {}) } });
    await this.#transition(record, "pending-review");
  }

  /** The candidate has taken effect: its evaluation result becomes the baseline of the new version. */
  async #adoptBaseline(editName: string, record: SelectionRecord): Promise<void> {
    try { await (await this.options.evaluation?.service())?.adoptBaseline({ editName, version: harnessRevisionKey(record.harnessId, record.revision) }); }
    catch (error) { this.options.onError?.(error); }
  }

  // ── Records ──

  async #storedReview(record: EditRecord) {
    if (editTrigger(record).kind !== "passive") return undefined;
    try { return await readReview(this.options.dataRoot, record.name); }
    catch (error) { this.options.onError?.(error); return undefined; }
  }

  async #passiveRecord(name: string, allowed: readonly EditStatus[], verb: string): Promise<EditRecord> {
    const record = await this.#record(name);
    if (editTrigger(record).kind !== "passive") throw new EditInputError(`${name} 不是 Harness 工程师提出的修改，页面上不处理它。`);
    this.#assertStatus(record, allowed, verb);
    return record;
  }

  #assertStatus(record: EditRecord, allowed: readonly EditStatus[], verb: string): void {
    if (!allowed.includes(record.status)) throw new EditInputError(`修改 ${record.name} 现在是 ${record.status}，不能${verb}（要在 ${allowed.join("、")} 时）。`);
  }

  /** Writes the next status (clearing the old failure, note and merge fields; `note` and `extra` set the new ones) and tells the subscribers. */
  async #transition(record: EditRecord, status: EditStatus, note?: string, extra: Partial<EditRecord> = {}): Promise<EditRecord> {
    const { failure: _failure, statusNote: _note, pendingMerge: _merge, ...rest } = record;
    const next: EditRecord = { ...rest, ...extra, status, statusChangedAt: new Date().toISOString(), ...(note ? { statusNote: note } : {}) };
    await writeEdit(this.options.dataRoot, next);
    this.#changed(next, status);
    return next;
  }

  #changed(record: Pick<EditRecord, "name" | "trigger" | "agentId">, status: EditStatus | "removed"): void {
    const change: PluginEditChange = { name: record.name, status, passive: editTrigger(record).kind === "passive", ...(record.agentId && !isBaseAgent(record.agentId) ? { agentId: record.agentId } : {}) };
    for (const listener of [...this.#listeners]) {
      try { listener(change); } catch (error) { this.options.onError?.(error); }
    }
  }

  /** The record changed outside this class (the idle apply, `finishPendingEdit`): read it and tell the subscribers. */
  async #refreshed(name: string, passive: boolean): Promise<void> {
    if (this.#listeners.size === 0) return;
    const record = await readEdit(this.options.dataRoot, name).catch(() => undefined);
    if (record) this.#changed(record, record.status);
    else this.#changed({ name, ...(passive ? { trigger: { kind: "passive" as const, runId: "" } } : {}) }, "removed");
  }

  /** Archives the edit and removes it; frees the waiting slot when it held it. */
  async #discardNow(record: EditRecord, reason: string, meta?: DiscardMeta): Promise<DiscardResult> {
    const { dataRoot } = this.options;
    const agent = agentOf(record);
    const state = await readApprovedState(dataRoot, agent);
    const evaluation = this.#evaluations.get(record.name);
    this.#evaluations.delete(record.name);
    evaluation?.abort();
    const holdsSlot = state.pending?.edit === record.name;
    if (holdsSlot) this.#cancelIdle.get(agent ?? BASE_AGENT_ID)?.();
    const result = await discardEdit(dataRoot, record, reason, meta);
    if (holdsSlot) {
      const { pending: _dropped, ...rest } = state;
      await writeApprovedState(dataRoot, rest, agent);
    }
    this.#revoke(record.name);
    this.#changed(record, "removed");
    if (holdsSlot) this.#scheduleDrain();
    return result;
  }

  /** What `branch` changes against the approved commit; `undefined` when there is no approved repository state to compare with. */
  async #touchedSinceApproved(approved: string | undefined, branch: string, after: RepoContent, agent?: string): Promise<(TouchedParts & { contextOwners: ReadonlySet<string> }) | undefined> {
    if (!approved || approved === "builtin") return undefined;
    try {
      const before = await readRepoAt(this.options.dataRoot, approved, agent);
      return { ...touchedParts(await changedPathsBetween(this.options.dataRoot, approved, branch, agent), before.ok ? { before: before.value.profile, after: after.profile } : undefined), contextOwners: new Set([...contextBundleNamesInRepo(after), ...(before.ok ? contextBundleNamesInRepo(before.value) : [])]) };
    } catch { return undefined; }
  }

  /** Step 3: structure (reading the branch), imports, types, then the composition with stand-in artifacts. */
  async #check(record: EditRecord, approvedCommit: string): Promise<{ ok: true; value: Checked } | { ok: false; failures: EditFailure[] }> {
    const agent = agentOf(record);
    const repo = await readRepoAt(this.options.dataRoot, record.branch, agent);
    if (!repo.ok) return repo;
    const resolved = resolveComposition({ builtin: this.options.builtinEntries, profile: repo.value.profile, bundles: repo.value.bundles });
    if (!resolved.ok) return resolved;
    const hostFailures = hostPatchFailures(resolved.value.host, this.options.builtinEntries, this.#getText());
    if (hostFailures.length > 0) return { ok: false, failures: hostFailures };
    if (agent !== undefined) {
      // The Host's own entries are loaded once for everyone; an Agent's edit may only change its own Harness.
      const hostOnly = resolved.value.host.operations;
      if (hostOnly.length > 0) {
        const entries = [...new Set(hostOnly.map(op => op.kind === "insert" ? op.entry.entryId : op.target))].join("、");
        return { ok: false, failures: [{ stage: "check", file: "harness.yml", message: this.#t("host-entry-message", { entries }), judgement: this.#t("host-entry-judgement"), nextStep: this.#t("host-entry-next-step") }] };
      }
    }
    const shared = await sharedPackageFailures({ dataRoot: this.options.dataRoot, branch: record.branch, agentId: agent, ...this.#getTextOption() });
    if (shared.length > 0) return { ok: false, failures: shared };
    const failures: EditFailure[] = [];
    const allowed = this.options.sharedModules.map((module) => module.specifier);
    const staged = await this.#stage(record);
    try {
      for (const bundle of previewBundles(resolved.value, repo.value)) {
        const prefix = `bundles/${bundle}/`;
        const bundleRoot = staged.rootOf(bundle);
        failures.push(...checkImports(await readBundleSources(bundleRoot, prefix), allowed, prefix));
        failures.push(...(await checkTypes(bundleRoot, this.options.typesRoot, prefix)));
      }
    } finally { await staged.dispose(); }
    const { repo: root } = harnessPaths(this.options.dataRoot);
    const changedPaths = await changedPathsBetween(this.options.dataRoot, MAIN_BRANCH, record.branch, agent);
    const texts = this.options.contextTexts?.();
    let before: ContextTextsView | undefined;
    if (agent !== undefined && texts) {
      // Rebuild the Agent's approved files with the registry's default-text builder. preview replaces the whole batch,
      // so Host/main contributions never enter this baseline, even when the Agent is unloaded or has not grown yet.
      const approved = await readRepoAt(this.options.dataRoot, approvedCommit, agent);
      if (!approved.ok) return approved;
      before = (await checkContextFiles({ repo: approved.value, source: agentSource(gitSource(root, approvedCommit), agent), changedPaths: [], texts, current: texts.preview([]) })).view;
    }
    const hasContext = contextBundleNamesInRepo(repo.value).size > 0 || ((before ?? texts)?.snapshot().bundles.length ?? 0) > 0 || changedPaths.some(path => /^bundles\/[^/]+\/context\//.test(path));
    if (hasContext && !texts) throw new EditInputError("上下文文本登记表没有启动，不能检查上下文文件。");
    const context = hasContext ? await checkContextFiles({ repo: repo.value, source: agent ? agentSource(gitSource(root, record.branch), agent) : gitSource(root, record.branch), changedPaths, texts: texts!, ...(before ? { current: before } : {}) }) : undefined;
    if (context) failures.push(...context.failures);
    if (failures.length > 0) return { ok: false, failures };
    const composition = checkComposition({ base: await this.options.base(agent), patches: resolved.value, host: this.options.compatibility });
    if (!composition.ok) return composition;
    return { ok: true, value: { repo: repo.value, resolved: resolved.value, composition: composition.composition, ...(context ? { context: { ...context, ...(before ? { before } : {}) } } : {}) } };
  }

  /**
   * Where each bundle's files are for checking and building. An Agent's `context/` folder is the package `agent-context`, which has no folder
   * of its own under `bundles/`: it is staged (the folder's files plus the package files) under a temporary folder of that name.
   */
  async #stage(record: EditRecord): Promise<{ rootOf: (bundle: string) => string; dispose: () => Promise<void> }> {
    const agent = agentOf(record);
    const own = (bundle: string) => join(record.worktree, "bundles", bundle);
    if (agent === undefined) return { rootOf: own, dispose: async () => undefined };
    const source = join(record.worktree, "agents", agent, "context");
    if (!existsSync(source)) return { rootOf: own, dispose: async () => undefined };
    const temp = await mkdtemp(join(tmpdir(), "actspace-agent-context-"));
    const root = join(temp, AGENT_CONTEXT_BUNDLE);
    await mkdir(root, { recursive: true });
    await cp(source, join(root, "context"), { recursive: true });
    for (const [file, text] of Object.entries(AGENT_CONTEXT_FILES)) await writeFile(join(root, file), text);
    return { rootOf: bundle => bundle === AGENT_CONTEXT_BUNDLE ? root : own(bundle), dispose: () => rm(temp, { recursive: true, force: true }) };
  }

  /** Commit title for an Agent's edit: which bundles the files belong to, and whether they are new, gone or changed. */
  async #mergeLabel(record: EditRecord, approvedCommit: string, review: PluginEditReview): Promise<{ kind: CommitKind; bundle: string }> {
    const { repo } = harnessPaths(this.options.dataRoot);
    const touched = [...new Set(review.files.flatMap((file) => /^bundles\/([^/]+)\//.exec(file.path)?.[1] ?? []))].sort();
    // An Agent's review lists its files as that Agent sees them: `bundles/agent-context/…` is `agents/<id>/context/…` in the repository.
    const agent = agentOf(record);
    const named = (list: string[]) => list.map(item => item === AGENT_CONTEXT_BUNDLE && agent ? `agents/${agent}/context` : item);
    if (record.revert) return { kind: "回滚", bundle: named(touched).join("、") || "harness.yml" };
    if (touched.length === 0) return { kind: "修改", bundle: "harness.yml" };
    const path = (bundle: string) => bundle === AGENT_CONTEXT_BUNDLE && agent ? `agents/${agent}/context` : `bundles/${bundle}`;
    const has = async (ref: string, bundle: string) => (await runGit(repo, ["ls-tree", "--name-only", ref, path(bundle)])).stdout.trim() !== "";
    const kinds = new Set<CommitKind>();
    for (const bundle of touched) {
      const before = await has(approvedCommit, bundle);
      const after = await has(record.branch, bundle);
      kinds.add(!before && after ? "新增" : before && !after ? "删除" : "修改");
    }
    return { kind: kinds.size === 1 ? [...kinds][0]! : "修改", bundle: named(touched).join("、") };
  }

  /** After a failed merge: put the running Harness back on the approved selection. `false` when that failed too. */
  async #restoreApproved(approved: ApprovedState["approved"], edit: string, agent?: string, apply: (selection: StartupSelection, context: { edit: string }) => Promise<ApplyResult> = (selection, context) => this.options.harness.applyInPlace(selection, context, agent)): Promise<boolean> {
    const selection: StartupSelection = approved ?? { commit: "builtin", hostDigest: hostDigest(this.options.sharedModules), bundles: {}, hostEntries: [] };
    const result = await apply(selection, { edit: `${edit}-restore` });
    return result.ok;
  }

  async #record(name: string): Promise<EditRecord> {
    const record = await readEdit(this.options.dataRoot, name);
    if (!record) throw new EditInputError(`没有名为 ${name} 的修改。用 harness_inspect 的 edits 查看进行中的修改，或者用 plugin_edit_start 开始一个。`);
    return record;
  }

  /** Makes the worktree writable for its editing Session. A passive edit is only writable while it is being edited: from submit to the user's decision it is read-only. */
  #allow(record: EditRecord): void {
    if (record.sessionId === HOST_EDIT_SESSION) return;
    if (editTrigger(record).kind === "passive" && record.status !== "editing" && record.status !== "expired") return;
    this.options.writableRoots?.add(record.worktree, { allowDelete: true, sessionId: record.sessionId });
    this.#worktrees.set(record.name, record.worktree);
  }

  #revoke(name: string): void {
    const worktree = this.#worktrees.get(name);
    if (worktree === undefined) return;
    this.options.writableRoots?.remove(worktree);
    this.#worktrees.delete(name);
  }

  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(new Error("PluginEdits is closed."));
    const next = this.#gate.then(fn);
    this.#gate = next.catch(() => undefined);
    return next;
  }
}

/** What `harness_inspect` history shows an Agent: its own commits and archives (a commit without an `Agent:` field is the base's). */
function forAgent<T extends { commits: { fields?: { agent?: string } }[]; archived: { detail: { agent?: string } }[] }>(all: T, agent: string | undefined): T {
  const own = (id: string | undefined) => (id ?? BASE_AGENT_ID) === (agent ?? BASE_AGENT_ID);
  return { ...all, commits: all.commits.filter(item => own(item.fields?.agent)), archived: all.archived.filter(item => own(item.detail.agent)) };
}

/** The name given to an Agent that grows out of an edit when nobody named it: the edit's purpose, cut short. */
function agentNameFor(record: Pick<EditRecord, "purpose" | "name" | "displayName">): string {
  const text = record.purpose.replace(/\s+/g, " ").trim();
  return (text.length > 0 ? text : record.displayName ?? record.name).slice(0, 24);
}

/** `plugin_edit_*` in a coordinator Session. */
export { COORDINATOR_NO_EVOLUTION };

const EFFECTIVE_TEXT: Record<EffectiveTiming, string> = { "next-step": "下一步生效", idle: "空闲后生效", restart: "重启后生效" };

/** Bundles whose plugins are inserted or replace something: these need checking and an artifact. */
function previewBundles(resolved: ResolvedPatches, repo: RepoContent): string[] {
  return [...new Set([...resolved.custom.map((item) => item.bundle), ...contextBundleNamesInRepo(repo)])].sort();
}

/**
 * A Host patch may only touch Host-only rows. A row that also loads inside each Harness has its Host copy for Host code
 * only, so patching it would change nothing a Harness runs; the launcher refuses such a patch too (`assertHostPatchTargets`),
 * and refusing it here keeps the edit from being approved and then failing at the next start.
 */
export function hostPatchFailures(host: Patch, builtin: BuiltinEntries, getText?: ContextTextGetter): EditFailure[] {
  const failures: EditFailure[] = [];
  for (const operation of host.operations) {
    if (operation.kind === "insert" || !builtin.harness.includes(operation.target)) continue;
    const bundle = operation.id.startsWith("profile#") ? undefined : operation.id.slice(0, Math.max(0, operation.id.indexOf("#")));
    failures.push({
      stage: "check", file: bundle ? `bundles/${bundle}/patch.yml` : "harness.yml",
      message: pluginEditText("host-patch-message", { target: operation.target }, getText),
      judgement: pluginEditText("host-patch-judgement", {}, getText),
      nextStep: pluginEditText("host-patch-next-step", { target: operation.target }, getText),
    });
  }
  return failures;
}

function emptyPatch(id: string): Patch {
  return { id, provenance: "harness-repo", operations: [] };
}

async function rootCommit(repo: string): Promise<string | undefined> {
  try { return (await runGit(repo, ["rev-list", "--max-parents=0", MAIN_BRANCH])).stdout.trim().split("\n").pop() || undefined; }
  catch { return undefined; }
}

async function behindMain(repo: string, branch: string): Promise<number> {
  try { return Number((await runGit(repo, ["rev-list", "--count", `${branch}..${MAIN_BRANCH}`])).stdout.trim()) || 0; }
  catch { return 0; }
}

/** `plugin-sources/<id>/source.json`'s `entry`, when `id` is a built-in plugin with a source copy. */
async function builtinEntryFile(sourcesRoot: string, id: string): Promise<string | undefined> {
  if (!/^[a-z0-9-]+$/.test(id)) return undefined;
  try { return (JSON.parse(await readFile(join(sourcesRoot, id, "source.json"), "utf8")) as { entry?: string }).entry; }
  catch { return undefined; }
}
