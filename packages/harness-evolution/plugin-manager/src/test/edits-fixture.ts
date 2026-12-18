import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { publishHarnessCommit, type StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { loadArtifact, type ApplyFailure, type SelectionRecord, type StartupReport } from "@actspace/harness-control";
import { runGit, ensureRepo, checkComposition, harnessPaths, headOf, type EditRecord } from "@actspace/harness-repo";
import { HostWritableRoots } from "@actspace/tool-runtime";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { PluginEdits, type PluginEditApproval, type PluginEditsHarness, type PluginEditsOptions } from "../edits.js";
import { registerPluginEditNoticeTexts } from "../texts.js";
import { fakeContextTexts } from "./context-fixture.js";
import { BASE, BUILTIN, FS_READ_MANIFEST, NO_HOST, requireBuiltRuntime, SOURCES_ROOT, sharedModules, tempDir, TYPES_ROOT } from "./fixtures.js";

const EMPTY: Patch = { id: "custom-bundles", provenance: "harness-repo", operations: [] };

/** Stands in for `HarnessControl`: records each apply and keeps the composition `main` would run. */
export function fakeHarness(artifactRoot: string, host: typeof NO_HOST, failure?: ApplyFailure, startup?: () => StartupReport | undefined, inPlaceFailure?: ApplyFailure) {
  const applied: { way: "in-place"; selection: StartupSelection }[] = [];
  let revision = 0;
  let running: ReturnType<PluginEditsHarness["running"]>;
  const apply = (way: "in-place") => async (selection: StartupSelection) => {
    applied.push({ way, selection });
    if (failure) return { ok: false as const, failure };
    if (inPlaceFailure && way === "in-place") return { ok: false as const, failure: inPlaceFailure };
    const artifacts = await Promise.all(Object.values(selection.bundles).map((id) => loadArtifact(artifactRoot, id)));
    const checked = checkComposition({ base: BASE, patches: { harness: selection.harnessPatch ?? EMPTY, host: { ...EMPTY, id: "custom-bundles-host" }, artifacts, custom: [] }, host });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures));
    running = checked.composition;
    publishHarnessCommit(dirname(artifactRoot), selection.commit);
    return { ok: true as const, record: { harnessId: "main", revision: ++revision } as SelectionRecord };
  };
  const harness: PluginEditsHarness = { running: () => running, applyInPlace: apply("in-place"), users: () => 0, onIdle: work => { queueMicrotask(() => { void work(apply("in-place")); }); return () => {}; }, ...(startup ? { startup } : {}) };
  return { harness, applied };
}

/** `hostReadFile`: the read-file plugin is a Host entry here, so replacing it waits for a restart. */
export async function setup(options: { approve?: PluginEditApproval; failure?: ApplyFailure; inPlaceFailure?: ApplyFailure; hostReadFile?: boolean; startup?: () => StartupReport | undefined; inspection?: PluginEditsOptions["inspection"]; evaluation?: PluginEditsOptions["evaluation"] } = {}) {
  requireBuiltRuntime();
  const dataRoot = await tempDir("actspace-edits-");
  const artifactRoot = join(dataRoot, "artifacts");
  const modules = await sharedModules();
  const compatibility = { ...NO_HOST, sharedModules: modules };
  const { harness, applied } = fakeHarness(artifactRoot, compatibility, options.failure, options.startup, options.inPlaceFailure);
  const approvals: PluginEditReview[] = [];
  const errors: unknown[] = [];
  const delivered = { count: 0 };
  const roots = new HostWritableRoots();
  // The Host registers the notice texts once at start; the manager reads them back through the registry.
  const texts = fakeContextTexts();
  registerPluginEditNoticeTexts(texts);
  const config: PluginEditsOptions = {
    dataRoot, artifactRoot, sharedModules: modules, typesRoot: TYPES_ROOT,
    builtin: { sourcesRoot: SOURCES_ROOT, builtinManifests: new Map([["filesystem-read", FS_READ_MANIFEST]]) },
    base: async () => BASE, builtinEntries: options.hostReadFile ? { harness: ["tools-runtime"], host: ["filesystem-read"] } : BUILTIN, compatibility,
    timing: { kernelEntries: new Set(["tools-runtime"]), contextSourceEntries: new Set(["context-files"]), selfEntries: new Set() },
    contextTexts: () => texts,
    harness, writableRoots: roots,
    approve: async (review, context) => { approvals.push(review); return options.approve ? options.approve(review, context) : { approved: true }; },
    ...(options.inspection ? { inspection: options.inspection } : {}),
    // A Session whose id starts with "engineer" is a Harness engineer's run: its edits are passive.
    triggerOf: sessionId => (sessionId.startsWith("engineer") ? { kind: "passive", runId: "run-1" } : undefined),
    ...(options.evaluation ? { evaluation: options.evaluation } : {}),
    deliverNotices: async () => { delivered.count++; },
    onError: error => { errors.push(error); },
  };
  // This fixture represents an existing installation with an initial commit.
  await ensureRepo(dataRoot);
  const edits = new PluginEdits(config);
  await edits.open();
  const { repo } = harnessPaths(dataRoot);
  /** Another instance on the same data root, e.g. as the next app version would see it. */
  const another = (overrides: Partial<PluginEditsOptions>) => new PluginEdits({ ...config, ...overrides });
  return { texts, dataRoot, repo, edits, harness, applied, approvals, roots, another, errors, delivered, initial: (await headOf(repo))! };
}

/** Simulate the engineer's git commands outside the Host workflow. */
export async function checkoutEdit(edits: PluginEdits, input: Parameters<PluginEdits["start"]>[0] & { copy?: string[]; bundle?: string }) {
  const { copy, bundle, ...registration } = input;
  const result = await edits.start(registration);
  const { record, repo } = result;
  await runGit(repo, ["worktree", "add", "-b", record.branch, record.worktree, "main"]);
  if (copy) await edits.copy({ name: input.name, copy, bundle }, { sessionId: input.sessionId });
  return result;
}

export async function commitFiles(record: Pick<EditRecord, "worktree">) {
  await runGit(record.worktree, ["add", "-A"]);
  await runGit(record.worktree, ["commit", "-m", "工程师提交"]);
}

/** Starts `name` with a copy of the read-file plugin in bundle `my-read` and changes one line. */
export async function copyEdit(edits: PluginEdits, name: string, sessionId = "session-1"): Promise<EditRecord> {
  const { record } = await checkoutEdit(edits, { name, purpose: "读文件时多给一行提示", sessionId, copy: ["filesystem-read"], bundle: "my-read" });
  const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
  await writeFile(file, `// ${name}\n${await readFile(file, "utf8")}`);
  await commitFiles(record);
  return record;
}

/** An edit on top of the `my-read` bundle that `copyEdit` merged: adds one line at the top (`where: "top"`) or at the end of the same file. */
export async function touchEdit(edits: PluginEdits, name: string, sessionId: string, where: "top" | "end"): Promise<EditRecord> {
  const { record } = await checkoutEdit(edits, { name, purpose: `改 ${name}`, sessionId });
  const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
  const text = await readFile(file, "utf8");
  await writeFile(file, where === "top" ? `// ${name}\n${text}` : `${text}\n// ${name}\n`);
  await commitFiles(record);
  return record;
}
