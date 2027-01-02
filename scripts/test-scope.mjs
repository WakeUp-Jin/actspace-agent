// 算出 `pnpm test`（scripts/run-tests.mjs）一次要跑哪些单元：全量、只跑改动影响到的、或点名的。
// 这里只读文件和 git，不启动测试；测试见 scripts/test/test-scope.test.mjs。
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { GUARD_DATA } from "./check-guard-data.mjs";

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** 这些文件一变，没法判断影响到谁，直接跑全量。 */
const EVERYTHING = /^(pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|\.npmrc|tsconfig[^/]*\.json)$/;
/** 包目录之外、却由某个包的测试入口收集的测试文件（apps/desktop/vitest.config.ts 的 main project）。 */
export const EXTERNAL_TEST_ROOTS = [{ prefix: "scripts/test/desktop-service/", package: "@actspace/desktop" }];
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_DIR = /(^|\/)(test|tests|__tests__)\//;
/** 算作「测试代码」的文件：测试文件本身，以及测试目录里的辅助文件。 */
const isTestCode = (file) => TEST_NAME.test(file) || TEST_DIR.test(file);
/** 用例的标题：`it("…")`、`test.skip("…")`、`it.each(表)("…")` 里的字符串。`t.test(…)` 这类成员调用不算。 */
const CASE_TITLE = /(?<![.\w$])(?:it|test)(?:\.\w+)*(?:\([^()]*\))?\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

function directories(path) {
  return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name);
}

/** 工作区里的包（apps 下一层、packages 下两层）：`{ name, dir, test, dependencies }`，dir 是相对仓库根的 POSIX 路径。 */
export function readWorkspace(repoRoot) {
  const dirs = [
    ...directories(join(repoRoot, "apps")).map((name) => `apps/${name}`),
    ...directories(join(repoRoot, "packages")).flatMap((group) => directories(join(repoRoot, "packages", group)).map((name) => `packages/${group}/${name}`)),
  ];
  const packages = dirs.sort().flatMap((dir) => {
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(repoRoot, dir, "package.json"), "utf8")); } catch { return []; }
    return [{ name: manifest.name, dir, test: manifest.scripts?.test ?? null, dependencies: DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})) }];
  });
  const names = new Set(packages.map((pkg) => pkg.name));
  return packages.map((pkg) => ({ ...pkg, dependencies: [...new Set(pkg.dependencies)].filter((name) => names.has(name)) }));
}

/** 文件属于哪个包；不在任何包里返回 null。 */
export function packageOf(file, workspace) {
  const external = EXTERNAL_TEST_ROOTS.find((root) => file.startsWith(root.prefix));
  if (external) return workspace.find((pkg) => pkg.name === external.package) ?? null;
  return workspace.find((pkg) => file.startsWith(`${pkg.dir}/`)) ?? null;
}

/** 相对 base 的合并基点，工作区里改过的文件：已提交的、没提交的、没纳入版本管理的都算。 */
export function changedFiles(repoRoot, base) {
  const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const mergeBase = git("merge-base", "HEAD", base).trim();
  // -z 让 Git 按原名输出中文路径，避免 core.quotePath 使预检和改动测试漏掉包。
  // 和 ci.yml 一样保留改名前的路径，代码移进 docs/ 也要验证原包。
  const names = git("diff", "--name-only", "--no-renames", "-z", mergeBase) + git("ls-files", "-z", "--others", "--exclude-standard");
  return { mergeBase, files: [...new Set(names.split("\0").filter(Boolean))].sort() };
}

/** 旧文件里有、新文件里没有的用例标题。用例总数没少就不报：改标题、换写法不算删。 */
export function removedCases(before, after) {
  const titles = (source) => [...source.matchAll(CASE_TITLE)].map((match) => match[2]);
  const [old, kept] = [titles(before), titles(after)];
  return kept.length >= old.length ? [] : old.filter((title) => !kept.includes(title));
}

/**
 * 相对合并基点删掉的测试：整个没了的测试文件（cases 为 null），和用例变少的测试文件里不在了的标题。
 * 挪了位置的文件（改动里有同名的文件）和挪过去的那份比。
 */
export function removedTests(repoRoot, mergeBase, files) {
  const tests = files.filter((file) => TEST_NAME.test(file));
  const read = (file) => { try { return readFileSync(join(repoRoot, file), "utf8"); } catch { return null; } };
  return tests.flatMap((file) => {
    let before;
    try { before = execFileSync("git", ["show", `${mergeBase}:${file}`], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }); } catch { return []; }
    const after = read(file) ?? tests.filter((other) => other !== file && posix.basename(other) === posix.basename(file)).map(read).find((source) => source !== null);
    if (after === undefined) return [{ file, cases: null }];
    const cases = removedCases(before, after);
    return cases.length > 0 ? [{ file, cases }] : [];
  });
}

