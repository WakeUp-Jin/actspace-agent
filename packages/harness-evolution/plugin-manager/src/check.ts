import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Patch } from "@actspace/bundle";
import type { SharedArtifactModule } from "@actspace/cordis-adapter";
import {
  agentOfPath, agentSource, AGENT_CONTEXT_BUNDLE, AGENT_CONTEXT_FILES, changedPathsBetween, checkComposition, checkContextFiles, contextBundleNamesInRepo,
  EditInputError, gitSource, harnessPaths, MAIN_BRANCH, readRepoAt, resolveComposition, runGit, sharedPackageFailures,
  type BuiltinEntries, type CheckCompositionInput, type EditFailure, type RepoContent, type ResolvedPatches,
} from "@actspace/harness-repo";
import type { ContextTextGetter, ContextTextsService, ContextTextsView } from "@actspace/shared";
import { checkImports, checkTypes, readBundleSources } from "./build.js";
import { pluginEditText } from "./texts.js";

export type PluginEditCheckOptions = {
  /** The Runtime's data root: the plugin repository, worktrees, edit records and `approved.json` all live under `<dataRoot>/harness/`. */
  dataRoot: string;
  /** Shared modules of the running app; their specifiers are what plugin code may import besides relative paths and `node:`. */
  sharedModules: readonly SharedArtifactModule[];
  /** `plugin-types/` of the running app. */
  typesRoot: string;
  /** The built-in Harness composition and its artifacts. */
  base: (agentId?: string) => Promise<CheckCompositionInput["base"]>;
  /** Built-in entry ids by side (catalog `loaders`). */
  builtinEntries: BuiltinEntries;
  /** Host services, events, shared modules and codecs the composition is checked against. */
  compatibility: CheckCompositionInput["host"];
  /** The Host's context text table, which an Agent's text files are checked against too (an Agent's Harness registers the same built-in entries). */
  contextTexts?: () => ContextTextsService;
};

export type PluginEditCheckInput = PluginEditCheckOptions & {
  /** Git ref for the profile, manifests, changed paths and context files. */
  branch: string;
  /** The original proposal when branch refers to a trial merge. The CLI checks the proposal directly. */
  submittedCommit?: string;
  /** Matching checkout for source and type checks. */
  worktree: string;
  /** Omit for the base Harness. */
  agentId?: string;
  /** Baseline for the Agent's approved context files. */
  approvedCommit: string;
  /** Baseline for touched packages only. Defaults to main for trial merges. */
  sharedDiffBase?: string;
};

export type CheckedPluginEdit = {
  context?: Awaited<ReturnType<typeof checkContextFiles>> & { before?: ContextTextsView };
  repo: RepoContent;
  resolved: ResolvedPatches;
  composition: CheckCompositionInput["base"]["composition"];
};

export type PluginEditCheckResult = { ok: true; value: CheckedPluginEdit } | { ok: false; failures: EditFailure[] };

function checkedFailures(check: NonNullable<EditFailure["check"]>, failures: readonly EditFailure[]): EditFailure[] {
  return failures.map(failure => ({ ...failure, check, nextStep: "" }));
}

