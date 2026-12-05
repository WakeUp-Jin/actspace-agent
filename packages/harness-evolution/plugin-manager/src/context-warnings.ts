import type { ContextTextsView, ContextTextWarning } from "@actspace/shared";
import type { PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";

/** Paths use changedPathsBetween's Agent view, including the synthetic agent-context bundle. */
export function reviewContextWarnings(warnings: readonly ContextTextWarning[], paths: readonly string[], changes: readonly PluginEditReviewContextChange[], before: ContextTextsView, after: ContextTextsView): readonly ContextTextWarning[] {
  const changed = new Set(paths);
  const entries = new Set(changes.map(change => change.entryId));
  const bundles = [...before.snapshot().bundles, ...after.snapshot().bundles];
  return warnings.filter(warning => {
    // A bundle alone (or an unscoped resident-limit warning) cannot identify the changed item.
    if (!warning.bundle || (!warning.path && !warning.entryId)) return false;
    const files = bundles.filter(bundle => bundle.name === warning.bundle).flatMap(bundle => [...bundle.files, ...(bundle.skills ?? [])]);
    const targets = files.filter(file => warning.path ? file.path === warning.path : file.entryId === warning.entryId);
    if (warning.path && changed.has(`bundles/${warning.bundle}/${warning.path}`)) return true;
    if (!warning.path && targets.some(file => changed.has(`bundles/${warning.bundle}/${file.path}`))) return true;
    if (!changed.has("harness.yml")) return false;
    // Profile-only edits have no text file diff. Check this contribution, not merely the entry id:
    // another bundle may change the very same entry without touching the warned contribution.
    const ids = warning.entryId ? [warning.entryId] : targets.map(file => file.entryId);
    return ids.some(id => {
      if (!entries.has(id)) return false;
      const old = before.entry(id)?.contributions ?? [];
      const next = after.entry(id)?.contributions ?? [];
      const matches = (item: { bundle: string; path: string }) => item.bundle === warning.bundle && (!warning.path || item.path === warning.path);
      const oldIndex = old.findIndex(matches), nextIndex = next.findIndex(matches);
      if ((oldIndex < 0) !== (nextIndex < 0)) return true;
      if (oldIndex < 0) return false;
      // Only an actual relative-order reversal involving this contribution counts as a reorder.
      return old.some((item, index) => {
        const moved = next.findIndex(candidate => candidate.bundle === item.bundle && candidate.path === item.path);
        return moved >= 0 && (index < oldIndex) !== (moved < nextIndex);
      });
    });
  });
}
