// 生成插件类型检查用的声明目录 packages/core/runtime/dist/plugin-types/，随应用发布（设计 13 的 6.3，T0.7 探针 C 的做法）。
// 运行时包构建时在 generate-plugin-sources.mjs 之后调用。内容：
// - node_modules/<包名>/：共享模块名单里每个内部包 dist/ 下的全部声明（不含测试）和 package.json；
//   再加上这些声明和全部内置插件源码类型检查时用到的其它声明（@deepseek-ai/cordis、@types/node、undici-types 等），按包结构放。
// - lib/：TypeScript 标准库（es2022 一链）。检查时把编译器的默认库位置指向这里。
// - tsconfig.json：编译设置。`paths` 给每个包的每个导出子路径写一条（`paths` 不读 package.json 的 exports），
//   `typeRoots` 只指向这里的 @types。用法：`ts.parseJsonConfigFileContent(json, ts.sys, <本目录>)` 得到设置，
//   再让编译器宿主的 `getDefaultLibLocation` 返回 `<本目录>/lib`。
// 用法：`node scripts/generate-plugin-types.mjs`（在运行时包 build 和 generate-plugin-sources.mjs 之后）。
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageTable } from "./check-plugin-identity.mjs";
import { PLUGIN_SOURCES_DIR, RUNTIME_DIST, sharedInternalPackages } from "./generate-plugin-sources.mjs";

const ts = createRequire(new URL("../packages/util/shared/package.json", import.meta.url))("typescript");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PLUGIN_TYPES_DIR = "plugin-types";
const isTestPath = (path) => /(^|\/)(test|tests|__tests__|fixtures)\//.test(path) || /\.(test|spec)\.d\.ts$/.test(path);

/** 插件源码类型检查用的编译设置（和 tsconfig.package.json 一致）。tsconfig.json 里写的就是这些。 */
export const PLUGIN_COMPILER_OPTIONS = Object.freeze({
  target: "ES2022",
  module: "NodeNext",
  moduleResolution: "NodeNext",
  lib: ["es2022"],
  types: ["node"],
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  esModuleInterop: false,
  forceConsistentCasingInFileNames: true,
});

function listDeclarations(dir) {
  const out = [];
  const walk = (relative) => {
    const absolute = path.join(dir, relative);
    if (!fs.existsSync(absolute)) return;
    for (const item of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = path.posix.join(relative, item.name);
      if (isTestPath(child)) continue;
      if (item.isDirectory()) walk(child);
      else if (/\.d\.(m|c)?ts$/.test(item.name)) out.push(child);
    }
  };
  walk("dist");
  return out;
}

/** 内置插件源码副本在仓库里的原文件（读 plugin-sources/<id>/source.json）。 */
function pluginRepoFiles(pluginSourcesDir, table, root) {
  const files = [];
  for (const id of fs.readdirSync(pluginSourcesDir)) {
    const source = JSON.parse(fs.readFileSync(path.join(pluginSourcesDir, id, "source.json"), "utf8"));
    const pkg = table.get(source.packageName);
    if (!pkg) throw new Error(`${id}: package ${source.packageName} is not in the workspace`);
    for (const file of source.files) if (/\.tsx?$/.test(file)) files.push(path.join(root, pkg.dir, file));
  }
  return files;
}

