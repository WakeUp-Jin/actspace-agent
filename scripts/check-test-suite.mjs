#!/usr/bin/env node
// 守住「写了的测试真的在跑」（`pnpm check:test-suite`）。规则：
//   1. 每个测试文件都被某个测试入口收集到；
//   2. 不留 `.only`；
//   3. 无条件跳过的用例（`.skip`、`.todo`）要登记原因；
//   4. 靠环境变量开关的用例，要登记是哪个 workflow 打开它，或者为什么只能手动跑；
//   5. 只在 Windows 或 macOS 上跑的用例，CI 要有那个平台上的步骤跑到它，否则登记；
//   6. 有 `test` 脚本却一个测试文件都没有的包要登记；
//   7. 测试文件不导入别的测试文件。
// 登记写在 scripts/test-suite-manifest.json。清单只描述现状：该登记没登记、登记了却已经不成立，都算失败。
// 规则的来由见 docs/design-docs/agent-plugin-runtime/agent-testing.md「测试要真的在跑」。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXCLUDED as SCRIPT_TESTS_RUN_ELSEWHERE } from "./run-script-tests.mjs";
import { packageOf, readWorkspace } from "./test-scope.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const VITEST_DEFAULT_INCLUDE = ["**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"];
const VITEST_CONFIGS = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"];
const PLATFORM_NAMES = { win32: "Windows", darwin: "macOS" };
/** 这几个文件测的是本检查、性能守卫检查和「删了哪些用例」的提示，里面的 `.only`、`.skip` 都是当样例用的字符串，不是它们自己的用例。 */
const SAMPLE_SOURCES = new Set(["scripts/test/test-suite-check.test.mjs", "scripts/test/perf-guards-check.test.mjs", "scripts/test/test-scope.test.mjs"]);

/** 只支持这里用得到的写法：`**`、`*` 和 `{a,b}`。 */
export function globToRegExp(glob) {
  const pattern = glob.replace(/[.+^$()|[\]\\]/g, "\\$&")
    .replace(/\{([^}]*)\}/g, (_, list) => `(?:${list.split(",").join("|")})`)
    .replace(/\*\*\/|\*\*|\*/g, (token) => token === "**/" ? "(?:.*/)?" : token === "**" ? ".*" : "[^/]*");
  return new RegExp(`^${pattern}$`);
}

