import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, type ApprovedState, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import type { PluginArtifact, SharedArtifactModule } from "@actspace/cordis-adapter";
import type { ApplyResult, StartupReport } from "@actspace/harness-control";
import {
  buildReview, changedEntries, changedHostEntries, changedPathsBetween, checkComposition, classifyEffective, commitWorktree, discardEdit, EditInputError, ensureRepo, harnessPaths,
  headOf, history, listEdits, MAIN_BRANCH, mergeEdit, readEdit, readRepoAt, resolveComposition, runGit, setProfileBundle, settleArtifactChanges, startEdit, syncWithMain, touchedParts, writeEdit,
  type BuiltinEntries, type BuiltinSources, type CheckCompositionInput, type CommitKind, type DiscardResult, type EditFailure, type EditRecord, type EffectiveTiming,
  type RepoContent, type ResolvedPatches, type StartEditInput, type StartEditResult, type SubmitResult, type TouchedParts,
} from "@actspace/harness-repo";
import { isToolDefinitionDrift, type HostReadableFiles, type HostWritableRoots } from "@actspace/tool-runtime";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { buildBundle, checkImports, checkTypes, hostDigest, readBundleSources } from "./build.js";
import { editStatusText, editView, pluginsView, type InspectInput, type InspectResult, type InspectRuntimeView, type PluginEditsInspection } from "./inspect.js";
import { HOST_EDIT_SESSION } from "./restart.js";
import { findToolDrift, toolDriftNote, type DriftedTool } from "./tool-drift.js";

type Composition = CheckCompositionInput["base"]["composition"];

/** The running Harness, as `HarnessControl` gives it. */
export type PluginEditsHarness = {
  /** The composition `main` runs now (`HarnessControl.inspect().current.description.composition`). */
  running(): Composition | undefined;
  /**
   * The tool definition digests the running tool registry has accepted, by `name@definitionVersion` (the registry keeps them
   * for its whole life). Lets a submit tell, before asking the user, that a changed tool definition needs a new generation.
   * Without it the drift is only found when the in-place apply fails.
   */
  toolDigests?(): Promise<ReadonlyMap<string, string>> | ReadonlyMap<string, string>;
  applyInPlace(selection: StartupSelection, context: { edit: string }): Promise<ApplyResult>;
  applySwap(selection: StartupSelection, context: { edit: string }): Promise<ApplyResult>;
  /** What happened to the custom bundles when `main` mounted this start (`HarnessControl.startupReport()`). */
  startup?(): StartupReport | undefined;
};

/** The user's answer to a plugin edit: approved, denied (with what they wrote), or the turn was stopped while asking. */
export type PluginEditDecision = { approved: true } | { approved: false; reason?: string; stopped?: true };

/** Asks the user once (T4.2 `requestPluginEdit`). `context` is the submitting tool call's context. */
export type PluginEditApproval = (review: PluginEditReview, context: unknown) => Promise<PluginEditDecision>;

export type PluginEditsOptions = {
  /** Harness home: `repo/` and `worktrees/` live here. */
  home: string;
  /** Holds `harness-state/` (edit records, `approved.json`). */
  dataRoot: string;
  artifactRoot: string;
  /** Shared modules of the running app; their specifiers are what plugin code may import besides relative paths and `node:`. */
  sharedModules: readonly SharedArtifactModule[];
  /** `plugin-types/` of the running app. */
  typesRoot: string;
  /** `plugin-sources/` and the built-in manifests, for copying and for the review baseline. */
  builtin: BuiltinSources;
  /** The built-in Harness composition and its artifacts. */
  base: () => Promise<CheckCompositionInput["base"]>;
  /** Built-in entry ids by side (catalog `loaders`). */
  builtinEntries: BuiltinEntries;
  /** Host services, events, shared modules and codecs the composition is checked against. */
  compatibility: CheckCompositionInput["host"];
  /** Entry ids that set when a change takes effect (design 13 §6.2). */
  timing: { kernelEntries: ReadonlySet<string>; contextSourceEntries: ReadonlySet<string>; selfEntries: ReadonlySet<string> };
  harness: PluginEditsHarness;
  approve: PluginEditApproval;
  /** Worktrees are registered here for their editing session (writes and deletes pass without asking). */
  writableRoots?: Pick<HostWritableRoots, "add" | "remove">;
  /** The repository, the built-in sources and the types are registered here as read-only. */
  readableFiles?: Pick<HostReadableFiles, "addDirectory" | "removeDirectory">;
  /** App version, docs folder and the settings switch, for `harness_inspect`. */
  inspection?: PluginEditsInspection;
};


