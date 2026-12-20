import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validatePluginManifest, type PluginManifest } from "./manifest.js";
import { scanModuleImports, type ModuleImport, type ModuleImports } from "./module-imports.js";

export interface SharedArtifactModule {
  readonly specifier: string;
  /** Host-owned, fixed module entry; its transitive lifetime belongs to the Host. */
  readonly url: string;
  readonly integrity: string;
}
export interface PluginArtifactManifest {
  readonly schemaVersion: 1;
  readonly plugin: PluginManifest;
  readonly files: readonly { readonly path: string; readonly integrity: string }[];
  readonly sharedModules: readonly SharedArtifactModule[];
}
export interface PluginArtifact {
  readonly artifactId: string;
  readonly root: string;
  readonly manifest: PluginArtifactManifest;
}
export interface PublishPluginArtifact {
  readonly sourceRoot: string;
  readonly artifactRoot: string;
  readonly plugin: PluginManifest;
  readonly files: readonly string[];
  readonly sharedModules?: readonly SharedArtifactModule[];
  /**
   * Import tables made ahead of time by `scanModuleImports`, by the module file's `artifactHash`. A table is used
   * only for a file whose bytes have that hash; every other module is parsed. A table decides which imports the
   * rules check and nothing compares it with the text, so pass only tables made by the build that made the files.
   */
  readonly moduleImports?: Readonly<Record<string, ModuleImports>>;
}
const manifestFile = "artifact.json";
/** Bundle context and its preserved source are data, including executable Skill assets. */
function isModule(path: string): boolean { return !path.startsWith("context/") && !path.startsWith("source/context/") && /\.(mjs|js)$/.test(path); }
export function artifactHash(bytes: string | Uint8Array): string {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
function identity(manifest: PluginArtifactManifest): string {
  // Source location is diagnostic provenance, not executable content.
  return artifactHash(canonical({ ...manifest, plugin: { ...manifest.plugin, source: { kind: manifest.plugin.source.kind } } }));
}
function validPath(path: string): void {
  if (!path || path.includes("\\") || path.includes("\0") || path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === "..") || path === manifestFile) {
    throw new Error(`Invalid artifact path: ${path}`);
  }
}
async function regularFile(root: string, path: string): Promise<Buffer> {
  validPath(path);
  let current = root;
  if (!(await lstat(current)).isDirectory() || (await lstat(current)).isSymbolicLink()) throw new Error(`Invalid artifact root: ${root}`);
  const parts = path.split("/");
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error(`Artifact symlink is forbidden: ${path}`);
  }
  // 最后一段不走 lstat 再 readFile：O_NOFOLLOW 打开后用同一句柄 stat 和读，检查与读取之间文件不会被换掉。
  const file = join(current, parts[parts.length - 1]!);
  // Windows lacks O_NOFOLLOW. Reject reparse-point links and compare the opened handle to the directory entry.
  const entry = process.platform === "win32" ? await lstat(file, { bigint: true }) : undefined;
  if (entry?.isSymbolicLink()) throw new Error(`Artifact symlink is forbidden: ${path}`);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP") throw new Error(`Artifact symlink is forbidden: ${path}`);
    throw error;
  });
  try {
    const opened = await handle.stat({ bigint: true });
    if (entry && (entry.dev !== opened.dev || entry.ino !== opened.ino)) throw new Error("Artifact file changed during open");
    if (!opened.isFile()) throw new Error(`Artifact requires a regular file: ${path}`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
async function verifyShared(modules: readonly SharedArtifactModule[], contents = true): Promise<void> {
  const seen = new Set<string>();
  for (const module of modules) {
    if (seen.has(module.specifier) || module.specifier.startsWith(".") || isBuiltin(module.specifier)) throw new Error(`Invalid shared module: ${module.specifier}`);
    seen.add(module.specifier);
    if (!module.url.startsWith("file:") || (contents && artifactHash(await readFile(fileURLToPath(module.url))) !== module.integrity)) throw new Error(`Shared module integrity mismatch: ${module.specifier}`);
  }
}

/**
 * Import tables of the modules this process has parsed or written, by the file's `artifactHash`. Admission still
 * hashes every file and checks every import against the rules; a table only saves parsing bytes that were parsed
 * before. Past the limit the table used longest ago is dropped, and that module is parsed again when next admitted.
 */
const IMPORT_TABLES_LIMIT = 1024;
const importTables = new Map<string, ModuleImports>();
function rememberTable(integrity: string, table: ModuleImports): void {
  importTables.delete(integrity);
  importTables.set(integrity, table);
  if (importTables.size > IMPORT_TABLES_LIMIT) importTables.delete(importTables.keys().next().value!);
}

/** A module's text, its import table, and the approved Host module behind each import that names one. */
interface CheckedModule {
  readonly source: string;
  readonly table: ModuleImports;
  /** By position in `table.imports`. */
  readonly host: ReadonlyMap<number, SharedArtifactModule>;
}

/** Validate enumerated ESM imports. `integrity` is the `artifactHash` of `bytes`; `scanned` holds tables made ahead of time. */
async function checkModule(path: string, bytes: Buffer, integrity: string, files: ReadonlySet<string>, shared: readonly SharedArtifactModule[], scanned?: Readonly<Record<string, ModuleImports>>): Promise<CheckedModule> {
  const source = bytes.toString("utf8");
  const table = importTables.get(integrity) ?? scanned?.[integrity] ?? await scanModuleImports(source);
  rememberTable(integrity, table);
  const host = new Map<number, SharedArtifactModule>();
  table.imports.forEach(([name], index) => {
    if (name.startsWith("node:") && isBuiltin(name)) return;
    if (name.startsWith("./") || name.startsWith("../")) {
      const target = posix.normalize(posix.join(posix.dirname(path), name));
      if (!files.has(target) || !/\.(mjs|js)$/.test(target)) throw new Error(`Unfixed import ${name} in ${path}`);
      return;
    }
    const approved = shared.find(item => item.specifier === name || item.url === name);
    if (!approved) throw new Error(`Unapproved external import ${name} in ${path}`);
    host.set(index, approved);
  });
  if (table.rejected) throw new Error(`${table.rejected} in ${path}`);
  return { source, table, host };
}

/**
 * Rewrite only approved Host module references: to the module's URL when publishing, back to its specifier when
 * relocating. In a well-formed module a string literal replaced by a string literal changes nothing else, so the
 * table of the new text follows from the old one and is kept: admitting the new text does not parse it. The new
 * text of any other module is parsed when it is admitted (`ModuleImports.wellFormed` says why).
 */
function retarget({ source, table, host }: CheckedModule, reference: (module: SharedArtifactModule) => string): string {
  if (host.size === 0) return source;
  if (!table.wellFormed) {
    // The table can list an import twice, or two that overlap. Each is replaced in the text as it then stands, the last first.
    let text = source;
    for (const index of [...host.keys()].sort((a, b) => table.imports[b]![1] - table.imports[a]![1])) {
      const [, start, end] = table.imports[index]!;
      text = text.slice(0, start) + JSON.stringify(reference(host.get(index)!)) + text.slice(end);
    }
    return text;
  }
  // Text and table are built together, so each place in the table is where the text has the literal.
  const imports = new Array<ModuleImport>(table.imports.length);
  let text = "";
  let copied = 0;
  // A table follows the order the rules check imports, not the text: a decorator's import comes after the import it decorates.
  for (const index of [...imports.keys()].sort((a, b) => table.imports[a]![1] - table.imports[b]![1])) {
    const [unchanged, start, end] = table.imports[index]!;
    const approved = host.get(index);
    const name = approved ? reference(approved) : unchanged;
    const literal = approved ? JSON.stringify(name) : source.slice(start, end);
    text += source.slice(copied, start) + literal;
    copied = end;
    imports[index] = [name, text.length - literal.length, text.length];
  }
  text += source.slice(copied);
  rememberTable(artifactHash(text), { imports, wellFormed: true });
  return text;
}

/** Publish enumerated, already-built files. Source files are never imported or overwritten. */
export async function publishPluginArtifact(input: PublishPluginArtifact): Promise<PluginArtifact> {
  const plugin = structuredClone(validatePluginManifest(input.plugin));
  const paths = [...input.files].sort();
  if (new Set(paths).size !== paths.length) throw new Error("Duplicate artifact files");
  for (const path of paths) validPath(path);
  const sharedModules = structuredClone([...input.sharedModules ?? []]).sort((a, b) => a.specifier.localeCompare(b.specifier));
  await verifyShared(sharedModules);
  const files = new Map<string, Buffer>();
  for (const path of paths) files.set(path, await regularFile(input.sourceRoot, path));
  for (const entry of [...plugin.behaviors, ...plugin.codecs]) {
    if (!entry.module.startsWith("./") || !/\.(mjs|js)$/.test(entry.module) || !files.has(entry.module.slice(2))) throw new Error(`Missing or unsupported ESM artifact entry: ${entry.module}`);
  }
  for (const [path, bytes] of files) {
    if (isModule(path)) files.set(path, Buffer.from(retarget(await checkModule(path, bytes, artifactHash(bytes), new Set(paths), sharedModules, input.moduleImports), module => module.url)));
    else if (!path.startsWith("context/") && !path.startsWith("source/context/") && path.endsWith(".node")) throw new Error(`Native artifact dependency unsupported: ${path}`);
  }
  // Explicit module type prevents a relocated .js file from inheriting ambient package semantics.
  if (files.has("package.json")) {
    const pkg = JSON.parse(files.get("package.json")!.toString("utf8"));
    if (pkg.type !== "module" || pkg.imports || pkg.exports || pkg.dependencies) throw new Error("Artifact package.json must describe self-contained ESM files");
  } else files.set("package.json", Buffer.from('{"type":"module"}\n'));
  const manifest: PluginArtifactManifest = { schemaVersion: 1, plugin, files: [...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, bytes]) => ({ path, integrity: artifactHash(bytes) })), sharedModules };
  const artifactId = identity(manifest);
  await mkdir(input.artifactRoot, { recursive: true });
  const staging = await mkdtemp(join(input.artifactRoot, ".prepare-"));
  const root = join(input.artifactRoot, artifactId);
  try {
    for (const [path, bytes] of files) { await mkdir(dirname(join(staging, path)), { recursive: true }); await writeFile(join(staging, path), bytes, { flag: "wx" }); }
    await writeFile(join(staging, manifestFile), canonical(manifest), { flag: "wx" });
    try {
      await lstat(root);
      return await verifyPluginArtifact({ artifactId, root, manifest });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    try { await rename(staging, root); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows reports a competing publication as EPERM. Only reuse a real
      // directory and verify its contents below, just like EEXIST on POSIX.
      if (process.platform === "win32" && code === "EPERM") {
        if (!await lstat(root).then(info => info.isDirectory(), () => false)) throw error;
      } else if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
    }
    return await verifyPluginArtifact({ artifactId, root, manifest });
  } finally { await rm(staging, { recursive: true, force: true }); }
}

/** Verify disk bytes on every admission, including reuse of a previously published artifact. */
export async function verifyPluginArtifact(reference: PluginArtifact): Promise<PluginArtifact> {
  return verifyArtifact(reference, true);
}

async function verifyArtifact(reference: PluginArtifact, sharedContents: boolean): Promise<PluginArtifact> {
  const disk = JSON.parse(await readFile(join(reference.root, manifestFile), "utf8")) as PluginArtifactManifest;
  if (disk.schemaVersion !== 1 || identity(disk) !== reference.artifactId || identity(reference.manifest) !== reference.artifactId) throw new Error("Artifact manifest integrity mismatch");
  validatePluginManifest(disk.plugin);
  await verifyShared(disk.sharedModules, sharedContents);
  const expected = new Set(disk.files.map(file => file.path));
  if (expected.size !== disk.files.length) throw new Error("Duplicate artifact files");
  const walk = async (directory: string, prefix = ""): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Artifact symlink is forbidden: ${path}`);
      if (entry.isDirectory()) await walk(join(directory, entry.name), path + "/");
      else if (path !== manifestFile && !expected.has(path)) throw new Error(`Unexpected artifact file: ${path}`);
    }
  };
  await walk(reference.root);
  for (const file of disk.files) {
    const bytes = await regularFile(reference.root, file.path);
    if (artifactHash(bytes) !== file.integrity) throw new Error(`Artifact integrity mismatch: ${file.path}`);
    if (isModule(file.path)) await checkModule(file.path, bytes, file.integrity, expected, disk.sharedModules);
  }
  return Object.freeze({ artifactId: reference.artifactId, root: reference.root, manifest: disk });
}

/** Import only a public entry within an already verified artifact. */
export async function importArtifactModule(artifact: PluginArtifact, specifier: string): Promise<unknown> {
  if (!specifier.startsWith("./") || !/\.(mjs|js)$/.test(specifier) || !artifact.manifest.files.some(file => file.path === specifier.slice(2))) throw new Error(`Unlisted or unsupported artifact module: ${specifier}`);
  validPath(specifier.slice(2));
  return import(pathToFileURL(join(artifact.root, specifier.slice(2))).href);
}

/** 外来产物先验文件，再由本 Host 重新发布；源 Host 的路径不参与加载。 */
export async function relocatePluginArtifact(source: PluginArtifact, target: { readonly artifactRoot: string; readonly sharedModules: readonly SharedArtifactModule[] }): Promise<PluginArtifact> {
  const verified = await verifyArtifact(source, false);
  const shared = verified.manifest.sharedModules.map(module => {
    const found = target.sharedModules.find(item => item.specifier === module.specifier);
    if (!found) throw new Error(`插件 ${verified.manifest.plugin.pluginId} 无法重新定位：目标 Host 缺少模块 ${module.specifier}`);
    return found;
  });
  await mkdir(target.artifactRoot, { recursive: true });
  const staging = await mkdtemp(join(target.artifactRoot, ".relocate-"));
  try {
    const paths = new Set(verified.manifest.files.map(file => file.path));
    for (const file of verified.manifest.files) {
      const bytes = await regularFile(verified.root, file.path);
      if (artifactHash(bytes) !== file.integrity) throw new Error(`Artifact integrity mismatch: ${file.path}`);
      const content = isModule(file.path) ? retarget(await checkModule(file.path, bytes, file.integrity, paths, verified.manifest.sharedModules), module => module.specifier) : bytes;
      await mkdir(dirname(join(staging, file.path)), { recursive: true });
      await writeFile(join(staging, file.path), content);
    }
    return await publishPluginArtifact({ sourceRoot: staging, artifactRoot: target.artifactRoot, plugin: verified.manifest.plugin, files: [...paths], sharedModules: shared });
  } finally { await rm(staging, { recursive: true, force: true }); }
}
