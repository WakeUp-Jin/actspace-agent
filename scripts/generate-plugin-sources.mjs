// 生成内置插件的源码副本，随应用发布（设计 13 的 6.3）。运行时包构建的最后一步调用它，输出到 packages/core/runtime/dist/：
// - plugin-sources/<条目 id>/：插件目录（plugin-catalog.ts）里每个条目，从入口（和事件编解码入口）沿相对路径能到达的源码，
//   包括只在类型里用到的文件；再加上这些文件用 `new URL("./…", import.meta.url)` 读的非代码文件（例如英语学习的提示词）。
//   目录里的相对路径和包里一样（`src/plugin.ts` 等）。每个目录一份 source.json：{ pluginId, version, packageName, entry, codec?, files, hash }。
// - package-sources/<包名>/：共享模块名单里每个内部包的 package.json 和非测试的 src/，供 Agent 阅读，也供把内部包放进插件包时使用。
// Host 复制内置插件时（T2.4）从 plugin-sources 原样复制。目录名用插件目录的条目 id，和 patch.yml 里 `replace` 的 target 一致。
// 用法：`node scripts/generate-plugin-sources.mjs`（在运行时包 build 之后，要用 dist/plugin-catalog.js）。
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageOf, packageTable, resolvePackageSource } from "./check-plugin-identity.mjs";
import { collectSharedModules } from "./generate-shared-modules.mjs";

const ts = createRequire(new URL("../packages/util/shared/package.json", import.meta.url))("typescript");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUNTIME_DIST = "packages/core/runtime/dist";
export const PLUGIN_SOURCES_DIR = "plugin-sources";
export const PACKAGE_SOURCES_DIR = "package-sources";
const TEST_SOURCE = /\.(test|spec)\.tsx?$/;
const TEST_PATH = /\.(test|spec)\.tsx?$|(^|\/)(test|tests|__tests__|fixtures)\//;

/** 一个源码文件引用的所有模块说明符（含只用于类型的导入、`import("…")` 类型）和它读的相对资源文件。 */
export function fileReferences(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const modules = [];
  const assets = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) modules.push(node.moduleSpecifier.text);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteral(node.moduleReference.expression)) modules.push(node.moduleReference.expression.text);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) modules.push(node.argument.literal.text);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) modules.push(node.arguments[0].text);
    else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" && node.arguments?.length === 2) {
      const [target, base] = node.arguments;
      const isMetaUrl = ts.isPropertyAccessExpression(base) && base.name.text === "url" && ts.isMetaProperty(base.expression);
      if (isMetaUrl && ts.isStringLiteralLike(target) && target.text.startsWith(".") && !target.text.endsWith("/")) assets.push(target.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { modules, assets };
}

/** 从入口文件出发收集一个插件的全部文件（相对仓库根），按路径排序。相对导入解析不了、或到达测试文件，直接报错。 */
export function reachableFiles(starts, root = repoRoot) {
  const exists = (file) => fs.existsSync(path.join(root, file));
  const seen = new Set();
  const queue = [...starts];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    if (TEST_SOURCE.test(file)) throw new Error(`${file}: a plugin entry reaches a test file`);
    const { modules, assets } = fileReferences(file, fs.readFileSync(path.join(root, file), "utf8"));
    for (const specifier of modules) {
      if (!specifier.startsWith(".")) continue;
      const base = path.posix.join(path.posix.dirname(file), specifier).replace(/\.js$/, "");
      const next = [`${base}.ts`, `${base}.tsx`, `${base}.d.ts`, `${base}/index.ts`].find(exists);
      if (!next) throw new Error(`${file}: cannot resolve ${specifier}`);
      queue.push(next);
    }
    for (const asset of assets) {
      const target = path.posix.join(path.posix.dirname(file), asset);
      // `new URL("./worker.js", import.meta.url)` 指向另一个模块：按源码收集。
      const moduleSource = /\.m?js$/.test(target) ? [target.replace(/\.m?js$/, ".ts"), target.replace(/\.m?js$/, ".tsx")].find(exists) : undefined;
      if (moduleSource) queue.push(moduleSource);
      // 源码树里不存在的（例如构建产物目录 `../default-harness`）不是源码的一部分，跳过。
      else if (exists(target) && fs.statSync(path.join(root, target)).isFile()) seen.add(target);
    }
  }
  return [...seen].sort();
}

/** 一组文件的摘要：按路径排序，路径和内容依次计入。 */
export function hashFiles(dir, files) {
  const hash = createHash("sha256");
  for (const file of [...files].sort()) {
    hash.update(file).update("\0").update(fs.readFileSync(path.join(dir, file))).update("\0");
  }
  return `sha256-${hash.digest("hex")}`;
}