/** 没指定 --base 时用的基线：有 origin/main 用它，否则用本地 main。 */
export function defaultBase(repoRoot) {
  for (const ref of ["origin/main", "main"]) {
    try { execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: repoRoot, stdio: "ignore" }); return ref; } catch { /* 试下一个 */ }
  }
  throw new Error("找不到 origin/main 或 main，用 --base <提交> 指定和谁比");
}

/** `test:scripts` 里用 `&&` 连起来的每一段各是一个单元：前面是静态检查，最后一段跑 scripts/test 下的测试。 */
export function scriptUnits(testScripts) {
  return testScripts.split("&&").map((part) => part.trim()).filter(Boolean).map((command) => command.includes("run-script-tests.mjs")
    ? { id: "scripts", label: "脚本与进程级测试", phase: 0, cwd: ".", command, rerun: "pnpm test <上面列出的失败文件>" }
    : { id: command.replace(/^pnpm (run )?/, ""), label: command.replace(/^pnpm (run )?/, ""), phase: 0, cwd: ".", command, rerun: command });
}

/** 包的测试单元。给了 files（相对包目录的测试文件）就只跑这些文件，只有 Vitest 包支持。 */
function packageUnit(pkg, files = null) {
  const unit = { id: pkg.name, label: pkg.name, phase: 1, cwd: pkg.dir, command: "pnpm run test", vitest: /\bvitest run\b/.test(pkg.test), rerun: `pnpm test ${pkg.name}` };
  return files ? { ...unit, label: `${pkg.name}（${files.length} 个文件）`, command: `${unit.command} ${files.join(" ")}` } : unit;
}

function withScriptTests(units, files) {
  // 文件名不适合直接传给 shell 时，让脚本入口自己枚举全套脚本测试。
  if (files?.some(file => !/^[\w./@-]+$/.test(file))) files = null;
  return units.flatMap((unit) => unit.id !== "scripts" ? [unit] : files === null ? [unit]
    : files.length === 0 ? [] : [{ ...unit, label: `脚本测试 ${files.length} 个文件`, command: `${unit.command} ${files.join(" ")}` }]);
}

export function fullPlan({ workspace, testScripts }) {
  return { units: [...scriptUnits(testScripts), ...workspace.filter((pkg) => pkg.test).map((pkg) => packageUnit(pkg))], notes: [] };
}

/**
 * 点名：包名、包目录、包里的文件、scripts/test 下的测试文件。点名时不跑静态检查。
 * 点到 Vitest 包里的测试文件就只跑那个文件；点到别的文件跑它所在的整个包。
 * 认不出的名字、不存在的文件直接报错，免得「什么都没跑」被当成通过。
 */
export function selectedPlan({ workspace, testScripts, selectors, exists = () => true }) {
  const whole = new Set();
  const filtered = new Map();
  const scriptTests = new Set();
  for (const raw of selectors) {
    const selector = raw.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
    const named = workspace.find((pkg) => pkg.name === selector || pkg.dir === selector);
    // 文件名会拼进命令行，只收不用转义的字符。
    const file = !named && /^[\w./@-]+$/.test(selector) && exists(selector);
    const owner = named ?? (file ? packageOf(selector, workspace) : null);
    if (file && /^scripts\/test\/[^/]+\.test\.mjs$/.test(selector)) scriptTests.add(selector);
    else if (!owner?.test) throw new Error(`不认识「${raw}」：要写包名（@actspace/…）、包目录、包里的文件，或 scripts/test/ 下的测试文件，文件要存在`);
    else if (file && TEST_NAME.test(selector) && packageUnit(owner).vitest) filtered.set(owner, [...(filtered.get(owner) ?? []), posix.relative(owner.dir, selector)]);
    else whole.add(owner);
  }
  const scripts = scriptUnits(testScripts).filter((unit) => unit.id === "scripts");
  const packages = workspace.filter((pkg) => whole.has(pkg) || filtered.has(pkg)).map((pkg) => packageUnit(pkg, whole.has(pkg) ? null : filtered.get(pkg).sort()));
  return { units: [...withScriptTests(scripts, [...scriptTests].sort()), ...packages], notes: [] };
}

/** 脚本测试和改动有关：它自己改了，或者它的源码里提到了改动的文件、改动的脚本文件名、改动的包目录。 */
export function relatedScriptTests(files, scriptTests, workspace) {
  const needles = new Set();
  for (const file of files) {
    needles.add(file);
    if (file.startsWith("scripts/") || file.startsWith(".github/")) needles.add(file.slice(file.lastIndexOf("/") + 1));
    const pkg = packageOf(file, workspace);
    if (pkg && !file.startsWith("scripts/")) needles.add(`${pkg.dir}/`);
  }
  return scriptTests.filter((test) => files.includes(test.file) || [...needles].some((needle) => test.source.includes(needle))).map((test) => test.file).sort();
}