/** 一个声明文件在输出目录里的位置；`roots` 记下每个包的源目录，之后复制 package.json。 */
function destinationOf(fileName, { root, table, roots }) {
  const packagesPrefix = `${path.join(root, "packages")}${path.sep}`;
  const marker = `${path.sep}node_modules${path.sep}`;
  const index = fileName.lastIndexOf(marker);
  if (index >= 0) {
    const tail = fileName.slice(index + marker.length).split(path.sep);
    const name = tail[0].startsWith("@") ? `${tail[0]}/${tail[1]}` : tail[0];
    const rest = tail.slice(name.split("/").length).join("/");
    if (name === "typescript") return path.posix.join("lib", path.posix.basename(rest));
    roots.set(name, fileName.slice(0, index + marker.length) + name);
    return path.posix.join("node_modules", name, rest);
  }
  if (fileName.startsWith(packagesPrefix)) {
    const [group, dir, ...rest] = fileName.slice(packagesPrefix.length).split(path.sep);
    const pkgDir = `packages/${group}/${dir}`;
    const name = [...table].find(([, value]) => value.dir === pkgDir)?.[0];
    if (!name) throw new Error(`${fileName}: not inside a workspace package`);
    if (!/\.d\.(m|c)?ts$/.test(fileName)) throw new Error(`${fileName}: plugin type check reached a source file of ${name}; it should resolve to dist declarations (is the package built?)`);
    roots.set(name, path.join(root, pkgDir));
    return path.posix.join("node_modules", name, ...rest);
  }
  throw new Error(`${fileName}: cannot place this declaration in ${PLUGIN_TYPES_DIR}`);
}

/**
 * package.json 里一个导出目标对应的声明文件：优先 `types` 条件；没有时取 `import`/`default` 等的 JS 地址，
 * 按编译器的做法换成同名声明（`.js` → `.d.ts`，`.mjs` → `.d.mts`，`.cjs` → `.d.cts`）。
 */
export function typesTarget(target) {
  if (typeof target === "string") {
    if (/\.d\.(m|c)?ts$/.test(target)) return target;
    if (/\.(m|c)?js$/.test(target)) return target.replace(/\.(m|c)?js$/, (_, kind = "") => `.d.${kind}ts`);
    return undefined;
  }
  if (!target || typeof target !== "object" || Array.isArray(target)) return undefined;
  for (const key of ["types", "import", "node", "default", "require"]) {
    const nested = typesTarget(target[key]);
    if (nested) return nested;
  }
  return undefined;
}