/** Checks the candidate with stand-in artifacts, without opening an edit or applying it. */
export async function checkPluginEdit(input: PluginEditCheckInput): Promise<PluginEditCheckResult> {
  const { dataRoot, branch, agentId: agent, approvedCommit } = input;
  // Compare the proposal itself, before agentView filters other Agents' files out of the trial tree.
  const changed = await runGit(harnessPaths(dataRoot).repo, [
    "diff", "--merge-base", "--no-renames", "--name-only", "-z", MAIN_BRANCH, input.submittedCommit ?? branch, "--", "agents/",
  ]);
  const foreign: EditFailure[] = [];
  for (const file of changed.stdout.split("\0")) {
    const owner = agentOfPath(file);
    if (owner && owner !== agent) foreign.push({
      stage: "check", check: "agent-directory", file, nextStep: "",
      message: "这次修改改动了其他 Agent 的文件：" + file,
    });
  }
  if (foreign.length) return { ok: false, failures: foreign };
  const repo = await readRepoAt(dataRoot, branch, agent);
  if (!repo.ok) return { ok: false, failures: checkedFailures("format", repo.failures) };
  const resolved = resolveComposition({ builtin: input.builtinEntries, profile: repo.value.profile, bundles: repo.value.bundles });
  if (!resolved.ok) return { ok: false, failures: checkedFailures("composition", resolved.failures) };
  const registry = input.contextTexts?.();
  const getText: ContextTextGetter | undefined = registry ? (id, variables) => registry.get(id, variables) : undefined;
  const hostFailures = hostPatchFailures(resolved.value.host, input.builtinEntries, getText);
  if (hostFailures.length > 0) return { ok: false, failures: hostFailures };
  if (agent !== undefined) {
    // The Host's own entries are loaded once for everyone; an Agent's edit may only change its own Harness.
    const hostOnly = resolved.value.host.operations;
    if (hostOnly.length > 0) {
      const entries = [...new Set(hostOnly.map(op => op.kind === "insert" ? op.entry.entryId : op.target))].join("、");
      return { ok: false, failures: [{
        stage: "check", check: "host-entry", file: "harness.yml",
        message: pluginEditText("host-entry-message", { entries }, getText),
        judgement: pluginEditText("host-entry-judgement", {}, getText),
        nextStep: "",
      }] };
    }
  }
  const shared = await sharedPackageFailures({ dataRoot, branch, sharedDiffBase: input.sharedDiffBase, agentId: agent, getText });
  if (shared.length > 0) return { ok: false, failures: checkedFailures("shared-bundle", shared) };
  const failures: EditFailure[] = [];
  const allowed = input.sharedModules.map((module) => module.specifier);
  const staged = await stageBundles(input.worktree, agent);
  try {
    for (const bundle of previewBundles(resolved.value, repo.value)) {
      const prefix = `bundles/${bundle}/`;
      const bundleRoot = staged.rootOf(bundle);
      failures.push(...checkedFailures("imports", checkImports(await readBundleSources(bundleRoot, prefix), allowed, prefix)));
      failures.push(...checkedFailures("types", await checkTypes(bundleRoot, input.typesRoot, prefix)));
    }
  } finally { await staged.dispose(); }
  const { repo: root } = harnessPaths(dataRoot);
  const changedPaths = await changedPathsBetween(dataRoot, MAIN_BRANCH, branch, agent);
  const texts = input.contextTexts?.();
  let before: ContextTextsView | undefined;
  if (agent !== undefined && texts) {
    // Rebuild the Agent's approved files with the registry's default-text builder. preview replaces the whole batch,
    // so Host/main contributions never enter this baseline, even when the Agent is unloaded or has not grown yet.
    const approved = await readRepoAt(dataRoot, approvedCommit, agent);
    if (!approved.ok) return { ok: false, failures: checkedFailures("format", approved.failures) };
    before = (await checkContextFiles({ repo: approved.value, source: agentSource(gitSource(root, approvedCommit), agent), changedPaths: [], texts, current: texts.preview([]) })).view;
  }
  const hasContext = contextBundleNamesInRepo(repo.value).size > 0 || ((before ?? texts)?.snapshot().bundles.length ?? 0) > 0 || changedPaths.some(path => /^bundles\/[^/]+\/context\//.test(path));
  if (hasContext && !texts) throw new EditInputError("上下文文本登记表没有启动，不能检查上下文文件。");
  const context = hasContext ? await checkContextFiles({ repo: repo.value, source: agent ? agentSource(gitSource(root, branch), agent) : gitSource(root, branch), changedPaths, texts: texts!, ...(before ? { current: before } : {}) }) : undefined;
  if (context) failures.push(...checkedFailures("texts", context.failures));
  if (failures.length > 0) return { ok: false, failures };
  const composition = checkComposition({ base: await input.base(agent), patches: resolved.value, host: input.compatibility });
  if (!composition.ok) return { ok: false, failures: checkedFailures("composition", composition.failures) };
  return { ok: true, value: { repo: repo.value, resolved: resolved.value, composition: composition.composition, ...(context ? { context: { ...context, ...(before ? { before } : {}) } } : {}) } };
}

/**
 * Where each bundle's files are for checking and building. An Agent's `context/` folder is the package `agent-context`, which has no folder
 * of its own under `bundles/`: it is staged (the folder's files plus the package files) under a temporary folder of that name.
 */
export async function stageBundles(worktree: string, agent?: string): Promise<{ rootOf: (bundle: string) => string; dispose: () => Promise<void> }> {
  const own = (bundle: string) => join(worktree, "bundles", bundle);
  if (agent === undefined) return { rootOf: own, dispose: async () => undefined };
  const source = join(worktree, "agents", agent, "context");
  if (!existsSync(source)) return { rootOf: own, dispose: async () => undefined };
  const temp = await mkdtemp(join(tmpdir(), "actspace-agent-context-"));
  const root = join(temp, AGENT_CONTEXT_BUNDLE);
  await mkdir(root, { recursive: true });
  await cp(source, join(root, "context"), { recursive: true });
  for (const [file, text] of Object.entries(AGENT_CONTEXT_FILES)) await writeFile(join(root, file), text);
  return { rootOf: bundle => bundle === AGENT_CONTEXT_BUNDLE ? root : own(bundle), dispose: () => rm(temp, { recursive: true, force: true }) };
}

/** Bundles whose plugins are inserted or replace something: these need checking and an artifact. */
export function previewBundles(resolved: ResolvedPatches, repo: RepoContent): string[] {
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
      stage: "check", check: "host-entry", file: bundle ? `bundles/${bundle}/patch.yml` : "harness.yml",
      message: pluginEditText("host-patch-message", { target: operation.target }, getText),
      judgement: pluginEditText("host-patch-judgement", {}, getText),
      nextStep: "",
    });
  }
  return failures;
}
