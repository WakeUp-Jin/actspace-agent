// 生成共享模块名单：packages/core/runtime/src/harness/shared-modules.generated.ts。
// 插件副本（自写插件包里复制出来的内置插件）构建时，名单里的说明符不打进产物，运行时改指向 Host 进程里的那一份，
// 所以进程里这些包只有一份。名单的来源：插件目录（plugin-catalog.ts）里每一个插件条目的入口和事件编解码入口，
// 沿相对路径能到达的非测试源码里，所有值导入的裸说明符（`@actspace/*` 连同子路径、第三方包），不含 Node 内置模块。
// 每个说明符记下是哪个包引入的：解析第三方包要从那个包的目录出发。
// 用法：`node scripts/generate-shared-modules.mjs` 重写文件；`--check` 只比较，不一致时退出码 1。
import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageOf, packageTable, resolvePackageSource } from "./check-plugin-identity.mjs";

const ts = createRequire(new URL("../packages/util/shared/package.json", import.meta.url))("typescript");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OUTPUT_FILE = "packages/core/runtime/src/harness/shared-modules.generated.ts";
const CATALOG_FILE = "packages/core/runtime/src/plugin-catalog.ts";
const TEST_FILE = /\.(test|spec)\.tsx?$|(^|\/)(test|tests|__tests__|fixtures|testing)\//;

/**
 * 不从插件入口出发也要放进名单的包，每条写明原因。
 * `@actspace/plugin-sdk`：自写插件只通过它取用 Host 的能力，没有内置插件引它，所以单独列出。
 * agent-host 的 tasks 方法由独立的协议装配入口加载，检查完整插件副本时也需要它的引用校验。
 * 同一装配入口的调用结算读取统计投影，插件副本与 Host 共用投影实现。
 */
export const EXTRA_SPECIFIERS = [
  { specifier: "@actspace/plugin-sdk", from: "@actspace/runtime" },
  { specifier: "@actspace/shared/composer-reference-validation", from: "@actspace/agent-host" },
  { specifier: "@actspace/stats-read-model", from: "@actspace/agent-host" },
];

/** 一个裸说明符的包名：`@scope/name/sub` → `@scope/name`，`name/sub` → `name`。 */
function bareName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** 一个源码文件里值导入的说明符（静态导入、`export … from`、字面量的动态 `import()`）。 */
export function valueSpecifiers(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = clause?.isTypeOnly || (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((element) => element.isTypeOnly));
      if (!typeOnly) found.push(node.moduleSpecifier.text);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) found.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) found.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** 插件目录里每个条目的入口和事件编解码入口（只读文本，不导入运行时包）。 */
export function catalogEntrySpecifiers(root = repoRoot) {
  const text = fs.readFileSync(path.join(root, CATALOG_FILE), "utf8");
  const specifiers = new Set();
  for (const match of text.matchAll(/\b(?:module|codec):\s*"(@actspace\/[^"]+)"/g)) specifiers.add(match[1]);
  return [...specifiers].sort();
}

/** 返回 [{ specifier, from }]，按说明符排序；from 是最先（按包名排序）引入它的包。 */
export function collectSharedModules(root = repoRoot) {
  const table = packageTable(root);
  const exists = (file) => fs.existsSync(path.join(root, file));
  const owners = new Map();
  const note = (specifier, from) => {
    const current = owners.get(specifier);
    if (current === undefined || from.localeCompare(current) < 0) owners.set(specifier, from);
  };
  for (const entry of catalogEntrySpecifiers(root)) {
    const start = resolvePackageSource(entry, table, exists);
    if (!start) throw new Error(`${CATALOG_FILE}: ${entry} does not resolve to a source file`);
    const owner = packageOf(entry);
    const queue = [start];
    const seen = new Set();
    while (queue.length > 0) {
      const file = queue.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of valueSpecifiers(file, fs.readFileSync(path.join(root, file), "utf8"))) {
        if (specifier.startsWith(".")) {
          const base = path.posix.join(path.posix.dirname(file), specifier).replace(/\.js$/, "");
          const next = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(exists);
          if (!next) throw new Error(`${file}: cannot resolve ${specifier}`);
          if (!TEST_FILE.test(next)) queue.push(next);
          continue;
        }
        if (specifier.startsWith("node:") || isBuiltin(specifier)) continue;
        // 包自己引自己（例如入口引 `@actspace/x/manifest`）：副本里这部分已经打进产物，不算共享。
        if (bareName(specifier) === owner) continue;
        note(specifier, owner);
      }
    }
  }
  for (const extra of EXTRA_SPECIFIERS) note(extra.specifier, extra.from);
  return [...owners].map(([specifier, from]) => ({ specifier, from })).sort((a, b) => a.specifier.localeCompare(b.specifier));
}

export function render(modules) {
  const lines = [
    "// 由 scripts/generate-shared-modules.mjs 生成，不要手改。`pnpm check:packages` 会检查它是不是最新的。",
    "// 插件副本构建时，这些说明符不打进产物，运行时指向 Host 进程里的那一份。`from` 是引入它的包，解析第三方包时从那里出发。",
    "",
    "export const SHARED_MODULES = [",
    ...modules.map((item) => `  { specifier: ${JSON.stringify(item.specifier)}, from: ${JSON.stringify(item.from)} },`),
    "] as const satisfies readonly { readonly specifier: string; readonly from: string }[];",
    "",
    "export const SHARED_MODULE_SPECIFIERS: readonly string[] = SHARED_MODULES.map(item => item.specifier);",
    "",
  ];
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = render(collectSharedModules());
  const target = path.join(repoRoot, OUTPUT_FILE);
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
    if (current !== output) {
      console.error(`${OUTPUT_FILE} 不是最新的。运行 node scripts/generate-shared-modules.mjs 重新生成。`);
      process.exit(1);
    }
    console.log("shared modules list is up to date");
  } else {
    fs.writeFileSync(target, output);
    console.log(`wrote ${OUTPUT_FILE}`);
  }
}
