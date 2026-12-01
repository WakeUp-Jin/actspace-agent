// 身份检查：每个内置插件都要能被"复制出来的自己"替换。副本打包了自己的一份代码，
// 所以凡是靠"同一个对象"才成立的写法，在原件和副本之间都对不上。扫描 packages/ 下的非测试源码，报告三种：
//   1. instanceof：`x instanceof C`，C 是从另一个 @actspace/* 包值导入的。副本里的错误类、服务类是另一份，
//      判断永远为假。改法：按形状判断（`isXxx(value)`，照 background-tasks 的 isBackgroundTaskError）。
//   2. symbol：模块顶层的 `Symbol("…")`（不是 `Symbol.for`），并且被导出，或者被用作共享状态的键
//      （`.project(KEY, …)`、`owner[KEY]`、`lifetime.use(KEY, …)`）。副本里是另一个符号，读不到原件写下的状态。改法：`Symbol.for("actspace.…")`。
//   3. module-state：模块顶层的 WeakMap、WeakSet、Map、Set 实例，并且别的包导入了它，
//      或者导入了读写它的函数。副本里是另一份集合，原件登记的东西副本查不到。改法：把状态挂到对象上，或者交给服务。
// 另外一条（T1.14）：
//   4. session-import：Harness 这边的包从会话的三个包（session-journal、session-persistence、session-projection）
//      值导入的名字，必须在 SESSION_VALUE_IMPORTS 里。这三个包是 Host 插件，Host 换成副本后，
//      Harness 直接导入的仍是内置那一份；只有不碰模块级状态的函数和常量可以这样用，其余走服务。
// 只看语法，不做类型推断。允许名单在 scripts/plugin-identity-baseline.json，每条写明原因；
// 名单里的条目没有再出现时也报错，免得空出来的名额被新的写法占用。
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ts = createRequire(new URL("../packages/util/shared/package.json", import.meta.url))("typescript");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage", "test", "tests", "__tests__", "fixtures", "testing"]);
const TEST_FILE = /\.(test|spec)\.tsx?$|(^|\/)testing\.ts$/;
export const BASELINE_FILE = "scripts/plugin-identity-baseline.json";

export const SESSION_PACKAGES = new Set(["@actspace/session-journal", "@actspace/session-persistence", "@actspace/session-projection"]);
/**
 * Harness 这边可以从会话三个包值导入的名字：没有模块级状态，用到的键都是 `Symbol.for`。
 * 每一项都在 packages/core/runtime/src/test/session-copy-safe.test.ts 里有测试：把包打包成两份，各调用一次，结果相同。
 * 新增一项时先在那里补测试。服务键（`*_SERVICE`、`*_PORT`、`*_PORT_ID`、`*_VIEW`）总是允许：它们只是 id 和类型。
 * `manifest` 是静态数据。
 */
export const SESSION_VALUE_IMPORTS = new Set([
  "manifest",
  // @actspace/session-journal
  "resolveSessionWorkspaceRoot", "isTrustedSurfaceView", "surfaceViewVersion", "createCompactionTransaction", "validateSessionEvents", "FORKED_SUBAGENT_PRESET_ID",
  // @actspace/session-persistence
  "settleOpenTurnWork",
  // @actspace/session-projection
  "projectPermissionMode", "applySessionGrantEvent",
]);
const SERVICE_KEY_NAME = /^[A-Z][A-Z0-9_]*_(SERVICE|PORT|PORT_ID|VIEW|SERVICE_ID)$/;

const COLLECTIONS = new Set(["WeakMap", "WeakSet", "Map", "Set"]);
const MUTATORS = new Set(["set", "add", "delete", "clear"]);
/**
 * 进程里只有一份的基础包：不是插件，不会被复制；Harness 构建把它们当外部引用，不打进产物
 * （packages/core/runtime/scripts/build-default-harness.mjs 的 external）。规则 1、3 不看它们。
 */
export const SINGLE_INSTANCE_PACKAGES = new Set(["@actspace/cordis-adapter", "@actspace/scope", "@actspace/shared"]);
/** Harness 构建里不打进产物的包：跟着依赖往下找 Harness 这边的文件时，到它们为止。 */
const HARNESS_EXTERNAL_PACKAGES = new Set([...SINGLE_INSTANCE_PACKAGES, ...SESSION_PACKAGES]);

/** 包名：从 @actspace/x 或 @actspace/x/sub 取出 @actspace/x。 */
export function packageOf(specifier) {
  const match = /^(@actspace\/[^/]+)/.exec(specifier);
  return match ? match[1] : undefined;
}