/** 输出目录里每个包的每个导出子路径 → `./node_modules/…/x.d.ts`。要写全扩展名：NodeNext 的 ESM 模式下，`paths` 的目标不会自动补扩展名。 */
export function pathsFor(outDir) {
  const paths = {};
  const modules = path.join(outDir, "node_modules");
  const names = [];
  for (const scopeOrName of fs.readdirSync(modules)) {
    if (scopeOrName.startsWith("@")) for (const name of fs.readdirSync(path.join(modules, scopeOrName))) names.push(`${scopeOrName}/${name}`);
    else names.push(scopeOrName);
  }
  for (const name of names.sort()) {
    if (name === "@types/node") continue;
    // 副本位于独立工作树，不能靠向上查找 node_modules/@types 解析 ws 等裸导入。
    const moduleName = name.startsWith("@types/") ? name.slice(7).replace(/^(.+)__/, "@$1/") : name;
    const manifestFile = path.join(modules, name, "package.json");
    if (!fs.existsSync(manifestFile)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    const add = (subpath, target) => {
      if (!target) return;
      const key = subpath === "." ? moduleName : `${moduleName}/${subpath.slice(2)}`;
      let file = path.posix.join("node_modules", name, target.replace(/^\.\//, ""));
      // A `types` that names a directory (e.g. "./types") means its index.d.ts; NodeNext does not resolve a directory through `paths`.
      if (!file.includes("*") && fs.existsSync(path.join(outDir, file)) && fs.statSync(path.join(outDir, file)).isDirectory()) file = path.posix.join(file, "index.d.ts");
      if (!file.includes("*") && !fs.existsSync(path.join(outDir, file))) return;
      paths[key] = [`./${file}`];
    };
    const exportsField = manifest.exports;
    if (exportsField && typeof exportsField === "object" && Object.keys(exportsField).some((key) => key.startsWith("."))) {
      for (const [subpath, target] of Object.entries(exportsField)) add(subpath, typesTarget(target));
    } else {
      add(".", typesTarget(exportsField) ?? manifest.types ?? manifest.typings ?? typesTarget(manifest.main));
    }
  }
  return paths;
}

/** 生成 plugin-types/。返回 { files, bytes, packages }。 */
export function generatePluginTypes({ root = repoRoot, outDir = path.join(root, RUNTIME_DIST), pluginSourcesDir = path.join(outDir, PLUGIN_SOURCES_DIR) } = {}) {
  const table = packageTable(root);
  const target = path.join(outDir, PLUGIN_TYPES_DIR);
  fs.rmSync(target, { recursive: true, force: true });

  const rootNames = [...pluginRepoFiles(pluginSourcesDir, table, root)];
  for (const name of sharedInternalPackages(root)) {
    const pkgDir = path.join(root, table.get(name).dir);
    const declarations = listDeclarations(pkgDir);
    if (declarations.length === 0) throw new Error(`${name} has no declarations under dist/; build it first`);
    for (const file of declarations) rootNames.push(path.join(pkgDir, file));
  }
  // 仓库根没有 @types/node；从运行时包（它的开发依赖里有）找到 @types 目录。
  const typesNode = createRequire(path.join(root, RUNTIME_DIST, "..", "package.json")).resolve("@types/node/package.json");
  const typeRoots = [path.dirname(path.dirname(typesNode))];
  const { options, errors } = ts.convertCompilerOptionsFromJson({ ...PLUGIN_COMPILER_OPTIONS, typeRoots }, root);
  if (errors.length > 0) throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, "\n"));
  const missingNode = () => new Error(`plugin type check did not load @types/node (typeRoots ${typeRoots.join(", ")})`);
  const program = ts.createProgram(rootNames, options);
  const pluginRoots = new Set(rootNames.filter((file) => !/\.d\.(m|c)?ts$/.test(file)));
  const roots = new Map();
  let bytes = 0;
  let files = 0;
  for (const sourceFile of program.getSourceFiles()) {
    const fileName = path.normalize(sourceFile.fileName);
    if (pluginRoots.has(fileName)) continue;
    const destination = path.join(target, destinationOf(fileName, { root, table, roots }));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(fileName, destination);
    bytes += fs.statSync(destination).size;
    files += 1;
  }
  if (!roots.has("@types/node")) throw missingNode();
  for (const [name, dir] of roots) {
    const destination = path.join(target, "node_modules", name, "package.json");
    fs.copyFileSync(path.join(dir, "package.json"), destination);
    bytes += fs.statSync(destination).size;
    files += 1;
  }
  const tsconfig = {
    compilerOptions: { ...PLUGIN_COMPILER_OPTIONS, typeRoots: ["./node_modules/@types"], paths: pathsFor(target) },
  };
  fs.writeFileSync(path.join(target, "tsconfig.json"), `${JSON.stringify(tsconfig, null, 2)}\n`);
  return { files, bytes, packages: [...roots.keys()].sort() };
}

/**
 * 用 plugin-types/ 对一组源码文件做类型检查，返回诊断。P2 的检查步骤照这个做法：读 tsconfig.json，默认库位置指向 lib/。
 */
export function checkWithPluginTypes(typesRoot, rootNames) {
  const config = ts.readConfigFile(path.join(typesRoot, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent({ compilerOptions: config.config.compilerOptions, files: [] }, ts.sys, typesRoot);
  const host = ts.createCompilerHost(parsed.options);
  const libDir = path.join(typesRoot, "lib");
  host.getDefaultLibLocation = () => libDir;
  host.getDefaultLibFileName = (options) => path.join(libDir, ts.getDefaultLibFileName(options));
  const program = ts.createProgram(rootNames, parsed.options, host);
  return { program, diagnostics: ts.getPreEmitDiagnostics(program) };
}

export function formatDiagnostic(diagnostic) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  if (!diagnostic.file || diagnostic.start === undefined) return message;
  const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${line + 1}:${character + 1} ${message}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { files, bytes, packages } = generatePluginTypes();
  console.log(`wrote ${RUNTIME_DIST}/${PLUGIN_TYPES_DIR}: ${files} files, ${(bytes / 1024 / 1024).toFixed(2)} MB, ${packages.length} packages`);
}
