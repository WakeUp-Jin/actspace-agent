import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StartupSelection } from "@actspace/boot";
import type { Patch } from "@actspace/bundle";
import { loadArtifact, type ApplyFailure, type SelectionRecord, type StartupReport } from "@actspace/harness-control";
import { checkComposition, harnessPaths, headOf, type EditRecord } from "@actspace/harness-repo";
import { HostWritableRoots } from "@actspace/tool-runtime";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { PluginEdits, type PluginEditApproval, type PluginEditsHarness, type PluginEditsOptions } from "../edits.js";
import { BASE, BUILTIN, FS_READ_MANIFEST, NO_HOST, requireBuiltRuntime, SOURCES_ROOT, sharedModules, tempDir, TYPES_ROOT } from "./fixtures.js";

const EMPTY: Patch = { id: "custom-bundles", provenance: "harness-repo", operations: [] };

/** Stands in for `HarnessControl`: records each apply and keeps the composition `main` would run. */
export function fakeHarness(artifactRoot: string, host: typeof NO_HOST, failure?: ApplyFailure, startup?: () => StartupReport | undefined, inPlaceFailure?: ApplyFailure, toolDigests?: ReadonlyMap<string, string>) {
  const applied: { way: "in-place" | "swap"; selection: StartupSelection }[] = [];
  let running: ReturnType<PluginEditsHarness["running"]>;
  const apply = (way: "in-place" | "swap") => async (selection: StartupSelection) => {
    applied.push({ way, selection });
    if (failure) return { ok: false as const, failure };
    if (inPlaceFailure && way === "in-place") return { ok: false as const, failure: inPlaceFailure };
    const artifacts = await Promise.all(Object.values(selection.bundles).map((id) => loadArtifact(artifactRoot, id)));
    const checked = checkComposition({ base: BASE, patches: { harness: selection.harnessPatch ?? EMPTY, host: { ...EMPTY, id: "custom-bundles-host" }, artifacts, custom: [] }, host });
    if (!checked.ok) throw new Error(JSON.stringify(checked.failures));
    running = checked.composition;
    return { ok: true as const, record: {} as SelectionRecord };
  };
  const harness: PluginEditsHarness = { running: () => running, applyInPlace: apply("in-place"), applySwap: apply("swap"), ...(startup ? { startup } : {}), ...(toolDigests ? { toolDigests: () => toolDigests } : {}) };
  return { harness, applied };
}

/** `hostReadFile`: the read-file plugin is a Host entry here, so replacing it waits for a restart. */
export async function setup(options: { approve?: PluginEditApproval; failure?: ApplyFailure; inPlaceFailure?: ApplyFailure; toolDigests?: ReadonlyMap<string, string>; hostReadFile?: boolean; startup?: () => StartupReport | undefined; inspection?: PluginEditsOptions["inspection"] } = {}) {
  requireBuiltRuntime();
  const home = await tempDir("actspace-edits-");
  const dataRoot = await tempDir("actspace-edits-data-");
  const artifactRoot = join(dataRoot, "artifacts");
  const modules = await sharedModules();
  const compatibility = { ...NO_HOST, sharedModules: modules };
  const { harness, applied } = fakeHarness(artifactRoot, compatibility, options.failure, options.startup, options.inPlaceFailure, options.toolDigests);
  const approvals: PluginEditReview[] = [];
  const roots = new HostWritableRoots();
  const config: PluginEditsOptions = {
    home, dataRoot, artifactRoot, sharedModules: modules, typesRoot: TYPES_ROOT,
    builtin: { sourcesRoot: SOURCES_ROOT, builtinManifests: new Map([["filesystem-read", FS_READ_MANIFEST]]) },
    base: async () => BASE, builtinEntries: options.hostReadFile ? { harness: ["tools-runtime"], host: ["filesystem-read"] } : BUILTIN, compatibility,
    timing: { kernelEntries: new Set(["tools-runtime"]), contextSourceEntries: new Set(), selfEntries: new Set() },
    harness, writableRoots: roots,
    approve: async (review, context) => { approvals.push(review); return options.approve ? options.approve(review, context) : { approved: true }; },
    ...(options.inspection ? { inspection: options.inspection } : {}),
  };
  const edits = new PluginEdits(config);
  await edits.open();
  const { repo } = harnessPaths(home);
  /** Another instance on the same home and data, e.g. as the next app version would see it. */
  const another = (overrides: Partial<PluginEditsOptions>) => new PluginEdits({ ...config, ...overrides });
  return { home, dataRoot, repo, edits, harness, applied, approvals, roots, another, initial: (await headOf(repo))! };
}

/** Starts `name` with a copy of the read-file plugin in bundle `my-read` and changes one line. */
export async function copyEdit(edits: PluginEdits, name: string): Promise<EditRecord> {
  const { record } = await edits.start({ name, purpose: "读文件时多给一行提示", sessionId: "session-1", copy: ["filesystem-read"], bundle: "my-read" });
  const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/line-range.ts");
  await writeFile(file, `// ${name}\n${await readFile(file, "utf8")}`);
  return record;
}


/** A tool the SDK way (`defineTool` with literal fields) in the copy's `src/probe.ts`; `defineTool` is local so the file type-checks on its own. */
export async function addProbeTool(record: EditRecord, fields: { description?: string; definitionVersion?: number } = {}): Promise<void> {
  const file = join(record.worktree, "bundles/my-read/plugins/filesystem-read/src/probe.ts");
  await writeFile(file, [
    "const defineTool = (input: unknown) => input;",
    "export const probe = defineTool({",
    '  pluginId: "custom.my-read", name: "probe_tool", description: ' + JSON.stringify(fields.description ?? "探针") + ',',
    '  inputSchema: { type: "object", properties: {}, additionalProperties: false },',
    ...(fields.definitionVersion === undefined ? [] : [`  definitionVersion: ${fields.definitionVersion},`]),
    '  execute: () => "ok",',
    "});",
    "",
  ].join("\n"));
}