/** 一个文件里的值导入：本地名 → { pkg, imported }。`import type` 和 `type X` 不算。 */
function valueImports(source) {
  const map = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const pkg = packageOf(statement.moduleSpecifier.text);
    if (!pkg) continue;
    if (clause.name) map.set(clause.name.text, { pkg, imported: "default" });
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) map.set(bindings.name.text, { pkg, imported: "*" });
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue;
        map.set(element.name.text, { pkg, imported: (element.propertyName ?? element.name).text });
      }
    }
  }
  return map;
}

function lineOf(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function isExported(statement) {
  return statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

/** 名字在 `export { … }` 里出现过（含改名导出），返回导出后的名字。 */
function exportedNames(source) {
  const names = new Map();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) names.set((element.propertyName ?? element.name).text, element.name.text);
    }
  }
  return names;
}

/** 顶层声明的名字（函数、类、变量）→ 声明节点，以及是否导出、导出名。 */
function topLevelDeclarations(source) {
  const exportsByName = exportedNames(source);
  const result = [];
  for (const statement of source.statements) {
    const exported = isExported(statement);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      const name = statement.name.text;
      result.push({ name, node: statement, exportedAs: exported ? name : exportsByName.get(name) });
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const name = declaration.name.text;
        result.push({ name, node: declaration, exportedAs: exported ? name : exportsByName.get(name) });
      }
    }
  }
  return result;
}

function identifiersIn(node) {
  const names = new Set();
  const visit = (child) => {
    if (ts.isIdentifier(child)) names.add(child.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return names;
}

/** `new WeakMap()`、`new Map<…>(…)` 等，返回集合名。 */
function collectionKind(initializer) {
  if (initializer && ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression) && COLLECTIONS.has(initializer.expression.text)) return initializer.expression.text;
  return undefined;
}

function symbolCall(initializer) {
  return initializer && ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression) && initializer.expression.text === "Symbol";
}

/** 文件里被改动过的名字：`x.set(…)`、`x.add(…)`、`x.delete(…)`、`x.clear()`。 */
function mutatedNames(source) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && MUTATORS.has(node.expression.name.text)) names.add(node.expression.expression.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** 会话对象、投影和 Host 生命周期槽位的共享状态键。 */
function projectionKeys(source) {
  const keys = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["project", "use"].includes(node.expression.name.text)) {
      const first = node.arguments[0];
      if (first && ts.isIdentifier(first)) keys.add(first.text);
    }
    if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isIdentifier(node.argumentExpression)) keys.add(node.argumentExpression.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return keys;
}

/**
 * 逐个文件分析。`files`：{ file, pkg, text }[]，file 是相对仓库根的路径，pkg 是所在包名。
 * `harnessFiles`：Harness 这边的文件（规则 4 只看它们）。返回 { rule, file, line, name, message }[]。
 */
