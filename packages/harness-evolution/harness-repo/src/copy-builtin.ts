import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { PluginManifest } from "@actspace/cordis-adapter";
import { isMap, isSeq, parseDocument, type Document } from "yaml";
import type { BundlePackage, CustomPluginManifest } from "./contracts.js";
import { NAME_PATTERN } from "./validate.js";

/** `plugin-sources/<catalog id>/source.json`, written by `scripts/generate-plugin-sources.mjs`. */
export type BuiltinSourceInfo = {
  pluginId: string;
  version: string;
  packageName: string;
  /** Entry file relative to the copy root, e.g. `src/plugin.ts`. */
  entry: string;
  codec?: string;
  files: string[];
  hash: string;
};

export type CopyBuiltinInput = {
  /** The edit's worktree; paths below are relative to it. */
  worktree: string;
  /** `dist/plugin-sources` of the runtime package. */
  sourcesRoot: string;
  /** Catalog entry ids, e.g. `filesystem-read`. */
  pluginIds: readonly string[];
  bundle: string;
  /** Built-in manifests by catalog entry id. */
  builtinManifests: ReadonlyMap<string, PluginManifest>;
  /** The profile that enables the bundle, relative to the worktree: `harness.yml` (the base) or an Agent's `agents/<id>/harness.yml`. */
  profile?: string;
};

export type CopyBuiltinResult = {
  /** Files written, relative to the worktree with Git's "/" separator. */
  copied: string[];
  /** Plugins whose folder already existed and were left as they are. */
  skipped: string[];
};

/** Thrown before anything is written when an id cannot be copied. Recognised by `name`. */
export class CopyBuiltinError extends Error {
  override readonly name = "CopyBuiltinError" as const;
  constructor(message: string, readonly copyable: readonly string[]) {
    super(message);
  }
}

export function isCopyBuiltinError(value: unknown): value is CopyBuiltinError {
  return typeof value === "object" && value !== null && (value as { name?: unknown }).name === "CopyBuiltinError";
}

/** Catalog ids that have both a source copy and a manifest. */
export function copyableBuiltinIds(sourcesRoot: string, builtinManifests: ReadonlyMap<string, PluginManifest>): string[] {
  return [...builtinManifests.keys()].filter((id) => existsSync(join(sourcesRoot, id, "source.json"))).sort();
}

/** Throws `CopyBuiltinError` naming every problem in `pluginIds` and listing what can be copied. */
export function assertCopyable(input: Pick<CopyBuiltinInput, "sourcesRoot" | "pluginIds" | "bundle" | "builtinManifests">): void {
  if (!NAME_PATTERN.test(input.bundle)) throw new CopyBuiltinError(`插件包名 "${input.bundle}" 不合法：只能用小写字母、数字和连字符，例如 weather-tools。`, []);
  const copyable = copyableBuiltinIds(input.sourcesRoot, input.builtinManifests);
  const unknown = input.pluginIds.filter((id) => !copyable.includes(id));
  if (unknown.length > 0) throw new CopyBuiltinError(`找不到可以复制的内置插件：${unknown.join("、")}。可以复制的有：${copyable.join("、")}。`, copyable);
}

/**
 * Copies built-in plugin sources into `bundles/<bundle>/plugins/<id>/` (design V1-02 §6.3). Files are
 * copied byte for byte; a folder that already exists is skipped, never overwritten. Writes the
 * plugin's `manifest.json`, creates the bundle's `package.json` when missing, adds a `replace` to
 * `patch.yml` and enables the bundle in `harness.yml`.
 */
export async function copyBuiltin(input: CopyBuiltinInput): Promise<CopyBuiltinResult> {
  assertCopyable(input);
  const bundleDir = join("bundles", input.bundle);
  const copied: string[] = [];
  const skipped: string[] = [];
  for (const id of input.pluginIds) {
    const pluginDir = join(bundleDir, "plugins", id);
    if (existsSync(join(input.worktree, pluginDir))) {
      skipped.push(id);
      continue;
    }
    const source = await readSourceInfo(input.sourcesRoot, id);
    const manifest = input.builtinManifests.get(id);
    if (!manifest) throw new CopyBuiltinError(`内置插件 ${id} 没有清单。`, copyableBuiltinIds(input.sourcesRoot, input.builtinManifests));
    for (const file of source.files) {
      const target = join(input.worktree, pluginDir, file);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(input.sourcesRoot, id, file), target);
      copied.push(join(pluginDir, file));
    }
    const manifestFile = join(pluginDir, "manifest.json");
    await writeFile(join(input.worktree, manifestFile), `${JSON.stringify(customManifestFrom(manifest, input.bundle, id, source.entry), null, 2)}\n`);
    copied.push(manifestFile);
  }
  if (copied.length === 0) return { copied, skipped };

  const packageFile = join(bundleDir, "package.json");
  if (!existsSync(join(input.worktree, packageFile))) {
    const pkg: BundlePackage = { name: input.bundle, version: "0.1.0", description: `复制自内置插件 ${input.pluginIds.join("、")}`, type: "module" };
    await writeFile(join(input.worktree, packageFile), `${JSON.stringify(pkg, null, 2)}\n`);
    copied.push(packageFile);
  }
  const patchFile = join(bundleDir, "patch.yml");
  if (await addReplaceOps(join(input.worktree, patchFile), input.pluginIds.filter((id) => !skipped.includes(id)))) copied.push(patchFile);
  const profile = input.profile ?? "harness.yml";
  await mkdir(dirname(join(input.worktree, profile)), { recursive: true });
  if (await enableBundle(join(input.worktree, profile), input.bundle)) copied.push(profile);
  return { copied: copied.map(file => file.split(sep).join("/")), skipped };
}

