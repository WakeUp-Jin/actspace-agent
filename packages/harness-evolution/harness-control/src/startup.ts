import type { Patch, PatchOperation } from "@actspace/bundle";

/** The bundle an operation id belongs to (`<bundle>#<n>`), or `undefined` for `profile#<n>`. */
export function operationBundle(operation: Pick<PatchOperation, "id">): string | undefined {
  const at = operation.id.lastIndexOf("#");
  const owner = at > 0 ? operation.id.slice(0, at) : undefined;
  return owner === "profile" || operation.id === "context-files#host" ? undefined : owner;
}

type ContextOperation = Omit<Extract<PatchOperation, { kind: "replace-config" }>, "config"> & {
  config: { readonly bundles: readonly { readonly name: string; readonly artifactId: string }[] };
};
function isContextOperation(op: PatchOperation): op is ContextOperation {
  if (op.kind !== "replace-config" || op.target !== "context-files" || !op.config || typeof op.config !== "object" || Array.isArray(op.config)) return false;
  const bundles = (op.config as { bundles?: unknown }).bundles;
  return Array.isArray(bundles) && bundles.every(row => row && typeof row === "object" && typeof row.name === "string" && typeof row.artifactId === "string");
}

export function contextBundleNames(patch: Patch): string[] {
  return patch.operations.flatMap(op => isContextOperation(op)
    ? op.config.bundles.flatMap(row => row && typeof row === "object" && "name" in row && typeof row.name === "string" ? [row.name] : []) : []);
}

export function patchUsesBundle(patch: Patch, bundle: string): boolean {
  return patch.operations.some(op => operationBundle(op) === bundle) || contextBundleNames(patch).includes(bundle);
}

export function bundleEntryIds(patch: Patch, bundle: string): string[] {
  return [...patch.operations.filter((op) => operationBundle(op) === bundle).map((op) => (op.kind === "insert" ? op.entry.entryId : op.target)), ...(contextBundleNames(patch).includes(bundle) ? ["context-files"] : [])];
}

export type BundleRemoval = {
  patch: Patch;
  /** Bundles removed besides the requested one, because they target an entry only it inserted. */
  dependents: string[];
};

/**
 * Drops every operation of `bundle`. A later bundle whose operation targets an entry that `bundle`
 * inserted is dropped whole (loading half a bundle is never right); a `profile` override on such an
 * entry is dropped alone.
 */
export function withoutBundle(patch: Patch, bundle: string): BundleRemoval {
  const removed = new Set([bundle]);
  const dependents: string[] = [];
  for (;;) {
    const inserted = new Set(patch.operations.filter((op) => op.kind === "insert" && removed.has(operationBundle(op) ?? "")).map((op) => (op.kind === "insert" ? op.entry.entryId : "")));
    const next = patch.operations.find((op) => referencesEntry(op, inserted) && operationBundle(op) !== undefined && !removed.has(operationBundle(op)!));
    if (!next) {
      const operations = patch.operations.filter((op) => {
        const owner = operationBundle(op);
        if (owner !== undefined) return !removed.has(owner);
        return !referencesEntry(op, inserted);
      });
      return { patch: { ...patch, operations: operations.map(op => isContextOperation(op)
        ? { ...op, config: { ...op.config, bundles: op.config.bundles.filter(row => !(row && typeof row === "object" && "name" in row && removed.has(String(row.name)))) } } : op) }, dependents };
    }
    removed.add(operationBundle(next)!);
    dependents.push(operationBundle(next)!);
  }
}

/** The operation targets one of `ids`, or (an insert) is anchored after one. */
function referencesEntry(op: PatchOperation, ids: ReadonlySet<string>): boolean {
  return op.kind === "insert" ? op.after !== undefined && ids.has(op.after) : ids.has(op.target);
}

/** Message and stack of an error and everything it wraps (`cause`, `AggregateError.errors`). */
export function errorText(error: unknown, depth = 0): string {
  if (depth > 8 || error === undefined || error === null) return "";
  if (!(error instanceof Error) && typeof error !== "object") return String(error);
  const record = error as { message?: unknown; stack?: unknown; cause?: unknown; errors?: unknown; diagnostics?: unknown };
  const parts = [typeof record.stack === "string" ? record.stack : typeof record.message === "string" ? record.message : String(error)];
  if (Array.isArray(record.diagnostics)) parts.push(JSON.stringify(record.diagnostics));
  if (record.cause !== undefined) parts.push(errorText(record.cause, depth + 1));
  if (Array.isArray(record.errors)) for (const item of record.errors) parts.push(errorText(item, depth + 1));
  return parts.join("\n");
}

export type BundleIdentity = { bundle: string; artifactId: string; pluginId: string; entryIds: readonly string[] };

/**
 * Which bundle a mount failure came from: the one whose artifact path or plugin id appears in the
 * error (stack frames carry the artifact's file URL), else the one whose entry id is named, else
 * the last one (bundles apply in order, so the last is the likeliest to break the rest).
 */
export function findCulprit(error: unknown, bundles: readonly BundleIdentity[]): string | undefined {
  if (bundles.length === 0) return undefined;
  const text = errorText(error);
  const named = (needle: string) => new RegExp(`(^|[^\\w.-])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`).test(text);
  return bundles.find((item) => text.includes(item.artifactId))?.bundle
    ?? bundles.find((item) => named(item.pluginId))?.bundle
    ?? bundles.find((item) => item.entryIds.some(named))?.bundle
    ?? bundles.at(-1)!.bundle;
}

/** Replaces artifact ids in a patch after a rebuild (old id → new id). */
export function remapArtifacts(patch: Patch, ids: ReadonlyMap<string, string>): Patch {
  return {
    ...patch,
    operations: patch.operations.map((op) => {
      if (op.kind === "replace") return { ...op, artifactId: ids.get(op.artifactId) ?? op.artifactId };
      if (op.kind === "insert" && op.entry.artifactId) return { ...op, entry: { ...op.entry, artifactId: ids.get(op.entry.artifactId) ?? op.entry.artifactId } };
      if (isContextOperation(op)) return { ...op, config: { ...op.config, bundles: op.config.bundles.map(row => row && typeof row === "object" && "artifactId" in row && typeof row.artifactId === "string" ? { ...row, artifactId: ids.get(row.artifactId) ?? row.artifactId } : row) } };
      return op;
    }),
  };
}
