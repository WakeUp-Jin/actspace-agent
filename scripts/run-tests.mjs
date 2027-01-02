// `pnpm test` 的入口。
//   pnpm test                        全量：静态检查、scripts/test 下的测试、每个包的测试
//   pnpm test:changed [--base 提交]   只跑改动影响到的范围（默认和 origin/main 的合并基点比）
//   pnpm test <包名|包目录|测试文件>…   只跑点名的：整个包、包里的一个测试文件、scripts/test 下的一个文件
//   加 --list 只列出会跑什么；加 --verbose 原样输出（只用于全量）
//   pnpm test:coverage [包名|包目录|测试文件]…   带着覆盖率跑 Vitest 包的测试，只出报告（logs/coverage/）；加 --html 再出逐行的网页报告
// 默认精简输出：每个单元的完整输出和各单元的耗时（timings.txt）写进 logs/test/last/，终端只留失败的摘录和汇总。
// 单元失败时立即输出详情，其他单元继续跑，最后汇总。有失败就以 1 退出。
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { guardFiles } from "./check-perf-guards.mjs";
import { exitCodeForSignal, signalProcessTree } from "./dev-process-runner.mjs";
import { scriptTestFiles } from "./run-script-tests.mjs";
import { runSteps } from "./run-steps.mjs";
import { coverageArgs, coverageReport, coverageTable, readCoverage, sumCoverage } from "./test-coverage.mjs";
import { changedFiles, changedPlan, defaultBase, fullPlan, readWorkspace, removedTests, selectedPlan, staleBuilds } from "./test-scope.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS_VITEST_FLAGS = "--maxWorkers=1 --testTimeout=90000 --hookTimeout=120000";
const EXCERPT_LINES = 60;
// 包的测试会在临时目录里真的跑 git。开发机的用户级配置（提交签名、fsmonitor）能让这些 git 慢到撞超时，
// 所以和 apps/desktop/src/main/test/setup.ts 一样隔离掉。根目录的检查要读真实仓库，保持原样。
const PACKAGE_TEST_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** `--verbose` 用的步骤：和精简模式跑的内容一样，只是输出不收进日志。 */
export function testSteps(platform) {
  const scripts = { name: "仓库脚本与进程级测试", command: "pnpm test:scripts" };
  if (platform !== "win32") return [scripts, { name: "各包测试", command: "pnpm -r --no-bail --if-present test" }];
  // Windows 下冷启动要更多时间，目标包串行并单 worker 跑。根目录的 `test` 会递归调用自己，必须排除。
  // pnpm 会把 `run test` 后面的参数交给每个包的脚本；Vitest 包认这些参数，宣传片的 `node --test` 不认，所以单独跑。
  return [
    scripts,
    { name: "各包 Vitest 测试", command: `pnpm -r --filter "!actspace" --filter "!@actspace/promo-video" --workspace-concurrency=1 --no-bail --if-present run test ${WINDOWS_VITEST_FLAGS}` },
    { name: "宣传片测试", command: "pnpm --filter @actspace/promo-video --fail-if-no-match test" },
  ];
}

export function parseArgs(argv) {
  const options = { changed: false, list: false, verbose: false, coverage: false, html: false, base: null, selectors: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--changed") options.changed = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--verbose") options.verbose = true;
    else if (arg === "--coverage") options.coverage = true;
    else if (arg === "--html") options.html = true;
    else if (arg === "--base") { options.base = argv[++index]; if (!options.base) throw new Error("--base 后面要写提交或分支"); }
    else if (arg.startsWith("--")) throw new Error(`不认识的参数 ${arg}`);
    else options.selectors.push(arg);
  }
  if (options.changed && options.selectors.length > 0) throw new Error("--changed 和点名只能用一种");
  if (options.verbose && (options.changed || options.selectors.length > 0 || options.list)) throw new Error("--verbose 只用于全量");
  if (options.coverage && (options.changed || options.verbose)) throw new Error("--coverage 不能和 --changed、--verbose 一起用");
  if (options.html && !options.coverage) throw new Error("--html 只用于 --coverage");
  return options;
}