export async function readSourceInfo(sourcesRoot: string, id: string): Promise<BuiltinSourceInfo> {
  return JSON.parse(await readFile(join(sourcesRoot, id, "source.json"), "utf8")) as BuiltinSourceInfo;
}

/** The custom manifest for a copied built-in: same host needs, services and contributions, new id. */
export function customManifestFrom(manifest: PluginManifest, bundle: string, catalogId: string, entry: string): CustomPluginManifest {
  const unique = (values: Iterable<string>): string[] => [...new Set(values)];
  const behaviors = manifest.behaviors;
  const optionalInjects = unique(behaviors.flatMap((behavior) => behavior.optionalInjects ?? []));
  return {
    id: `custom.${bundle}.${catalogId}`,
    title: manifest.display?.title ?? manifest.name,
    description: manifest.display?.description ?? manifest.name,
    entry,
    host: {
      required: unique(behaviors.flatMap((behavior) => behavior.host.required)),
      optional: unique(behaviors.flatMap((behavior) => behavior.host.optional)),
    },
    injects: unique(behaviors.flatMap((behavior) => behavior.injects ?? [])),
    ...(optionalInjects.length > 0 ? { optionalInjects } : {}),
    contributions: {
      services: [...manifest.contributions.services],
      tools: [...(manifest.contributions.tools ?? [])],
      events: [...manifest.contributions.events],
    },
    copiedFrom: { plugin: manifest.pluginId, version: manifest.version },
  };
}

/** Appends `- replace: { target: <id>, plugin: ./plugins/<id> }` for each id not already there. Returns whether the file changed. */
async function addReplaceOps(file: string, ids: readonly string[]): Promise<boolean> {
  const doc = await loadYamlDocument(file, "[]\n");
  if (doc.contents === null || doc.contents === undefined) doc.contents = doc.createNode([]);
  if (!isSeq(doc.contents)) throw new Error(`${file} 不是一个列表，不能追加 replace。把它改成列表后再复制。`);
  const existing = doc.toJS() as unknown[];
  let changed = false;
  for (const id of ids) {
    const plugin = `./plugins/${id}`;
    const present = existing.some((op) => {
      const replace = (op as { replace?: { target?: unknown; plugin?: unknown } } | null)?.replace;
      return replace?.target === id && replace.plugin === plugin;
    });
    if (present) continue;
    const node = doc.createNode({ replace: { target: id, plugin } });
    const inner = node.get("replace", true);
    if (isMap(inner)) inner.flow = true;
    doc.contents.add(node);
    changed = true;
  }
  if (changed) await writeFile(file, doc.toString());
  return changed;
}

/** Adds `bundle` to `harness.yml`'s `bundles` when missing. Returns whether the file changed. */
async function enableBundle(file: string, bundle: string): Promise<boolean> {
  const doc = await loadYamlDocument(file, "bundles: []\noverrides: []\n");
  if (!isMap(doc.contents)) throw new Error(`${file} 不是一个对象，不能启用插件包 ${bundle}。`);
  let bundles = doc.contents.get("bundles", true);
  if (bundles === undefined || bundles === null || (!isSeq(bundles) && (bundles as { value?: unknown }).value === null)) {
    doc.contents.set("bundles", doc.createNode([]));
    bundles = doc.contents.get("bundles", true);
  }
  if (!isSeq(bundles)) throw new Error(`${file} 里的 bundles 不是列表，不能启用插件包 ${bundle}。`);
  if ((bundles.toJSON() as unknown[]).includes(bundle)) return false;
  bundles.flow = false;
  bundles.add(doc.createNode(bundle));
  await writeFile(file, doc.toString());
  return true;
}

async function loadYamlDocument(file: string, fallback: string): Promise<Document> {
  const text = existsSync(file) ? await readFile(file, "utf8") : fallback;
  const doc: Document = parseDocument(text);
  if (doc.errors.length > 0) throw new Error(`${file} 不是合法的 YAML：${doc.errors[0]?.message ?? ""}`);
  return doc;
}