function copyInto(root, from, toDir, relative) {
  const target = path.join(toDir, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, from), target);
}

/** 写出一个插件的副本目录，返回它的 source.json 内容。 */
export function writePluginSource({ entry, table, outDir, root = repoRoot }) {
  const exists = (file) => fs.existsSync(path.join(root, file));
  const packageName = packageOf(entry.module);
  const pkg = table.get(packageName);
  if (!pkg) throw new Error(`${entry.id}: package ${packageName} is not in the workspace`);
  const resolve = (specifier) => {
    const file = resolvePackageSource(specifier, table, exists);
    if (!file) throw new Error(`${entry.id}: ${specifier} does not resolve to a source file`);
    return file;
  };
  const entryFile = resolve(entry.module);
  const codecFile = entry.codec ? resolve(entry.codec) : undefined;
  const repoFiles = reachableFiles(codecFile ? [entryFile, codecFile] : [entryFile], root);
  const dir = path.join(outDir, entry.id);
  const local = (file) => {
    if (!file.startsWith(`${pkg.dir}/`)) throw new Error(`${entry.id}: ${file} is outside package ${packageName}`);
    return file.slice(pkg.dir.length + 1);
  };
  const files = repoFiles.map(local);
  for (const [index, file] of repoFiles.entries()) copyInto(root, file, dir, files[index]);
  const source = {
    pluginId: entry.manifest.pluginId,
    version: entry.manifest.version,
    packageName,
    entry: local(entryFile),
    ...(codecFile ? { codec: local(codecFile) } : {}),
    files,
    hash: hashFiles(dir, files),
  };
  fs.writeFileSync(path.join(dir, "source.json"), `${JSON.stringify(source, null, 2)}\n`);
  return source;
}

/** 共享模块名单里的内部包名（去掉子路径），按名字排序。 */
export function sharedInternalPackages(root = repoRoot) {
  return [...new Set(collectSharedModules(root).map((item) => packageOf(item.specifier)).filter((name) => name?.startsWith("@actspace/")))].sort();
}

/** 写出一个内部包的 package.json 和非测试的 src/，返回复制的文件（相对包目录）。 */
export function writePackageSource({ packageName, table, outDir, root = repoRoot }) {
  const pkg = table.get(packageName);
  if (!pkg) throw new Error(`${packageName} is not in the workspace`);
  const files = ["package.json"];
  const walk = (relative) => {
    for (const item of fs.readdirSync(path.join(root, pkg.dir, relative), { withFileTypes: true })) {
      const child = path.posix.join(relative, item.name);
      if (TEST_PATH.test(child)) continue;
      if (item.isDirectory()) walk(child);
      else if (item.isFile()) files.push(child);
    }
  };
  if (fs.existsSync(path.join(root, pkg.dir, "src"))) walk("src");
  const dir = path.join(outDir, ...packageName.split("/"));
  for (const file of files) copyInto(root, `${pkg.dir}/${file}`, dir, file);
  return files.sort();
}

async function loadCatalog(root) {
  const file = path.join(root, RUNTIME_DIST, "plugin-catalog.js");
  if (!fs.existsSync(file)) throw new Error(`${path.relative(root, file)} is missing; build @actspace/runtime first`);
  return (await import(pathToFileURL(file).href)).PLUGIN_CATALOG;
}

/** 生成两个目录。`outDir` 默认是运行时包的 dist；会先删掉旧的两个目录。 */
export async function generatePluginSources({ root = repoRoot, outDir = path.join(root, RUNTIME_DIST), catalog } = {}) {
  const entries = catalog ?? await loadCatalog(root);
  const table = packageTable(root);
  const pluginDir = path.join(outDir, PLUGIN_SOURCES_DIR);
  const packageDir = path.join(outDir, PACKAGE_SOURCES_DIR);
  fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.rmSync(packageDir, { recursive: true, force: true });
  const plugins = entries.map((entry) => ({ id: entry.id, ...writePluginSource({ entry, table, outDir: pluginDir, root }) }));
  const packages = sharedInternalPackages(root).map((packageName) => ({ packageName, files: writePackageSource({ packageName, table, outDir: packageDir, root }) }));
  return { plugins, packages };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { plugins, packages } = await generatePluginSources();
  const fileCount = plugins.reduce((sum, item) => sum + item.files.length, 0);
  console.log(`wrote ${plugins.length} plugin sources (${fileCount} files) and ${packages.length} package sources to ${RUNTIME_DIST}`);
}