export function analyze(files, { harnessFiles = new Set() } = {}) {
  const findings = [];
  const parsed = files.map((entry) => ({ ...entry, source: ts.createSourceFile(entry.file, entry.text, ts.ScriptTarget.Latest, true, entry.file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS) }));
  // 每个包被别的包值导入的名字。
  const importedFromPackage = new Map();
  for (const entry of parsed) {
    const imports = valueImports(entry.source);
    entry.imports = imports;
    for (const { pkg, imported } of imports.values()) {
      if (pkg === entry.pkg) continue;
      if (!importedFromPackage.has(pkg)) importedFromPackage.set(pkg, new Set());
      importedFromPackage.get(pkg).add(imported);
    }
  }

  for (const entry of parsed) {
    const { source, file, pkg, imports } = entry;
    // 1. instanceof
    const visit = (node) => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
        const right = node.right;
        const name = ts.isIdentifier(right) ? right.text : ts.isPropertyAccessExpression(right) && ts.isIdentifier(right.expression) ? right.expression.text : undefined;
        const origin = name === undefined ? undefined : imports.get(name);
        if (origin && origin.pkg !== pkg && !SINGLE_INSTANCE_PACKAGES.has(origin.pkg)) {
          const shown = ts.isIdentifier(right) ? right.text : right.getText(source);
          findings.push({ rule: "instanceof", file, line: lineOf(source, node), name: shown, message: `instanceof ${shown}：${shown} 来自 ${origin.pkg}，插件副本里是另一份类，判断会失败。改成按形状判断（isXxx(value)）。` });
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["use", "project"].includes(node.expression.name.text) && symbolCall(node.arguments[0])) {
        findings.push({ rule: "symbol", file, line: lineOf(source, node), name: "Symbol", message: "共享状态的键不能用临时 Symbol(…)；副本会创建另一份状态。改成 Symbol.for(\"actspace.…\")。" });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);

    const declarations = topLevelDeclarations(source);
    const keys = projectionKeys(source);
    const mutated = mutatedNames(source);
    const imported = importedFromPackage.get(pkg) ?? new Set();
    for (const declaration of declarations) {
      if (!ts.isVariableDeclaration(declaration.node)) continue;
      const initializer = declaration.node.initializer;
      // 2. symbol
      if (symbolCall(initializer)) {
        const reasons = [];
        if (declaration.exportedAs) reasons.push("被导出");
        if (keys.has(declaration.name) && !SINGLE_INSTANCE_PACKAGES.has(pkg)) reasons.push("被用作共享状态的键");
        if (reasons.length > 0) {
          findings.push({ rule: "symbol", file, line: lineOf(source, declaration.node), name: declaration.name, message: `${declaration.name} = Symbol(…) ${reasons.join("，并且")}：插件副本里是另一个符号，读不到原件的状态。改成 Symbol.for("actspace.…")。` });
        }
      }
      // 3. module-state
      const kind = collectionKind(initializer);
      if (kind && mutated.has(declaration.name) && !SINGLE_INSTANCE_PACKAGES.has(pkg)) {
        // 读写这个集合的顶层声明，以及（同一文件内）间接用到它们的声明。
        const touching = new Set([declaration.name]);
        for (let changed = true; changed;) {
          changed = false;
          for (const other of declarations) {
            if (touching.has(other.name)) continue;
            const used = identifiersIn(other.node);
            if ([...touching].some((name) => used.has(name))) { touching.add(other.name); changed = true; }
          }
        }
        const reached = declarations.filter((other) => touching.has(other.name) && other.exportedAs && imported.has(other.exportedAs)).map((other) => other.exportedAs);
        if (reached.length > 0) {
          findings.push({ rule: "module-state", file, line: lineOf(source, declaration.node), name: declaration.name, message: `模块级的 ${kind} ${declaration.name}，别的包导入了读写它的 ${reached.sort().join("、")}：插件副本里是另一份集合，原件登记的内容副本查不到。` });
        }
      }
    }

    // 4. session-import
    if (harnessFiles.has(file) && !SESSION_PACKAGES.has(pkg)) {
      for (const [local, origin] of imports) {
        if (!SESSION_PACKAGES.has(origin.pkg)) continue;
        if (SERVICE_KEY_NAME.test(origin.imported) || SESSION_VALUE_IMPORTS.has(origin.imported)) continue;
        const declaration = source.statements.find((statement) => ts.isImportDeclaration(statement) && valueImports({ statements: [statement] }).has(local));
        findings.push({ rule: "session-import", file, line: declaration ? lineOf(source, declaration) : 1, name: origin.imported, message: `从 ${origin.pkg} 值导入了 ${origin.imported}：Host 换成副本后，这里拿到的仍是内置那一份。改成通过服务取；确实没有状态的函数，加上两份副本的测试后登记进 SESSION_VALUE_IMPORTS。` });
      }
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
}

/** 对照允许名单：名单里每条是 { rule, file, name, reason }。返回 { errors, stale }。 */
export function applyBaseline(findings, baseline) {
  const key = (item) => `${item.rule}\u0000${item.file}\u0000${item.name}`;
  const allowed = new Map(baseline.map((item) => [key(item), item]));
  const seen = new Set();
  const errors = [];
  for (const finding of findings) {
    if (allowed.has(key(finding))) seen.add(key(finding));
    else errors.push(finding);
  }
  const stale = baseline.filter((item) => !seen.has(key(item)));
  return { errors, stale };
}

function walk(dir, out) {
  for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (dirent.isDirectory()) { if (!SKIP_DIRS.has(dirent.name)) walk(path.join(dir, dirent.name), out); continue; }
    if (/\.tsx?$/.test(dirent.name) && !dirent.name.endsWith(".d.ts") && !TEST_FILE.test(dirent.name)) out.push(path.join(dir, dirent.name));
  }
}

/** packages/<组>/<包>/src 下的非测试源码。 */
export function collectFiles(root = repoRoot) {
  const files = [];
  const packagesDir = path.join(root, "packages");
  for (const group of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    for (const pkgDir of fs.readdirSync(path.join(packagesDir, group.name), { withFileTypes: true })) {
      const dir = path.join(packagesDir, group.name, pkgDir.name);
      const manifest = path.join(dir, "package.json");
      if (!pkgDir.isDirectory() || !fs.existsSync(manifest) || !fs.existsSync(path.join(dir, "src"))) continue;
      const pkg = JSON.parse(fs.readFileSync(manifest, "utf8")).name;
      const sources = [];
      walk(path.join(dir, "src"), sources);
      for (const file of sources) files.push({ file: path.relative(root, file).split(path.sep).join("/"), pkg, text: fs.readFileSync(file, "utf8") });
    }
  }
  return files;
}

/** 包名 → { dir, exports }，dir 相对仓库根。 */
export function packageTable(root = repoRoot) {
  const table = new Map();
  const packagesDir = path.join(root, "packages");
  for (const group of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    for (const pkgDir of fs.readdirSync(path.join(packagesDir, group.name), { withFileTypes: true })) {
      const manifest = path.join(packagesDir, group.name, pkgDir.name, "package.json");
      if (!pkgDir.isDirectory() || !fs.existsSync(manifest)) continue;
      const json = JSON.parse(fs.readFileSync(manifest, "utf8"));
      table.set(json.name, { dir: `packages/${group.name}/${pkgDir.name}`, exports: json.exports ?? {} });
    }
  }
  return table;
}

/** `@actspace/x/sub` → 源码文件（按 exports 的 import 地址，把 dist/…js 换成 src/…ts）。解析不了返回 undefined。 */
export function resolvePackageSource(specifier, table, exists) {
  const pkg = packageOf(specifier);
  const entry = pkg && table.get(pkg);
  if (!entry) return undefined;
  const subpath = specifier === pkg ? "." : `.${specifier.slice(pkg.length)}`;
  const target = entry.exports[subpath];
  const file = typeof target === "string" ? target : target?.import ?? target?.default;
  if (typeof file !== "string") return undefined;
  const base = path.posix.join(entry.dir, file.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ""));
  return [`${base}.ts`, `${base}.tsx`].find(exists);
}