/** Vitest 配置里写的 include / exclude；没写 include 就是 Vitest 的默认值。只认字符串数组字面量。 */
export function vitestPatterns(configSource) {
  const arrays = (key) => Array.from(configSource.matchAll(new RegExp(`\\b${key}:\\s*\\[([^\\]]*)\\]`, "g")), (match) => Array.from(match[1].matchAll(/["'`]([^"'`]+)["'`]/g), (item) => item[1])).flat();
  const include = arrays("include");
  return { include: include.length > 0 ? include : VITEST_DEFAULT_INCLUDE, exclude: arrays("exclude") };
}

function balanced(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if ("([{".includes(source[index])) depth++;
    else if (")]}".includes(source[index]) && --depth === 0) return source.slice(open + 1, index);
  }
  return source.slice(open + 1);
}

/** 把条件里用到的、本文件里 `const x = …` 定义的名字换成它的定义，这样 `runIf(enabled)` 也能看出背后的环境变量。 */
function resolved(expression, source, depth = 3) {
  if (depth === 0) return expression;
  // 只看当作变量用的名字：字符串里的词、`a.b` 的 b、`{ key: … }` 的 key 都不是。
  const names = new Set(expression.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "").match(/(?<![.\w$])[A-Za-z_$][\w$]*(?![\w$]|\s*:)/g) ?? []);
  const definitions = Array.from(names, (name) => new RegExp(`^\\s*(?:export\\s+)?const\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(.+)$`, "m").exec(source)?.[1]).filter(Boolean);
  return definitions.length === 0 ? expression : `${expression} ${definitions.map((definition) => resolved(definition, source, depth - 1)).join(" ")}`;
}

/** 测试文件里用相对路径导入的别的测试文件。入口会单独跑被导入的那个，所以导入后它的用例每次都跑两遍。 */
export function importedTestFiles(file, source) {
  return Array.from(source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g), (match) => posix.normalize(posix.join(posix.dirname(file), match[1])))
    .filter((target) => TEST_FILE.test(target));
}

/** 定义用例或用例组的调用。`t.test(…)`、`regex.test(…)` 这类成员调用不算。 */
const DEFINES_CASES = /(?<![.\w$])(?:it|test|describe|suite)(?:\.\w+)*\(/;

/**
 * 一个测试文件里的开关：`only`、无条件跳过的个数，以及条件跳过背后的环境变量和平台。
 * 用例体里的 `t.skip()` / `context.skip()` 是运行时判断（多半是机器上没装某个工具），不算在内。
 */
export function testGates(source) {
  const nodeTest = /from ["']node:test["']/.test(source);
  const conditions = [];
  let only = 0;
  let skipped = (source.match(/\bx(?:it|describe|test)\(/g) ?? []).length;
  // 后面的 `(?:\.\w+)*` 让 `it.skip.each(…)` 也算在内。
  for (const match of source.matchAll(/\b(?:it|test|describe|suite)(?:\.\w+)*\.(only|skip|todo|skipIf|runIf)(?:\.\w+)*\(/g)) {
    if (match[1] === "only") only++;
    else if (match[1] === "skip" || match[1] === "todo") skipped++;
    else conditions.push({ runsWhenTrue: match[1] === "runIf", text: balanced(source, match.index + match[0].length - 1) });
  }
  // `const live = 条件 ? it : it.skip` 这种别名：用例跑不跑看条件。
  for (const match of source.matchAll(/=\s*([^;\n?]+)\?\s*((?:it|test|describe)(?:\.\w+)*)\s*:\s*((?:it|test|describe)(?:\.\w+)*)/g)) {
    const [skipsWhenTrue, skipsWhenFalse] = [match[2], match[3]].map((side) => /\.(skip|todo)\b/.test(side));
    if (skipsWhenTrue !== skipsWhenFalse) conditions.push({ runsWhenTrue: skipsWhenFalse, text: match[1] });
  }
  // `if (条件) { test(…) }`：用例写在条件块里，条件不成立时它们根本不存在。
  for (const match of source.matchAll(/^[ \t]*(?:\}[ \t]*else[ \t]+)?if[ \t]*\(/gm)) {
    const open = match.index + match[0].length - 1;
    const text = balanced(source, open);
    const block = /^\)\s*\{/.exec(source.slice(open + text.length + 1));
    if (block && DEFINES_CASES.test(balanced(source, open + text.length + block[0].length))) conditions.push({ runsWhenTrue: true, text });
  }
  if (nodeTest) {
    for (const match of source.matchAll(/\b(only|skip|todo):\s*/g)) {
      const text = /^[^,}\n]*/.exec(source.slice(match.index + match[0].length))[0].trim();
      if (text === "true" || /^["'`]/.test(text)) { if (match[1] === "only") only++; else skipped++; }
      else if (match[1] === "skip" && text !== "false") conditions.push({ runsWhenTrue: false, text });
    }
  }
  const env = new Set();
  const platforms = new Set();
  for (const condition of conditions) {
    const text = resolved(condition.text, source);
    for (const match of text.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[["']([A-Z][A-Z0-9_]*)["']\])/g)) env.add(match[1] ?? match[2]);
    // runIf(平台 === X) 和 skipIf(平台 !== X) 都表示「只在 X 上跑」。
    for (const match of text.matchAll(/process\.platform\s*(===|!==)\s*["'](win32|darwin)["']/g)) if ((match[1] === "===") === condition.runsWhenTrue) platforms.add(match[2]);
  }
  return { only, skipped, env: [...env].sort(), platforms: [...platforms].sort() };
}

/** 一步 `run:` 里的各条命令：`>` 折叠块是一条命令，`|` 块每行一条（行尾 `\` 接下一行），再按 `&&`、`;` 拆开。 */
function stepCommands(step) {
  const run = /(?:^|\n)\s*run:[ \t]*([>|]?)[-+]?[ \t]*\n?([\s\S]*)$/.exec(step);
  if (!run) return [];
  const text = run[1] === ">" ? run[2].replace(/\s+/g, " ") : run[2].replace(/\\\n/g, " ");
  return text.split(/\n|&&|;/).map((command) => command.trim().split(/\s+/)).filter((tokens) => tokens[0] !== "" && !tokens[0].startsWith("#"));
}

/**
 * CI 在 Windows 和 macOS 上跑了哪些测试：只有 ci.yml 的 build 任务在三个平台上跑。
 * 每个平台返回若干 `{ packages, filters, scripts }`，一条命令一项：
 * `pnpm --filter <包>… test [文件名过滤词…]` 里的包和过滤词，`node --test` 直接跑的脚本测试。
 * 带 --filter 的构建命令、`pnpm exec` 不算跑了测试。
 */
export function ciPlatformCoverage(workflow) {
  const job = /\n {2}build:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(workflow)?.[1];
  if (!job) throw new Error("ci.yml 里找不到 build 任务：它是唯一在 Windows 和 macOS 上跑测试的任务，改名后要同步 scripts/check-test-suite.mjs");
  const coverage = { win32: [], darwin: [] };
  for (const step of job.split(/\n {6}- /).slice(1)) {
    const condition = /(?:^|\n)\s*if:\s*(.+)/.exec(step)?.[1].trim() ?? "";
    const platforms = condition === "" ? ["win32", "darwin"]
      : condition === "runner.os == 'Windows'" ? ["win32"]
      : condition === "runner.os == 'macOS'" || condition === "runner.os != 'Windows'" ? ["darwin"] : [];
    for (const tokens of stepCommands(step)) {
      const packages = [];
      let filters = [];
      const pnpm = tokens.indexOf("pnpm");
      if (pnpm !== -1) {
        let index = pnpm + 1;
        for (; index < tokens.length && tokens[index].startsWith("-"); index++) if (tokens[index] === "--filter") packages.push(tokens[++index]);
        if (tokens[index] === "test") { const end = tokens.findIndex((token, at) => at > index && token.startsWith("-")); filters = tokens.slice(index + 1, end === -1 ? undefined : end); }
        else packages.length = 0;
      }
      const scripts = tokens.includes("--test") ? tokens.filter((token) => /^scripts\/test\/[\w.-]+\.test\.mjs$/.test(token)) : [];
      if (packages.length + scripts.length > 0) for (const platform of platforms) coverage[platform].push({ packages, filters, scripts });
    }
  }
  return coverage;
}

function ranOn(commands, file, pkg) {
  return commands.some((command) => command.scripts.includes(file)
    || (pkg !== null && command.packages.includes(pkg.name) && (command.filters.length === 0 || command.filters.some((filter) => file.includes(filter)))));
}

/** 这个文件由哪个入口收集；没有入口返回 null。 */
function collector(file, { workspace, read, scriptTestRunners }) {
  if (/^scripts\/test\/[^/]+\.test\.mjs$/.test(file)) {
    const name = posix.basename(file);
    if (!SCRIPT_TESTS_RUN_ELSEWHERE.has(name)) return "pnpm test:scripts";
    return scriptTestRunners.find((runner) => runner.command.includes(file))?.name ?? null;
  }
  const pkg = packageOf(file, workspace);
  if (!pkg?.test) return null;
  const nodeTestGlob = /^node --test (\S+)$/.exec(pkg.test)?.[1];
  if (nodeTestGlob) return globToRegExp(nodeTestGlob).test(posix.relative(pkg.dir, file)) ? pkg.name : null;
  const config = VITEST_CONFIGS.map((name) => read(`${pkg.dir}/${name}`)).find((source) => source !== null);
  const { include, exclude } = vitestPatterns(config ?? "");
  const relative = posix.relative(pkg.dir, file);
  const matches = (patterns) => patterns.some((pattern) => globToRegExp(posix.normalize(pattern)).test(relative));
  return matches(include) && !matches(exclude) ? pkg.name : null;
}

/** 返回问题列表；空列表就是通过。`read(path)` 读不到返回 null。 */
export function checkTestSuite({ files, read, workspace, manifest, rootScripts }) {
  const problems = [];
  const workflow = read(".github/workflows/ci.yml") ?? "";
  const coverage = ciPlatformCoverage(workflow);
  const workflows = files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)).map((file) => read(file) ?? "").join("\n");
  // 从默认入口里摘出去的脚本测试，要有一个被 workflow 调用的根脚本跑它。
  const scriptTestRunners = Object.entries(rootScripts).filter(([name]) => new RegExp(`pnpm (run )?${name}\\b`).test(workflows)).map(([name, command]) => ({ name: `pnpm ${name}`, command }));
  const testFiles = files.filter((file) => TEST_FILE.test(file));
  const collected = new Map(workspace.map((pkg) => [pkg.name, 0]));
  const env = new Map();
  const skipped = new Map();
  const uncovered = new Map();

  for (const file of testFiles) {
    const by = collector(file, { workspace, read, scriptTestRunners });
    if (by === null) problems.push(`${file}：没有任何测试入口会跑到它。放进所在包的测试目录（看包里的 vitest 配置），或者把它接到入口上`);
    else if (collected.has(by)) collected.set(by, collected.get(by) + 1);

    const source = SAMPLE_SOURCES.has(file) ? "" : read(file) ?? "";
    for (const target of importedTestFiles(file, source)) problems.push(`${file}：导入了测试文件 ${target}。入口会单独跑 ${target}，导入后它的用例每次都跑两遍；删掉这个 import`);
    const gates = testGates(source);
    if (gates.only > 0) problems.push(`${file}：有 ${gates.only} 处 .only，提交前去掉，否则同文件的其他用例都不跑`);
    if (gates.skipped > 0) skipped.set(file, gates.skipped);
    for (const name of gates.env) env.set(name, [...(env.get(name) ?? []), file]);
    const pkg = packageOf(file, workspace);
    for (const platform of gates.platforms) if (!ranOn(coverage[platform], file, pkg)) uncovered.set(`${platform} ${file}`, { platform, file });
  }

  const declared = (list, key) => new Map(list.map((entry) => [key(entry), entry]));
  const compare = (found, entries, describe) => {
    for (const [key, value] of found) if (!entries.has(key)) problems.push(describe.missing(key, value));
    for (const [key, entry] of entries) {
      if (!found.has(key)) problems.push(describe.stale(key, entry));
      else if (!entry.why?.trim()) problems.push(`清单里 ${key} 缺 why：写明原因`);
    }
  };

  compare(skipped, declared(manifest.skipped, (entry) => entry.file), {
    missing: (file, count) => `${file}：有 ${count} 处无条件跳过（.skip / .todo）。修好它，或在清单的 skipped 里登记 count 和原因`,
    stale: (file) => `清单的 skipped 里有 ${file}，但它已经没有无条件跳过的用例，删掉这条登记`,
  });
  for (const entry of manifest.skipped) if (skipped.has(entry.file) && skipped.get(entry.file) !== entry.count) problems.push(`${entry.file}：无条件跳过从登记的 ${entry.count} 处变成了 ${skipped.get(entry.file)} 处，更新清单（只应该变少）`);

  compare(env, declared(manifest.envGates, (entry) => entry.name), {
    missing: (name, users) => `环境变量 ${name} 不设就会跳过用例（${users.join("、")}），却没有登记。让某个 workflow 设上它并在清单的 envGates 里写 enabledIn，或者写 manual 说明怎么手动跑、为什么不能自动跑`,
    stale: (name) => `清单的 envGates 里有 ${name}，但已经没有用例靠它开关，删掉这条登记`,
  });
  for (const entry of manifest.envGates) {
    if (!env.has(entry.name)) continue;
    if (Boolean(entry.enabledIn) === Boolean(entry.manual)) problems.push(`清单里 ${entry.name} 要在 enabledIn（哪个文件打开它）和 manual（手动跑的命令）里二选一`);
    else if (entry.enabledIn && !(read(entry.enabledIn) ?? "").includes(entry.name)) problems.push(`清单说 ${entry.enabledIn} 会设置 ${entry.name}，但文件里找不到它：靠它开关的用例现在没有入口会跑`);
    else if (entry.manual && !entry.manual.includes(entry.name)) problems.push(`清单里 ${entry.name} 的 manual 要写出带这个变量的完整命令`);
  }

  compare(uncovered, declared(manifest.platformUncovered, (entry) => `${entry.platform} ${entry.file}`), {
    missing: (_, { platform, file }) => `${file}：有只在 ${PLATFORM_NAMES[platform]} 上跑的用例，但 CI 的 ${PLATFORM_NAMES[platform]} 步骤（ci.yml 的 build 任务）没有跑到它。把所在的包加进那一步，或在清单的 platformUncovered 里登记原因`,
    stale: (key) => `清单的 platformUncovered 里有 ${key}，但 CI 已经跑到它（或它不再限定平台），删掉这条登记`,
  });

  const empty = new Map(workspace.filter((pkg) => pkg.test && collected.get(pkg.name) === 0).map((pkg) => [pkg.name, pkg]));
  compare(empty, declared(manifest.noTests, (entry) => entry.package), {
    missing: (name) => `${name}：有 test 脚本却没有测试文件（--passWithNoTests 会让它一直显示通过）。补测试，或在清单的 noTests 里登记原因`,
    stale: (name) => `清单的 noTests 里有 ${name}，但它已经有测试（或包已经不在了），删掉这条登记`,
  });
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n").filter((file) => file !== "" && existsSync(join(repoRoot, file)));
  const read = (file) => { try { return readFileSync(join(repoRoot, file), "utf8"); } catch { return null; } };
  const manifest = JSON.parse(read("scripts/test-suite-manifest.json"));
  const problems = checkTestSuite({ files, read, workspace: readWorkspace(repoRoot), manifest, rootScripts: JSON.parse(read("package.json")).scripts });
  if (problems.length > 0) {
    console.error(`测试套件检查没过（${problems.length} 处）：`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  const testFiles = files.filter((file) => TEST_FILE.test(file)).length;
  console.log(`测试套件检查通过：${testFiles} 个测试文件都有入口；登记在案的有 ${manifest.skipped.length} 处跳过、${manifest.envGates.filter((entry) => entry.manual).length} 个只能手动打开的开关、${manifest.platformUncovered.length} 个 CI 没覆盖平台的文件、${manifest.noTests.length} 个没有测试的包`);
}
