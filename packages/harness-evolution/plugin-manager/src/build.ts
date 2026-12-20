import { readFile, mkdtemp, mkdir, writeFile, rm, copyFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import type ts from "typescript";
import { isLexicallyInside, relativePathInside } from "@actspace/shared";
import { artifactHash, publishPluginArtifact, type PluginArtifact, type PluginManifest, type SharedArtifactModule } from "@actspace/cordis-adapter";
import { bundleManifest, readBundleFolder, walk, type EditFailure } from "@actspace/harness-repo";

const NODE_PATH = { relative, isAbsolute, sep };
/**
 * TypeScript is 8.7 MB and takes about 0.3 s to load. Checking or building a bundle needs it and starting the Host
 * does not, so the first check or build loads it. `require` keeps `checkImports` synchronous.
 */
let loadedCompiler: typeof ts | undefined;
const compiler = (): typeof ts => loadedCompiler ??= createRequire(import.meta.url)("typescript") as typeof ts;
/** `./x` or `../x`: resolved inside the bundle. */
const RELATIVE_SPECIFIER = /^\.\.?\//;

// ── Bundle checks and build (design V1-02 §5, V1-03 §2.3/§2.5) ─────────────────────────────────────────

/** One source file of a bundle. `path` is what failures report (e.g. `bundles/weather/plugins/x/plugin.ts`). */
export type SourceFile = { path: string; text: string };

export type BuildResult = { ok: true; artifact: PluginArtifact; hostDigest: string } | { ok: false; failures: EditFailure[] };

const CODE_FILE = /\.(m?ts|m?js)$/;
const TS_FILE = /\.m?ts$/;
const DECLARATION_FILE = /\.d\.m?ts$/;
/** Type checking stops listing after this many diagnostics; the last failure says how many more there are. */
export const MAX_TYPE_FAILURES = 50;

/** Reads every file of a bundle folder as text. `prefix` is prepended to each path (e.g. `bundles/weather/`). */
export async function readBundleSources(bundleRoot: string, prefix = ""): Promise<SourceFile[]> {
  const files = (await walk(bundleRoot, bundleRoot)).filter((file) => !file.startsWith("context/") && CODE_FILE.test(file)).sort();
  return Promise.all(files.map(async (file) => ({ path: `${prefix}${file}`, text: await readFile(join(bundleRoot, ...file.split("/")), "utf8") })));
}

/** `import type …`, `import { type A, type B } …`, `export type … from`: erased by the build, so only the type check needs them. */
function isTypeOnlyDeclaration(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  const ts = compiler();
  if (ts.isExportDeclaration(node)) return node.isTypeOnly || (node.exportClause !== undefined && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every((element) => element.isTypeOnly));
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  return clause.name === undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((element) => element.isTypeOnly);
}

/**
 * Static import rules (design V1-02 §5): relative paths inside the bundle, `node:` built-ins and the
 * shared-module list. `require`, `eval` and `import()` with a computed argument are rejected. `root`
 * is the bundle prefix of the paths (e.g. `bundles/weather/`); a relative import may not resolve above it.
 * Type-only imports of packages are not limited to the list: the build erases them, and the type check reports
 * one that the published plugin types do not have.
 */
export function checkImports(files: readonly SourceFile[], allowed: readonly string[], root = ""): EditFailure[] {
  const ts = compiler();
  const allowedSet = new Set(allowed);
  const failures: EditFailure[] = [];
  for (const file of files) {
    if (!CODE_FILE.test(file.path)) continue;
    const ast = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, /\.m?js$/.test(file.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    const fail = (node: ts.Node, message: string, judgement: string, nextStep: string) => {
      const { line, character } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      failures.push({ stage: "check", file: file.path, line: line + 1, column: character + 1, message, judgement, nextStep });
    };
    const specifier = (literal: ts.StringLiteralLike, typeOnly = false) => {
      const name = literal.text;
      if (RELATIVE_SPECIFIER.test(name)) {
        const target = posix.normalize(posix.join(posix.dirname(file.path), name));
        if (!isLexicallyInside(posix, root || ".", target, { includeRoot: false })) fail(literal, `导入 "${name}" 指到了插件包外面（${target}）。`, "相对路径只能指向同一个插件包里的文件。", "把要用的文件放进这个插件包，或者改用共享模块名单里的包。");
        return;
      }
      if (typeOnly && !name.startsWith("node:") && !isBuiltin(name)) return;
      if (name.startsWith("node:")) {
        if (!isBuiltin(name)) fail(literal, `"${name}" 不是 Node 的内置模块。`, "node: 开头的导入只能是 Node 自带的模块。", "检查模块名的拼写，例如 node:fs、node:path。");
        return;
      }
      if (allowedSet.has(name)) return;
      if (isBuiltin(name)) { fail(literal, `导入 "${name}" 要写成 "node:${name}"。`, "Node 内置模块统一用 node: 前缀。", `把 "${name}" 改成 "node:${name}"。`); return; }
      fail(literal, `不能导入 "${name}"：它不在应用自带的共享模块名单里。`, "这一版不安装 npm 依赖，只能用相对路径、node: 内置模块和共享模块名单里的包。", "改用名单里的包（harness_inspect 给出名单），或者把需要的代码写进这个插件包。");
    };
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (ts.isStringLiteralLike(node.moduleSpecifier)) specifier(node.moduleSpecifier, isTypeOnlyDeclaration(node));
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        fail(node, "不能用 import … = require(…)。", "插件代码是 ES 模块，检查要在不运行代码的情况下看清所有依赖。", "改成 import … from \"…\"。");
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
        specifier(node.argument.literal, true);
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0];
          if (node.arguments.length !== 1 || !arg || !ts.isStringLiteralLike(arg)) fail(node, "import() 的参数必须是一个字符串字面量。", "运行时才拼出来的导入，检查时看不清依赖。", "改成 import(\"./固定路径.js\")，或者改成文件顶部的 import。");
          else specifier(arg);
        } else if (ts.isIdentifier(node.expression) && (node.expression.text === "require" || node.expression.text === "eval")) {
          fail(node, `不能调用 ${node.expression.text}(…)。`, node.expression.text === "require" ? "插件代码是 ES 模块，没有 require。" : "eval 会运行检查时看不到的代码。", node.expression.text === "require" ? "改成文件顶部的 import。" : "去掉 eval，直接写出要执行的代码。");
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return failures;
}

/**
 * Full type check of every `.ts` file in `bundleRoot` against the published plugin types
 * (`plugin-types/tsconfig.json`; scripts/generate-plugin-types.mjs `checkWithPluginTypes`). The
 * bundle's `package.json` must say `"type": "module"`. `prefix` is prepended to reported paths.
 */
export async function checkTypes(bundleRoot: string, typesRoot: string, prefix = ""): Promise<EditFailure[]> {
  const rootNames = (await walk(bundleRoot, bundleRoot)).filter((file) => !file.startsWith("context/") && TS_FILE.test(file)).map((file) => join(bundleRoot, ...file.split("/")));
  if (rootNames.length === 0) return [];
  const ts = compiler();
  const config = ts.readConfigFile(join(typesRoot, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error(`类型声明目录 ${typesRoot} 不可用：${ts.flattenDiagnosticMessageText(config.error.messageText, "\n")}`);
  const parsed = ts.parseJsonConfigFileContent({ compilerOptions: config.config.compilerOptions, files: [] }, ts.sys, typesRoot);
  const host = ts.createCompilerHost(parsed.options);
  const libDir = join(typesRoot, "lib");
  host.getDefaultLibLocation = () => libDir;
  host.getDefaultLibFileName = (options) => join(libDir, ts.getDefaultLibFileName(options));
  const program = ts.createProgram(rootNames, parsed.options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program).filter((item) => item.category === ts.DiagnosticCategory.Error);
  const failures = diagnostics.slice(0, MAX_TYPE_FAILURES).map((diagnostic) => diagnosticFailure(diagnostic, bundleRoot, prefix, "check"));
  if (diagnostics.length > MAX_TYPE_FAILURES) failures.push({ stage: "check", message: `还有 ${diagnostics.length - MAX_TYPE_FAILURES} 条类型错误没有列出。`, nextStep: "先改正上面列出的，再提交一次看剩下的。" });
  return failures;
}

/** Digest of the shared-module list a build used; a different digest means the app changed under the artifact. */
export function hostDigest(sharedModules: readonly SharedArtifactModule[]): string {
  return artifactHash(JSON.stringify([...sharedModules].map((item) => [item.specifier, item.integrity]).sort(([a], [b]) => String(a).localeCompare(String(b)))));
}

export type BuildBundleInput = {
  /** `bundles/<name>/` in a worktree (or a copy of an artifact's `source/`). */
  bundleRoot: string;
  /** The Host's full shared-module list; the artifact keeps only the ones the bundle imports. */
  sharedModules: readonly SharedArtifactModule[];
  artifactRoot: string;
  /** Prepended to paths in failures. Defaults to `bundles/<name>/`. */
  prefix?: string;
};

/** File describing how an artifact was built; sits at the artifact root next to `source/`. */
export const BUILD_INFO_FILE = "build.json";
export type BuildInfo = { schemaVersion: 1; bundle: string; version: string; hostDigest: string };

/**
 * Compiles every `.ts` file of the bundle to `.js` (ES modules, `ts.transpileModule`), copies the
 * other files, stores the build input under `source/` and publishes one artifact for the bundle:
 * one behavior per plugin referenced by `patch.yml`. Same content gives the same artifact id.
 */
export async function buildBundle(input: BuildBundleInput): Promise<BuildResult> {
  const name = basename(input.bundleRoot);
  const prefix = input.prefix ?? `bundles/${name}/`;
  const read = await readBundleFolder(input.bundleRoot);
  if (!read.ok) return { ok: false, failures: read.failures.map((failure) => ({ ...failure, stage: "build" })) };
  const bundle = read.value;
  const ts = compiler();
  const failures: EditFailure[] = [];
  const outputs = new Map<string, Buffer>();
  for (const file of bundle.files) {
    const bytes = await readFile(join(input.bundleRoot, ...file.split("/")));
    outputs.set(`source/${file}`, bytes);
    if (file.startsWith("context/")) { outputs.set(file, bytes); continue; }
    if (DECLARATION_FILE.test(file)) continue;
    if (!TS_FILE.test(file)) { outputs.set(file, bytes); continue; }
    const out = ts.transpileModule(bytes.toString("utf8"), {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, sourceMap: false, inlineSourceMap: false, removeComments: false },
    });
    for (const diagnostic of out.diagnostics ?? []) if (diagnostic.category === ts.DiagnosticCategory.Error) failures.push(diagnosticFailure(diagnostic, input.bundleRoot, prefix, "build", file));
    outputs.set(file.replace(/\.ts$/, ".js").replace(/\.mts$/, ".mjs"), Buffer.from(out.outputText));
  }
  if (outputs.size !== bundle.files.length + bundle.files.filter((file) => (file.startsWith("context/") || !DECLARATION_FILE.test(file))).length) {
    failures.push({ stage: "build", message: "构建后的文件和 source/ 里的源码路径重名。", judgement: "插件包根目录下有一个叫 source 的文件夹，和构建存放源码的位置冲突；或者同一个文件夹里同时有 x.ts 和 x.js。", nextStep: "给这个文件夹或文件改个名字。" });
  }
  if (failures.length > 0) return { ok: false, failures };

  const used = new Set<string>();
  for (const [path, bytes] of outputs) if (/\.m?js$/.test(path) && !path.startsWith("source/") && !path.startsWith("context/")) for (const spec of bareImports(path, bytes.toString("utf8"))) used.add(spec);
  const shared = input.sharedModules.filter((item) => used.has(item.specifier));
  const missing = [...used].filter((spec) => !shared.some((item) => item.specifier === spec));
  if (missing.length > 0) return { ok: false, failures: [{ stage: "build", message: `这些导入不在共享模块名单里：${missing.join("、")}。`, nextStep: "改用名单里的包，或者把需要的代码写进这个插件包。" }] };

  const digest = hostDigest(input.sharedModules);
  const info: BuildInfo = { schemaVersion: 1, bundle: name, version: bundle.package.version, hostDigest: digest };
  outputs.set(BUILD_INFO_FILE, Buffer.from(`${JSON.stringify(info, null, 2)}\n`));

  let plugin: PluginManifest;
  try { plugin = bundleManifest(name, bundle); }
  catch (error) { return { ok: false, failures: [{ stage: "build", file: `${prefix}patch.yml`, message: (error as Error).message, nextStep: "按 actspace-docs 改正插件 id、服务名或事件名。" }] }; }

  await mkdir(input.artifactRoot, { recursive: true });
  const staging = await mkdtemp(join(input.artifactRoot, ".build-"));
  try {
    for (const [path, bytes] of outputs) {
      await mkdir(dirname(join(staging, path)), { recursive: true });
      await writeFile(join(staging, path), bytes);
    }
    const artifact = await publishPluginArtifact({ sourceRoot: staging, artifactRoot: input.artifactRoot, plugin, files: [...outputs.keys()], sharedModules: shared });
    return { ok: true, artifact, hostDigest: digest };
  } catch (error) {
    return { ok: false, failures: [{ stage: "build", message: `发布产物失败：${(error as Error).message}`, stack: (error as Error).stack, nextStep: "按消息改正后再提交。" }] };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export type RebuildInput = {
  artifactRoot: string;
  artifactId: string;
  sharedModules: readonly SharedArtifactModule[];
  /** `plugin-types/` of the running app. */
  typesRoot: string;
};

/**
 * Re-checks and rebuilds a bundle from the `source/` kept in an existing artifact, against the
 * current app (after an upgrade, T3.4). Failures carry the file and line from the stored source.
 */
export async function rebuildFromSource(input: RebuildInput): Promise<BuildResult> {
  const root = join(input.artifactRoot, input.artifactId);
  let info: BuildInfo;
  try { info = JSON.parse(await readFile(join(root, BUILD_INFO_FILE), "utf8")) as BuildInfo; }
  catch (error) { return { ok: false, failures: [{ stage: "build", message: `产物 ${input.artifactId} 读不到 ${BUILD_INFO_FILE}：${(error as Error).message}`, nextStep: "这份产物不能重建。重新开始一次修改，提交同样的内容。" }] }; }
  const work = await mkdtemp(join(input.artifactRoot, ".rebuild-"));
  const bundleRoot = join(work, info.bundle);
  try {
    const sourceRoot = join(root, "source");
    for (const file of await walk(sourceRoot, sourceRoot)) {
      const target = join(bundleRoot, ...file.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(sourceRoot, ...file.split("/")), target);
    }
    const prefix = `bundles/${info.bundle}/`;
    const sources = await readBundleSources(bundleRoot, prefix);
    const importFailures = checkImports(sources, input.sharedModules.map((item) => item.specifier), prefix);
    if (importFailures.length > 0) return { ok: false, failures: importFailures };
    const typeFailures = await checkTypes(bundleRoot, input.typesRoot, prefix);
    if (typeFailures.length > 0) return { ok: false, failures: typeFailures };
    return await buildBundle({ bundleRoot, sharedModules: input.sharedModules, artifactRoot: input.artifactRoot, prefix });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function diagnosticFailure(diagnostic: ts.Diagnostic, bundleRoot: string, prefix: string, stage: "check" | "build", fallbackFile?: string): EditFailure {
  const ts = compiler();
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  const fileName = diagnostic.file?.fileName;
  const inside = fileName ? relativePathInside(NODE_PATH, bundleRoot, fileName) : null;
  const file = fallbackFile !== undefined ? `${prefix}${fallbackFile}` : inside ? `${prefix}${inside.split(sep).join("/")}` : fileName;
  const position = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
  return {
    stage,
    ...(file ? { file } : {}),
    ...(position ? { line: position.line + 1, column: position.character + 1 } : {}),
    message: `TS${diagnostic.code}: ${message}`,
    nextStep: file && position ? `改正 ${file} 第 ${position.line + 1} 行后再提交。` : "按消息改正后再提交。",
  };
}

/** Bare specifiers (not relative, not `node:`) imported by an emitted module. */
function bareImports(path: string, text: string): string[] {
  const ts = compiler();
  const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const out: string[] = [];
  const add = (literal: ts.Expression | undefined) => {
    if (!literal || !ts.isStringLiteralLike(literal)) return;
    const name = literal.text;
    if (!name.startsWith(".") && !name.startsWith("node:") && !name.startsWith("file:")) out.push(name);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) add(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return out;
}