/**
 * 同时跑几个单元、每个 Vitest 单元用几个 worker。两者相乘不超过 CPU 数：
 * 超过了测试就互相抢 CPU，@actspace/runtime 里启动 Host 的用例会撞 5 秒、60 秒的时限，报出和改动无关的失败。
 * 只跑一个单元时它用全部的核。Windows 冷启动慢，一直是串行、单 worker。
 */
export function parallelism(cpus, unitCount, platform) {
  if (platform === "win32") return { concurrency: 1, workers: 1 };
  const concurrency = Math.max(1, Math.min(4, Math.floor(cpus / 2), unitCount));
  return { concurrency, workers: Math.max(1, Math.floor(cpus / concurrency)) };
}

/** 精简模式下实际执行的命令：Vitest 包只报失败、限制 worker 数，Windows 上再加上更长的时限。 */
export function unitCommand(unit, platform, workers) {
  if (!unit.vitest) return unit.command;
  return `${unit.command} --reporter=agent ${platform === "win32" ? WINDOWS_VITEST_FLAGS : `--maxWorkers=${workers}`}`;
}

/** 失败单元要贴到终端的那部分输出：认得 TAP 的 `not ok` 块；别的原样给，太长就留头尾。 */
export function excerpt(log, limit = EXCERPT_LINES) {
  let lines = log.replace(/\r/g, "").split("\n").filter((line) => line.trim() !== "");
  if (lines.some((line) => /^\s*not ok /.test(line))) {
    const blocks = [];
    for (let index = 0; index < lines.length; index++) {
      if (!/^\s*not ok /.test(lines[index])) continue;
      const end = lines.findIndex((line, at) => at > index && /^\s*\.\.\.$/.test(line));
      blocks.push(...lines.slice(index, end === -1 ? index + 1 : end));
    }
    lines = blocks;
  }
  if (lines.length <= limit) return lines;
  const head = Math.floor(limit * 0.6);
  return [...lines.slice(0, head), `…（省略 ${lines.length - limit} 行）`, ...lines.slice(lines.length - (limit - head))];
}

/** 单元的名字里有 `@`、`/`、空格，换成能当文件名的写法。 */
function fileName(id) {
  return id.replace(/[^\w.-]+/g, "-").replace(/^-|-$/g, "");
}

