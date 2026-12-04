import type { StartupSelection } from "@actspace/boot";
import { homePath } from "@actspace/shared";
import { loadArtifact } from "@actspace/harness-control";
import { assertHostPatchTargets, type HostSelection } from "./composition.js";

/** `<dataRoot>/harness/artifacts`: where every bundle build is published, for both sides. */
export function harnessArtifactRoot(dataRoot: string): string {
  return homePath(dataRoot, "harnessArtifacts");
}

/**
 * Reads the Host side of a launcher selection before the Host composition is made: its `hostPatch` and
 * each artifact a `replace` (or artifact-backed `insert`) names, verified on disk. Absent when the
 * selection changes no Host entry. A missing or tampered artifact throws, naming it; the caller treats
 * that as this level failing to start. A patch that touches a row Harnesses carry is refused here, before anything is
 * built: only Host-only rows can be patched on the Host (the change belongs in a Harness copy).
 */
export async function loadHostSelection(dataRoot: string, selection: StartupSelection | undefined): Promise<HostSelection | undefined> {
  const patch = selection?.hostPatch;
  if (patch === undefined || patch.operations.length === 0) return undefined;
  assertHostPatchTargets(patch);
  const ids = new Set<string>();
  for (const operation of patch.operations) {
    if (operation.kind === "replace") ids.add(operation.artifactId);
    else if (operation.kind === "insert" && operation.entry.artifactId !== undefined) ids.add(operation.entry.artifactId);
  }
  const root = harnessArtifactRoot(dataRoot);
  const artifacts = [];
  for (const id of [...ids].sort()) {
    try { artifacts.push(await loadArtifact(root, id)); }
    catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
      throw new Error(`Host selection ${selection!.commit}: artifact ${id} cannot be loaded from ${root}${cause}`, { cause: error });
    }
  }
  return { patch, artifacts };
}