/**
 * Harness 这边的文件：从插件目录里装载方式含 "harness" 的条目出发，沿相对路径和 @actspace/* 导入能到达的源码，
 * 也就是会被打进 Harness 产物的那些；外部引用的包（会话三个包和基础包）到此为止。只读文本，不导入运行时包。
 */
export function harnessFilesFromCatalog(files, root = repoRoot) {
  const text = fs.readFileSync(path.join(root, "packages/core/runtime/src/plugin-catalog.ts"), "utf8");
  const harnessLoaders = new Set();
  for (const match of text.matchAll(/^const (\w+)\s*=\s*\[([^\]]*)\]/gm)) if (/"harness"/.test(match[2])) harnessLoaders.add(match[1]);
  const byFile = new Map(files.map((entry) => [entry.file, entry]));
  const exists = (file) => byFile.has(file);
  const table = packageTable(root);
  const queue = [];
  for (const match of text.matchAll(/module:\s*"([^"]+)"[^}\n]*?loaders:\s*([\w]+|\[[^\]]*\])/g)) {
    if (!harnessLoaders.has(match[2]) && !/"harness"/.test(match[2])) continue;
    const file = resolvePackageSource(match[1], table, exists);
    if (file) queue.push(file);
  }
  const reached = new Set();
  while (queue.length > 0) {
    const file = queue.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    const source = ts.createSourceFile(file, byFile.get(file).text, ts.ScriptTarget.Latest, false);
    for (const statement of source.statements) {
      if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) continue;
      if (ts.isExportDeclaration(statement) && statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      let next;
      if (specifier.startsWith(".")) {
        const base = path.posix.join(path.posix.dirname(file), specifier).replace(/\.js$/, "");
        next = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(exists);
      } else if (packageOf(specifier) && !HARNESS_EXTERNAL_PACKAGES.has(packageOf(specifier))) {
        next = resolvePackageSource(specifier, table, exists);
      }
      if (next && !reached.has(next)) queue.push(next);
    }
  }
  return reached;
}

export function runCheck(root = repoRoot) {
  const baseline = JSON.parse(fs.readFileSync(path.join(root, BASELINE_FILE), "utf8"));
  const files = collectFiles(root);
  const findings = analyze(files, { harnessFiles: harnessFilesFromCatalog(files, root) });
  return { findings, ...applyBaseline(findings, baseline) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { findings, errors, stale } = runCheck();
  if (process.argv.includes("--all")) for (const item of findings) console.log(`${item.file}:${item.line} [${item.rule}] ${item.name}`);
  for (const item of errors) console.error(`${item.file}:${item.line} [${item.rule}] ${item.message}`);
  for (const item of stale) console.error(`${BASELINE_FILE}: 允许名单里的 [${item.rule}] ${item.file} ${item.name} 已经不再出现，请删掉这一条。`);
  if (errors.length > 0 || stale.length > 0) {
    console.error(`身份检查失败：${errors.length} 处新问题，${stale.length} 条过期的允许项。`);
    process.exit(1);
  }
  console.log(`身份检查通过：检查了 ${collectFiles().length} 个文件。`);
}