function duration(seconds) {
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

/** 按阶段分组。进程级测试对时限敏感，不和各包的测试抢 CPU：先跑完 scripts 这一段，再跑各包。 */
function phasesOf(units, cpus, platform) {
  return [...new Set(units.map((unit) => unit.phase))].sort().map((phase) => {
    const queue = units.filter((unit) => unit.phase === phase);
    return { queue, ...parallelism(cpus, queue.length, platform) };
  });
}

async function runUnits(units, { root, logDir, cpus, platform, log }) {
  const running = new Map();
  const results = [];
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  const stop = (signal) => {
    for (const child of running.values()) signalProcessTree(child.pid, "SIGTERM");
    process.exit(exitCodeForSignal(signal));
  };
  const onInterrupt = () => stop("SIGINT");
  const onTerminate = () => stop("SIGTERM");
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  // 全量要跑十几分钟。每分钟一行，让等结果的人（和 Agent）看得出在跑什么、有没有卡住。
  const heartbeat = setInterval(() => log(`… 已 ${duration(elapsed())}，完成 ${results.length}/${units.length}，正在跑：${[...running.keys()].map((unit) => unit.label).join("、")}`), 60_000);
  heartbeat.unref();

  // 这个入口自己也会被 node:test 的用例启动；不去掉这个变量，单元里的 `node --test` 会把自己当成子测试进程。
  const { NODE_TEST_CONTEXT: _nested, ...inherited } = process.env;
  const runOne = (unit, workers) => new Promise((done) => {
    const logFile = join(logDir, `${fileName(unit.id)}.log`);
    const output = openSync(logFile, "w");
    const unitStarted = Date.now();
    const child = spawn(unitCommand(unit, platform, workers), {
      cwd: join(root, unit.cwd), shell: true, stdio: ["ignore", output, output], windowsHide: true, detached: platform !== "win32",
      env: { ...inherited, ACTSPACE_TEST_QUIET: "1", ...(unit.cwd === "." ? {} : PACKAGE_TEST_ENV) },
    });
    running.set(unit, child);
    let settled = false;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      running.delete(unit);
      closeSync(output);
      const result = { unit, ok, detail, logFile, seconds: Math.round((Date.now() - unitStarted) / 1000) };
      results.push(result);
      if (!ok) reportFailure(result, root, log);
      done();
    };
    child.on("error", (error) => finish(false, error.message));
    child.on("close", (code, signal) => finish(code === 0, signal === null ? `退出码 ${code}` : `被 ${signal} 终止`));
  });

  try {
    for (const { queue, concurrency, workers } of phasesOf(units, cpus, platform)) {
      await Promise.all(Array.from({ length: concurrency }, async () => {
        for (let unit = queue.shift(); unit; unit = queue.shift()) await runOne(unit, workers);
      }));
    }
  } finally {
    clearInterval(heartbeat);
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onTerminate);
  }
  return { results, seconds: elapsed() };
}

function reportFailure({ unit, detail, logFile, seconds: unitSeconds }, root, log) {
  log(`\n✗ ${unit.label}（${detail}，${unitSeconds} s）`);
  log(`  重跑：${unit.rerun}`);
  log(`  完整输出：${relative(root, logFile).replaceAll("\\", "/")}`);
  for (const line of excerpt(readFileSync(logFile, "utf8"))) log(`  | ${line}`);
}

function report({ results, seconds }, { root, logDir, log }) {
  // 各单元用了多久，慢的在前：查测试慢在哪时看这个文件，不用重跑。
  writeFileSync(join(logDir, "timings.txt"), results.toSorted((a, b) => b.seconds - a.seconds).map((result) => `${result.seconds} s\t${result.unit.label}\n`).join(""));
  const failed = results.filter((result) => !result.ok);
  const logs = relative(root, logDir).replaceAll("\\", "/");
  if (failed.length === 0) {
    log(`测试通过：${results.length} 个单元，用时 ${duration(seconds)}。完整输出在 ${logs}/`);
    return 0;
  }
  log(`\n测试失败：${failed.length} 个单元没过（共 ${results.length} 个，用时 ${duration(seconds)}）：${failed.map((result) => result.unit.label).join("、")}`);
  return 1;
}

/** 覆盖率只有 Vitest 包能出：全量时去掉静态检查、脚本测试和不用 Vitest 的包，点名点到这些就报错。 */
function coverageUnits(units, { coverageDir, html, named }) {
  const others = units.filter((unit) => !unit.vitest);
  if (named && others.length > 0) throw new Error(`覆盖率只支持用 Vitest 的包，这些不是：${others.map((unit) => unit.label).join("、")}`);
  return units.filter((unit) => unit.vitest).map((unit) => {
    const reportDir = join(coverageDir, fileName(unit.id));
    return { ...unit, reportDir, command: `${unit.command} ${coverageArgs(reportDir, html).join(" ")}` };
  });
}

