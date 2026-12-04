import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, type ApprovedState, type LaunchChoice, type StartupSelection } from "@actspace/boot";
import type { SharedArtifactModule } from "@actspace/cordis-adapter";
import { remapArtifacts } from "@actspace/harness-control";
import type { EditFailure } from "@actspace/harness-repo";
import { BUILD_INFO_FILE, hostDigest, rebuildFromSource, type BuildInfo } from "./build.js";

// ── Rebuild after an app upgrade (T3.4) ──────────────────────────────────────────────────────────

export type RefreshInput = {
  dataRoot: string;
  artifactRoot: string;
  /** Shared modules of the running app. */
  sharedModules: readonly SharedArtifactModule[];
  /** `plugin-types/` of the running app. */
  typesRoot: string;
  launch: LaunchChoice;
  /** `main` (default) or an Agent id: whose approved state the rebuilt ids are written back to. */
  harnessId?: string;
};

/** A bundle left out of this startup; passed to `HarnessControl` as `launch.skip`. */
export type SkippedBundle = { bundle: string; message: string };

export type RefreshResult = {
  launch: LaunchChoice & { skip?: SkippedBundle[] };
  /** Bundles rebuilt against the running app. */
  rebuilt: string[];
};

/**
 * Before the launcher's selection is mounted: every bundle whose artifact was built against another
 * set of shared modules (its `build.json` `hostDigest`), or whose artifact is gone, is rebuilt from
 * the source kept in the artifact. Rebuilt artifact ids replace the old ones in the selection and in
 * every level of `ApprovedState` that names them. A bundle that does not rebuild is skipped for this
 * startup (`skip`, first failure's file, line and message); `HarnessControl` reports and records it.
 */
export async function refreshSelection(input: RefreshInput): Promise<RefreshResult> {
  const selection = input.launch.selection;
  if (!selection) return { launch: input.launch, rebuilt: [] };
  const current = hostDigest(input.sharedModules);
  const ids = new Map<string, string>();
  const rebuilt: string[] = [];
  const skip: SkippedBundle[] = [];
  for (const [bundle, artifactId] of Object.entries(selection.bundles)) {
    if ((await builtAgainst(input.artifactRoot, artifactId)) === current) continue;
    const result = await rebuildFromSource({ artifactRoot: input.artifactRoot, artifactId, sharedModules: input.sharedModules, typesRoot: input.typesRoot });
    if (!result.ok) { skip.push({ bundle, message: rebuildFailure(bundle, result.failures) }); continue; }
    rebuilt.push(bundle);
    if (result.artifact.artifactId !== artifactId) ids.set(artifactId, result.artifact.artifactId);
  }
  const withSkip = (launch: LaunchChoice) => ({ ...launch, ...(skip.length > 0 ? { skip } : {}) });
  if (rebuilt.length === 0) return { launch: withSkip(input.launch), rebuilt };
  const next = { ...remapSelection(selection, ids), ...(skip.length === 0 ? { hostDigest: current } : {}) };
  const state = await readApprovedState(input.dataRoot, input.harnessId);
  const updated: ApprovedState = { ...state };
  if (state.pending) updated.pending = { ...remapSelection(state.pending, ids), edit: state.pending.edit };
  if (state.approved) updated.approved = remapSelection(state.approved, ids);
  if (state.lastGood) updated.lastGood = remapSelection(state.lastGood, ids);
  if (input.launch.level === "pending" && state.pending?.commit === selection.commit) updated.pending = { ...next, edit: state.pending.edit };
  if (input.launch.level === "approved" && state.approved?.commit === selection.commit) updated.approved = next;
  if (input.launch.level === "last-good" && state.lastGood?.commit === selection.commit) updated.lastGood = next;
  await writeApprovedState(input.dataRoot, updated, input.harnessId);
  return { launch: withSkip({ level: input.launch.level, selection: next }), rebuilt };
}

/** `hostDigest` of an artifact's `build.json`; `undefined` when it is missing or unreadable. */
async function builtAgainst(artifactRoot: string, artifactId: string): Promise<string | undefined> {
  try { return (JSON.parse(await readFile(join(artifactRoot, artifactId, BUILD_INFO_FILE), "utf8")) as BuildInfo).hostDigest; }
  catch { return undefined; }
}

function remapSelection(selection: StartupSelection, ids: ReadonlyMap<string, string>): StartupSelection {
  if (ids.size === 0) return selection;
  return {
    ...selection,
    bundles: Object.fromEntries(Object.entries(selection.bundles).map(([bundle, id]) => [bundle, ids.get(id) ?? id])),
    ...(selection.harnessPatch ? { harnessPatch: remapArtifacts(selection.harnessPatch, ids) } : {}),
    ...(selection.hostPatch ? { hostPatch: remapArtifacts(selection.hostPatch, ids) } : {}),
  };
}

function rebuildFailure(bundle: string, failures: readonly EditFailure[]): string {
  const first = failures[0];
  if (!first) return `应用升级后，插件包 ${bundle} 重建失败。`;
  const where = first.file ? `${first.file}${first.line !== undefined ? `:${first.line}` : ""}：` : "";
  const more = failures.length > 1 ? `（共 ${failures.length} 条错误）` : "";
  return `应用升级后，插件包 ${bundle} 重建失败：${where}${first.message}${more}。${first.nextStep}`;
}