type Steps = { approval: { context: unknown } | null; merge?: { kind: CommitKind; bundle: string } };
type Checked = { repo: RepoContent; resolved: ResolvedPatches; composition: Composition };

/**
 * The edit flow of design 14 §1: start, submit (commit → sync → check → approve → build → apply →
 * merge), discard, and the settings switch that enables or disables a bundle. Every step that
 * touches the repository runs under one in-process lock. A failure stops the flow there: `main` is
 * unchanged, the worktree stays, and the result says where it stopped and what to do next.
 */
export class PluginEdits {
  #gate: Promise<unknown> = Promise.resolve();
  #closed = false;
  readonly #worktrees = new Map<string, string>();
  readonly #readable: string[] = [];

  constructor(private readonly options: PluginEditsOptions) {}

  /** Creates the repository when missing and registers the read-only roots and every open edit's worktree. */
  open(): Promise<void> {
    return this.#exclusive(async () => {
      const { repo } = harnessPaths(this.options.home);
      await ensureRepo(this.options.home);
      for (const root of [repo, this.options.builtin.sourcesRoot, this.options.typesRoot]) {
        this.options.readableFiles?.addDirectory(root);
        this.#readable.push(root);
      }
      for (const edit of await listEdits(this.options.dataRoot)) this.#allow(edit);
    });
  }

  /**
   * `harness_inspect` (design 15 §2): without a query an overview; `plugins` the tree of built-in and custom plugins
   * (with `plugin`, one plugin's config, manifest and source); `runtime` paths, commits and how this start went;
   * `edits` the open edits; `history` recent commits and discarded edits.
   */
  async inspect(input: InspectInput = {}): Promise<InspectResult> {
    if (input.plugin !== undefined && input.query !== "plugins") throw new EditInputError("plugin 只能和 query: \"plugins\" 一起用。");
    const { home } = this.options;
    const paths = harnessPaths(home);
    const appVersion = this.options.inspection?.appVersion ?? "unknown";
    const docs = this.options.inspection?.docsRoot ?? null;
    switch (input.query) {
      case undefined: {
        const edits = await listEdits(this.options.dataRoot);
        const repo = await this.#readApproved();
        return {
          query: "overview", appVersion,
          bundles: { enabled: repo.value?.bundles.size ?? 0, disabled: repo.value?.disabledBundles.length ?? 0 },
          edits: edits.map((record) => ({ name: record.name, purpose: record.purpose, status: editStatusText(record.status) })),
          docs, next: "查询项：plugins（插件树，可带 plugin 看单个插件）、runtime（路径、提交、这次启动）、edits（进行中的修改）、history（最近的提交）。",
        };
      }
      case "plugins": {
        const repo = await this.#readApproved();
        const entryFile = input.plugin === undefined ? undefined : await builtinEntryFile(this.options.builtin.sourcesRoot, input.plugin);
        return pluginsView({
          repo: repo.value, commit: repo.commit, ...(repo.failures ? { failures: repo.failures } : {}),
          builtinEntries: this.options.builtinEntries, builtinManifests: this.options.builtin.builtinManifests,
          running: this.options.harness.running()?.entries, state: await readApprovedState(this.options.dataRoot), startup: this.options.harness.startup?.(),
          customDisabled: this.options.inspection?.customDisabled ?? false, timing: this.options.timing,
          sourcesRoot: this.options.builtin.sourcesRoot, repoRoot: paths.repo, builtinEntryFile: (id) => (id === input.plugin ? entryFile : undefined),
        }, input.plugin);
      }
      case "runtime": return this.#runtimeView(appVersion, docs);
      case "edits": {
        const edits = await listEdits(this.options.dataRoot);
        return { query: "edits", edits: await Promise.all(edits.map(async (record) => editView(record, await behindMain(paths.repo, record.branch)))) };
      }
      case "history": return { query: "history", ...(await history(home, 20)) };
      default: throw new EditInputError(`不认识的查询项 ${String(input.query)}。可以用 plugins、runtime、edits、history，或者不带 query 看概览。`);
    }
  }

  async #runtimeView(appVersion: string, docs: string | null): Promise<InspectRuntimeView> {
    const paths = harnessPaths(this.options.home);
    const state = await readApprovedState(this.options.dataRoot);
    const main = (await headOf(paths.repo)) ?? null;
    const approved = state.approved?.commit ?? null;
    const baseline = approved ?? (await rootCommit(paths.repo));
    let unapproved: InspectRuntimeView["unapproved"] = null;
    if (main && baseline && main !== baseline) {
      const commits = (await runGit(paths.repo, ["log", "--format=%h %s", `${baseline}..${MAIN_BRANCH}`])).stdout.split("\n").filter(Boolean);
      if (commits.length > 0) {
        unapproved = {
          approvedCommit: approved, mainCommit: main, commits,
          judgement: `仓库的 main 有 ${commits.length} 条提交没有经过审批，启动时加载的是已批准的提交 ${approved ?? "（还没有）"}。`,
          nextStep: "要保留这些改动，开一个修改把它们走一遍提交流程；不要的话，从 main 上撤掉它们。",
        };
      }
    }
    const startup = this.options.harness.startup?.();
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

  /** The repository at the approved commit (what runs), or at `main` before anything was approved. */
  async #readApproved(): Promise<{ value: RepoContent | null; commit: string | null; failures?: EditFailure[] }> {
    const { repo } = harnessPaths(this.options.home);
    if (!existsSync(join(repo, ".git"))) return { value: null, commit: null };
    const state = await readApprovedState(this.options.dataRoot);
    const approved = state.approved?.commit;
    const commit = approved && approved !== "builtin" ? approved : (await headOf(repo)) ?? null;
    if (commit === null) return { value: null, commit: null };
    const read = await readRepoAt(this.options.home, commit);
    return read.ok ? { value: read.value, commit } : { value: null, commit, failures: read.failures };
  }

  /** `plugin_edit_start`: branch and worktree from the current `main`; the worktree becomes writable for this session. */
  start(input: StartEditInput): Promise<StartEditResult> {
    return this.#exclusive(async () => {
      const result = await startEdit(this.options.home, this.options.dataRoot, input, this.options.builtin);
      this.#allow(result.record);
      return result;
    });
  }

  /** `plugin_edit_submit`: the seven steps of design 14 §1. */
  submit(name: string, summary: string, context: unknown): Promise<SubmitResult> {
    return this.#exclusive(async () => {
      const record = await this.#record(name);
      // The purpose goes with the result: the approval line in a reloaded history reads it from the tool result text.
      return { ...(await this.#submit(record, summary, { approval: { context } })), purpose: record.purpose };
    });
  }

  /** `plugin_edit_discard`: keeps the worktree content as an archive ref, then removes the edit. */
  discard(name: string, reason: string): Promise<DiscardResult> {
    return this.#exclusive(async () => {
      const record = await this.#record(name);
      const result = await discardEdit(this.options.home, this.options.dataRoot, record, reason);
      const state = await readApprovedState(this.options.dataRoot);
      if (state.pending?.edit === name) {
        const { pending: _dropped, ...rest } = state;
        await writeApprovedState(this.options.dataRoot, rest);
      }
      this.#revoke(record.name);
      return result;
    });
  }

  /**
   * The settings switch: the Host opens its own edit that only changes `harness.yml`'s `bundles`,
   * then checks, builds, applies and merges it without asking. On failure the Host's edit is
   * discarded (nobody else would finish it) and the result says why.
   */
  setBundleEnabled(bundle: string, enabled: boolean): Promise<SubmitResult> {
    return this.#exclusive(async () => {
      const verb = enabled ? "启用" : "停用";
      const name = `${enabled ? "enable" : "disable"}-${bundle}`.slice(0, 40).replace(/-+$/, "") + `-${Date.now().toString(36)}`;
      const { record } = await startEdit(this.options.home, this.options.dataRoot, { name, purpose: `${verb}插件包 ${bundle}`, sessionId: HOST_EDIT_SESSION });
      try {
        const file = join(record.worktree, "harness.yml");
        const text = await readFile(file, "utf8");
        const next = setProfileBundle(text, bundle, enabled);
        if (next === text) {
          await discardEdit(this.options.home, this.options.dataRoot, record, "没有改动");
          return { application: "applied", nextStep: `插件包 ${bundle} 已经是${verb}状态。` };
        }
        await writeFile(file, next);
        const result = await this.#submit(record, `${verb}插件包 ${bundle}`, { approval: null, merge: { kind: "修改", bundle } });
        if (result.application !== "applied" && result.application !== "restart-required") await discardEdit(this.options.home, this.options.dataRoot, record, `${verb}失败`);
        return result;
      } catch (error) {
        try { await discardEdit(this.options.home, this.options.dataRoot, record, `${verb}出错`); } catch { /* the original error matters more */ }
        throw error;
      }
    });
  }

  /** Waits for the step in progress, then unregisters every root this instance added. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#gate.catch(() => undefined);
    for (const name of [...this.#worktrees.keys()]) this.#revoke(name);
    for (const root of this.#readable.splice(0)) this.options.readableFiles?.removeDirectory(root);
  }

  async #submit(record: EditRecord, summary: string, steps: Steps): Promise<SubmitResult> {
    const { home, dataRoot } = this.options;
    const fail = async (application: SubmitResult["application"], failures: EditFailure[], extra: Partial<SubmitResult> = {}): Promise<SubmitResult> => {
      const first = failures[0];
      if (first) await writeEdit(dataRoot, { ...record, failure: first });
      return { application, failures, nextStep: first?.nextStep ?? "按错误改了再提交。", ...extra };
    };

    const state = await readApprovedState(dataRoot);
    if (state.pending) {
      return fail("check-failed", [{
        stage: "check", message: `有一个修改在等待重启：${state.pending.edit}。`,
        judgement: `有一个修改在等待重启：${state.pending.edit}。重启后再提交，或者先放弃它。`,
        nextStep: `请用户重启应用；或者用 plugin_edit_discard 放弃 ${state.pending.edit}，再提交这次修改。`,
      }]);
    }

    // 1 commit
    const committed = await commitWorktree(record, summary);
    if (committed.status === "empty") return { application: "check-failed", failures: [{ stage: "check", message: "没有可以提交的改动。", nextStep: committed.nextStep }], nextStep: committed.nextStep };
    if (committed.status === "unresolved") return fail("conflict", committed.failures, { conflicts: committed.failures.flatMap((item) => (item.file ? [item.file] : [])) });

    // 2 sync
    const synced = await syncWithMain(record);
    if (synced.status === "conflict") return fail(synced.result.application, synced.result.failures ?? [], { ...synced.result });

    // 3 check
    const checked = await this.#check(record);
    if (!checked.ok) return fail("check-failed", checked.failures);

    const { repo } = harnessPaths(home);
    const base = await this.options.base();
    const before = this.options.harness.running() ?? base.composition;
    const approvedCommit = state.approved?.commit ?? (await rootCommit(repo)) ?? MAIN_BRANCH;
    // The check composes stand-in artifacts, so against what runs every custom entry would look replaced: keep only the entries this edit touches.
    const touched = await this.#touchedSinceApproved(state.approved?.commit, record.branch, checked.value.repo);
    const compared = [
      ...changedEntries(before.entries, checked.value.composition.entries),
      ...changedHostEntries(state.approved?.hostPatch ?? emptyPatch("custom-bundles-host"), checked.value.resolved.host),
    ];
    const changes = touched ? settleArtifactChanges(compared, checked.value.resolved.custom, touched) : compared;
    const contextSources = new Set([...this.options.timing.contextSourceEntries, ...checked.value.resolved.custom.filter((item) => (item.plugin.manifest.contributions.contextSources ?? []).length > 0).map((item) => item.entryId)]);
    const timing = classifyEffective(changes, { before: before.entries, after: checked.value.composition.entries, kernelEntries: this.options.timing.kernelEntries, contextSourceEntries: contextSources, selfEntries: this.options.timing.selfEntries });
    // A tool whose definition changed under the same definitionVersion cannot be replaced in place: judge that before asking.
    const drifted = timing.effective === "next-step" ? await this.#toolDrift(record, checked.value.resolved, changes) : [];
    const decided: EffectiveTiming = drifted.length > 0 ? "next-message" : timing.effective;
    const kernelPlugins = changes.filter((change) => change.side === "harness" && this.options.timing.kernelEntries.has(change.entryId)).map((change) => change.entryId);
    const hostPlugins = changes.filter((change) => change.side === "host").map((change) => change.entryId);

    // 4 approve
    const review = await buildReview({ home, edit: record, approvedCommit, sourcesRoot: this.options.builtin.sourcesRoot, timing: { effective: decided, kernelPlugins, hostPlugins } });
    if (!review.ok) return fail("check-failed", [{ stage: "check", message: review.message, nextStep: "按消息改正后再提交。" }]);
    const changeLines = review.review.summary;
    if (drifted.length > 0) review.review = { ...review.review, summary: [...changeLines, toolDriftNote(drifted)] };
    if (steps.approval) {
      const decision = await this.options.approve(review.review, steps.approval.context);
      if (!decision.approved) {
        const nextStep = decision.stopped
          ? "这一轮被停止了，修改还在，可以再次提交。"
          : `用户拒绝了这次修改${decision.reason ? `：${decision.reason}` : ""}。修改还在 worktree 里，按用户的意见改了再提交，或者用 plugin_edit_discard 放弃。`;
        return { application: "rejected", summary: review.review.summary.join("\n"), nextStep };
      }
    }

    // 5 build
    const built = new Map<string, PluginArtifact>();
    for (const bundle of previewBundles(checked.value.resolved)) {
      const result = await buildBundle({ bundleRoot: join(record.worktree, "bundles", bundle), sharedModules: this.options.sharedModules, artifactRoot: this.options.artifactRoot });
      if (!result.ok) return fail("build-failed", result.failures);
      built.set(bundle, result.artifact);
    }
    const final = resolveComposition({ builtin: this.options.builtinEntries, profile: checked.value.repo.profile, bundles: checked.value.repo.bundles, artifacts: built });
    if (!final.ok) return fail("build-failed", final.failures);
    // The check above used stand-in artifacts; the built ones also carry their shared-module imports.
    const recheck = checkComposition({ base, patches: final.value, host: this.options.compatibility });
    if (!recheck.ok) return fail("build-failed", recheck.failures.map((failure) => ({ ...failure, stage: "build" as const })));
    const branchHead = (await headOf(repo, record.branch)) ?? record.branch;
    const selection: StartupSelection = {
      commit: branchHead,
      hostDigest: hostDigest(this.options.sharedModules),
      bundles: Object.fromEntries([...built].map(([bundle, artifact]) => [bundle, artifact.artifactId])),
      hostEntries: [...new Set(final.value.host.operations.map((op) => (op.kind === "insert" ? op.entry.entryId : op.target)))],
      ...(final.value.harness.operations.length > 0 ? { harnessPatch: final.value.harness } : {}),
      ...(final.value.host.operations.length > 0 ? { hostPatch: final.value.host } : {}),
    };

    // 6 apply
    if (decided === "restart") {
      // The merge waits for the restart (`finishPendingEdit`); its commit fields are worked out now, with the review at hand.
      const merge = steps.merge ?? (await this.#mergeLabel(record, approvedCommit, review.review));
      const pendingMerge = { ...merge, summary, changes: review.review.summary, verification: ["检查通过", "构建成功", EFFECTIVE_TEXT.restart] };
      await writeApprovedState(dataRoot, { ...(await readApprovedState(dataRoot)), pending: { ...selection, edit: record.name } });
      const { failure: _cleared, ...rest } = record;
      await writeEdit(dataRoot, { ...rest, status: "pending-restart", pendingMerge });
      return {
        application: "restart-required", effective: "restart", summary: review.review.summary.join("\n"), hostPlugins,
        nextStep: `这次修改涉及 Host 插件（${hostPlugins.join("、")}），重启应用后生效。请用户重启；重启后的结果会写回这个会话，也能在 harness_inspect 的 edits 里查到。`,
      };
    }
    let effective = decided;
    let applied = await (effective === "next-step" ? this.options.harness.applyInPlace : this.options.harness.applySwap).call(this.options.harness, selection, { edit: record.name });
    if (!applied.ok && effective === "next-step" && isToolDefinitionDrift(applied.failure.message)) {
      // A tool's definition changed but its definitionVersion did not: the running tool registry refuses that (ABI §3.4)
      // and has put the old plugin back. A new generation has a fresh registry, so take the change at the next message
      // instead of failing after the user approved.
      effective = "next-message";
      applied = await this.options.harness.applySwap(selection, { edit: record.name });
    }
    if (!applied.ok) return fail("load-failed", [{ ...applied.failure }]);

    // 7 merge
    const merge = steps.merge ?? (await this.#mergeLabel(record, approvedCommit, review.review));
    const merged = await mergeEdit(home, dataRoot, record, { ...merge, summary, changes: changeLines, verification: ["检查通过", "构建成功", `${EFFECTIVE_TEXT[effective]}`] });
    if (merged.status !== "merged") {
      const restored = await this.#restoreApproved(state.approved, record.name);
      const failures = merged.status === "blocked" ? merged.failures : [{ stage: "sync" as const, message: "这次修改和 main 一样，没有可合并的内容。", nextStep: merged.nextStep }];
      return fail("conflict", restored ? failures : [...failures, { stage: "sync", message: "合并没有完成，运行中的 Harness 也没能换回已批准的版本；重启应用会加载已批准的版本。", nextStep: "按上一条错误处理后重新提交。" }]);
    }
    await writeApprovedState(dataRoot, { ...(await readApprovedState(dataRoot)), approved: { ...selection, commit: merged.commit } });
    this.#revoke(record.name);
    return {
      application: "applied", effective, commit: merged.commit, summary: review.review.summary.join("\n"),
      nextStep: effective === "next-step" ? "已生效：这一轮的下一步就能用到新的插件。"
        : drifted.length > 0 && effective === decided ? `已生效，改在下一条消息：${toolDriftNote(drifted)}正在进行的这一轮继续用旧的。`
        : effective !== decided ? "已生效，但改在下一条消息：有工具的定义（说明、参数或权限声明）变了而 definitionVersion 没有加 1，运行中的工具表不接受，所以换了一份新的 Harness。正在进行的这一轮继续用旧的；想让下次这类修改在下一步生效，把改了定义的工具的 definitionVersion 加 1。"
        : "已生效：下一条消息开始用新的插件；正在进行的这一轮继续用旧的。",
    };
  }

  /** The tools in the changed custom bundles whose definition differs from what the running registry holds (see `tool-drift.ts`). */
  async #toolDrift(record: EditRecord, resolved: ResolvedPatches, changes: readonly { entryId: string; change: string }[]): Promise<DriftedTool[]> {
    try {
      const digests = await this.options.harness.toolDigests?.();
      if (digests === undefined || digests.size === 0) return [];
      const changed = new Set(changes.filter((change) => change.change !== "removed").map((change) => change.entryId));
      const bundles = [...new Set(resolved.custom.filter((item) => changed.has(item.entryId)).map((item) => item.bundle))].sort();
      const sources = (await Promise.all(bundles.map((bundle) => readBundleSources(join(record.worktree, "bundles", bundle), `bundles/${bundle}/`)))).flat();
      return findToolDrift(sources, digests);
    } catch {
      return []; // not knowing is not a reason to stop the edit; the swap fallback after approval still covers it
    }
  }

  /** What `branch` changes against the approved commit; `undefined` when there is no approved repository state to compare with. */
  async #touchedSinceApproved(approved: string | undefined, branch: string, after: RepoContent): Promise<TouchedParts | undefined> {
    if (!approved || approved === "builtin") return undefined;
    try {
      const before = await readRepoAt(this.options.home, approved);
      return touchedParts(await changedPathsBetween(this.options.home, approved, branch), before.ok ? { before: before.value.profile, after: after.profile } : undefined);
    } catch { return undefined; }
  }

  /** Step 3: structure (reading the branch), imports, types, then the composition with stand-in artifacts. */
  async #check(record: EditRecord): Promise<{ ok: true; value: Checked } | { ok: false; failures: EditFailure[] }> {
    const repo = await readRepoAt(this.options.home, record.branch);
    if (!repo.ok) return repo;
    const resolved = resolveComposition({ builtin: this.options.builtinEntries, profile: repo.value.profile, bundles: repo.value.bundles });
    if (!resolved.ok) return resolved;
    const failures: EditFailure[] = [];
    const allowed = this.options.sharedModules.map((module) => module.specifier);
    for (const bundle of previewBundles(resolved.value)) {
      const prefix = `bundles/${bundle}/`;
      const bundleRoot = join(record.worktree, "bundles", bundle);
      failures.push(...checkImports(await readBundleSources(bundleRoot, prefix), allowed, prefix));
      failures.push(...(await checkTypes(bundleRoot, this.options.typesRoot, prefix)));
    }
    if (failures.length > 0) return { ok: false, failures };
    const composition = checkComposition({ base: await this.options.base(), patches: resolved.value, host: this.options.compatibility });
    if (!composition.ok) return composition;
    return { ok: true, value: { repo: repo.value, resolved: resolved.value, composition: composition.composition } };
  }

  /** Commit title for an Agent's edit: which bundles the files belong to, and whether they are new, gone or changed. */
  async #mergeLabel(record: EditRecord, approvedCommit: string, review: PluginEditReview): Promise<{ kind: CommitKind; bundle: string }> {
    const { repo } = harnessPaths(this.options.home);
    const touched = [...new Set(review.files.flatMap((file) => /^bundles\/([^/]+)\//.exec(file.path)?.[1] ?? []))].sort();
    if (record.revert) return { kind: "回滚", bundle: touched.join("、") || "harness.yml" };
    if (touched.length === 0) return { kind: "修改", bundle: "harness.yml" };
    const has = async (ref: string, bundle: string) => (await runGit(repo, ["ls-tree", "--name-only", ref, `bundles/${bundle}`])).stdout.trim() !== "";
    const kinds = new Set<CommitKind>();
    for (const bundle of touched) {
      const before = await has(approvedCommit, bundle);
      const after = await has(record.branch, bundle);
      kinds.add(!before && after ? "新增" : before && !after ? "删除" : "修改");
    }
    return { kind: kinds.size === 1 ? [...kinds][0]! : "修改", bundle: touched.join("、") };
  }

  /** After a failed merge: put the running Harness back on the approved selection. `false` when that failed too. */
  async #restoreApproved(approved: ApprovedState["approved"], edit: string): Promise<boolean> {
    const selection: StartupSelection = approved ?? { commit: "builtin", hostDigest: hostDigest(this.options.sharedModules), bundles: {}, hostEntries: [] };
    const result = await this.options.harness.applySwap(selection, { edit: `${edit}-restore` });
    return result.ok;
  }

  async #record(name: string): Promise<EditRecord> {
    const record = await readEdit(this.options.dataRoot, name);
    if (!record) throw new EditInputError(`没有名为 ${name} 的修改。用 harness_inspect 的 edits 查看进行中的修改，或者用 plugin_edit_start 开始一个。`);
    return record;
  }

  #allow(record: EditRecord): void {
    if (record.sessionId === HOST_EDIT_SESSION) return;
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

const EFFECTIVE_TEXT: Record<EffectiveTiming, string> = { "next-step": "下一步生效", "next-message": "下一条消息生效", restart: "重启后生效" };

/** Bundles whose plugins are inserted or replace something: these need checking and an artifact. */
function previewBundles(resolved: ResolvedPatches): string[] {
  return [...new Set(resolved.custom.map((item) => item.bundle))].sort();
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