/** 读各包写出的数字，全部包的表和合计写进 logs/coverage/，终端上只留几行。一个包的数字都没拿到返回 false。 */
function reportCoverage(units, { root, coverageDir, detailed, html, log }) {
  const read = units.map((unit) => ({ name: unit.id, coverage: readCoverage(unit.reportDir, join(root, unit.cwd)) }));
  const packages = read.filter((entry) => entry.coverage).map(({ name, coverage }) => ({ name, ...coverage }));
  if (packages.length > 0) {
    writeFileSync(join(coverageDir, "summary.json"), `${JSON.stringify({ total: sumCoverage(packages), packages: packages.map(({ files: _files, ...pkg }) => pkg) }, null, 2)}\n`);
    writeFileSync(join(coverageDir, "summary.txt"), `${coverageTable(packages).join("\n")}\n`);
  }
  const logs = relative(root, coverageDir).replaceAll("\\", "/");
  for (const line of coverageReport({ packages, missing: read.filter((entry) => !entry.coverage).map((entry) => entry.name), detailed, logs })) log(line);
  if (html && packages.length > 0) log(`逐行的网页报告：${logs}/<包>/index.html`);
  return packages.length > 0;
}

function perfGuardTests(root) {
  const registry = join(root, "scripts", "perf-guards.json");
  return existsSync(registry) ? guardFiles(JSON.parse(readFileSync(registry, "utf8"))) : [];
}

export async function main(argv, { log = console.log, platform = process.platform, root = repoRoot, cpus = availableParallelism() } = {}) {
  const options = parseArgs(argv);
  if (options.verbose) return runSteps(testSteps(platform), { cwd: root, log });

  const workspace = readWorkspace(root);
  const testScripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts["test:scripts"];
  let plan;
  if (options.changed) {
    const base = options.base ?? defaultBase(root);
    const { mergeBase, files } = changedFiles(root, base);
    const scriptTests = scriptTestFiles(root).map((file) => ({ file, source: readFileSync(join(root, file), "utf8") }));
    plan = changedPlan({ workspace, testScripts, files, scriptTests, guardTests: perfGuardTests(root), removed: removedTests(root, mergeBase, files) });
    plan.notes.unshift(`和 ${base}（${mergeBase.slice(0, 8)}）比`);
    const stale = staleBuilds(root, workspace, plan.changedPackages ?? [], files);
    if (stale.length > 0) plan.notes.push(`警告：这些包的 dist 比改动的源码旧，依赖它们的包会测到旧代码，先跑 pnpm build:deps：${stale.join("、")}`);
  } else {
    plan = options.selectors.length > 0
      ? selectedPlan({ workspace, testScripts, selectors: options.selectors, exists: (file) => existsSync(join(root, file)) })
      : fullPlan({ workspace, testScripts });
  }

  const coverageDir = join(root, "logs", "coverage");
  if (options.coverage) plan.units = coverageUnits(plan.units, { coverageDir, html: options.html, named: options.selectors.length > 0 });

  for (const note of plan.notes) log(note);
  if (options.list) {
    for (const { queue, workers } of phasesOf(plan.units, cpus, platform)) {
      for (const unit of queue) log(`${unit.label}：${unitCommand(unit, platform, workers)}${unit.cwd === "." ? "" : `（${unit.cwd}）`}`);
    }
    return 0;
  }
  if (plan.units.length === 0) return 0;

  const logDir = join(root, "logs", "test", "last");
  rmSync(logDir, { recursive: true, force: true });
  mkdirSync(logDir, { recursive: true });
  if (options.coverage) {
    rmSync(coverageDir, { recursive: true, force: true });
    mkdirSync(coverageDir, { recursive: true });
  }
  const status = report(await runUnits(plan.units, { root, logDir, cpus, platform, log }), { root, logDir, log });
  if (!options.coverage) return status;
  // 有用例没过照样出报告，退出码还是按测试的结果；报告出不来也算失败。
  if (status !== 0) log("带着覆盖率跑会慢，启动 Host 的用例可能撞时限。用例过没过以 pnpm test 为准；没过的包数字会偏低一点。\n");
  return reportCoverage(plan.units, { root, coverageDir, detailed: options.selectors.length > 0, html: options.html, log }) ? status : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