/**
 * 只跑改动影响到的范围：改动的包、直接依赖它们的包、有关的脚本测试，外加全部静态检查（便宜，而且任何改动都可能碰到）。
 * 更远的依赖方和其余进程级测试留给全量 `pnpm test` 和 CI。
 * guardTests 是 scripts/perf-guards.json 里登记的守卫测试文件，removed 是 removedTests 的结果。
 */
export function changedPlan({ workspace, testScripts, files, scriptTests, guardTests = [], removed = [] }) {
  if (files.length === 0) return { units: [], notes: ["没有改动，不用跑测试"] };
  const guards = files.filter((file) => GUARD_DATA.test(file) || guardTests.includes(file));
  const gone = removed.map(({ file, cases }) => cases === null ? `${file}（整个文件）` : `${file}（${cases.length} 条：${cases.slice(0, 3).map((title) => `「${title}」`).join("、")}${cases.length > 3 ? " 等" : ""}）`);
  const guardNotes = [
    ...(gone.length === 0 ? [] : [`留意：这次删了测试，它们原来守着的行为要有别的测试接手；确实不再需要的，在 PR 说明里写明原因：${gone.join("；")}`]),
    ...(guards.length === 0 ? [] : [`留意：这次改了守卫的基线、清单或性能守卫测试，它们只能收紧；要放宽或删掉，先得到用户同意并在 PR 说明里写明原因（基线和清单放宽了哪些，pnpm check:guard-data 会列出来，CI 的「守卫数据检查」会拦住）：${guards.join("、")}`]),
  ];
  const everything = files.find((file) => EVERYTHING.test(file));
  if (everything) return { ...fullPlan({ workspace, testScripts }), notes: [`改了 ${everything}，影响范围无法缩小，跑全量`, ...guardNotes] };

  const changed = new Set(files.map((file) => packageOf(file, workspace)).filter(Boolean));
  const dependents = workspace.filter((pkg) => !changed.has(pkg) && pkg.dependencies.some((name) => [...changed].some((dep) => dep.name === name)));
  const selected = workspace.filter((pkg) => pkg.test && (changed.has(pkg) || dependents.includes(pkg)));
  const related = relatedScriptTests(files, scriptTests, workspace);
  const untested = [...changed].filter((pkg) => {
    const own = files.filter((file) => packageOf(file, workspace) === pkg);
    return own.some((file) => /\.[cm]?[jt]sx?$/.test(file) && !isTestCode(file)) && !own.some(isTestCode);
  }).map((pkg) => pkg.name).sort();

  const skippedPackages = workspace.filter((pkg) => pkg.test).length - selected.length;
  const notes = [
    `范围：改动 ${files.length} 个文件，跑 ${changed.size} 个改动的包、${dependents.length} 个直接依赖它们的包、${related.length} 个脚本测试文件和全部静态检查`,
    `没跑：其余 ${skippedPackages} 个包、${scriptTests.length - related.length} 个脚本测试文件（提 PR 前跑一次 pnpm test，或交给 CI）`,
  ];
  if (untested.length > 0) notes.push(`留意：这些包改了源码但没有改测试，确认已有测试真的覆盖到这次改动：${untested.join("、")}`);
  notes.push(...guardNotes);
  return { units: [...withScriptTests(scriptUnits(testScripts), related), ...selected.map((pkg) => packageUnit(pkg))], notes, changedPackages: [...changed] };
}

function newestMtime(path) {
  let newest = 0;
  for (const entry of readdirSync(path, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs);
  }
  return newest;
}

/**
 * 包之间引用的是 dist。改了源码却没重新构建，依赖方测到的还是旧代码，测试通过也不说明问题。
 * 返回有别的包依赖、而 dist 比改动的源码旧（或还没构建）的包名。
 */
export function staleBuilds(repoRoot, workspace, packages, files) {
  return packages.filter((pkg) => workspace.some((other) => other.dependencies.includes(pkg.name))).filter((pkg) => {
    const sources = files.filter((file) => file.startsWith(`${pkg.dir}/src/`) && !isTestCode(file));
    const newestSource = Math.max(0, ...sources.map((file) => { try { return statSync(join(repoRoot, file)).mtimeMs; } catch { return 0; } }));
    if (newestSource === 0) return false;
    try { return newestMtime(join(repoRoot, pkg.dir, "dist")) < newestSource; } catch { return true; }
  }).map((pkg) => pkg.name);
}
