// `pnpm test:coverage` 用到的三件事：给 Vitest 加哪些参数、读它写出的数字、排成终端上的几行。
// 入口在 run-tests.mjs（`--coverage`）。只出报告，不设门槛。
//
// 每个包只统计自己 src 下的源码，测试文件除外；没有被任何测试加载的文件按 0% 计。
// 包之间引用的是 dist，所以别的包的测试跑到这个包的代码不算进来；scripts/test 下的进程级测试不用 Vitest，也不算。
// 数字是「这个包自己的测试测到了多少」，是下限。
// 按语句算，不按行算：这个仓库常把几条语句写在一行，一行里有一条跑到，这一行就算测到了，按行算会偏高。
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";

/** 终端上最多列这么多行，完整的表在 summary.txt 里。 */
const LISTED = 15;
const METRICS = ["statements", "branches", "functions"];
const SCOPE_NOTE = "数字只算每个包自己的 Vitest 测试跑到的自己的源码；别的包的测试、scripts/test 下的进程级测试跑到的不算，所以是下限。";

/** 加在包的 `vitest run …` 后面的参数。命令交给 shell 跑，带通配符的参数要加引号。 */
export function coverageArgs(reportDir, html = false) {
  return [
    "--coverage.enabled",
    "--coverage.provider=v8",
    "--coverage.reporter=json-summary",
    ...(html ? ["--coverage.reporter=html"] : []),
    `--coverage.reportsDirectory="${reportDir}"`,
    // 有用例失败也照样出数字：这条命令只出报告，测试过没过由 `pnpm test` 管。
    "--coverage.reportOnFailure",
    // 源码是 ts / tsx，官网另有几份 mjs。
    '--coverage.include="src/**/*.{ts,tsx,mjs}"',
    '--coverage.exclude="**/test/**"',
    '--coverage.exclude="**/*.test.{ts,tsx}"',
    '--coverage.exclude="**/*.d.ts"',
  ];
}

/** 读一个包的 coverage-summary.json。没有这个文件（Vitest 没跑完）返回 null。 */
export function readCoverage(reportDir, packageDir) {
  const file = join(reportDir, "coverage-summary.json");
  if (!existsSync(file)) return null;
  // Vitest 子进程用实际工作目录生成文件名，macOS 的 /var 和 /private/var 指向同一位置。
  const base = existsSync(packageDir) ? realpathSync(packageDir) : packageDir;
  const { total, ...files } = JSON.parse(readFileSync(file, "utf8"));
  const pick = (entry) => Object.fromEntries(METRICS.map((metric) => [metric, { covered: entry[metric].covered, total: entry[metric].total }]));
  return {
    ...pick(total),
    files: Object.entries(files).map(([path, entry]) => ({ file: relative(base, path).replaceAll("\\", "/"), ...pick(entry) })),
  };
}

/** 各包的数字加起来。 */
export function sumCoverage(packages) {
  return Object.fromEntries(METRICS.map((metric) => [metric, {
    covered: packages.reduce((sum, pkg) => sum + pkg[metric].covered, 0),
    total: packages.reduce((sum, pkg) => sum + pkg[metric].total, 0),
  }]));
}

function percent({ covered, total }) {
  return total === 0 ? "—" : `${(covered / total * 100).toFixed(1)}%`;
}

function count(number) {
  return number.toLocaleString("en-US");
}

function uncovered(entry) {
  return entry.statements.total - entry.statements.covered;
}

/** 没测到的语句多的排前面：这是「补哪里的测试最值」的顺序，比按百分比排有用（几十行的小包不会排到最前）。 */
function byUncovered(a, b) {
  return uncovered(b) - uncovered(a) || (a.name ?? a.file).localeCompare(b.name ?? b.file);
}

function row(entry, label) {
  return `${percent(entry.statements).padStart(7)} ${percent(entry.branches).padStart(7)} ${percent(entry.functions).padStart(7)} ${count(uncovered(entry)).padStart(12)}  ${label}`;
}

// 汉字占两格，补的空格按格数算，和下面数字的列对齐。
const HEADER = `${"语句".padStart(5)} ${"分支".padStart(5)} ${"函数".padStart(5)} 没测到的语句  `;

function totalLine(packages) {
  const total = sumCoverage(packages);
  return `覆盖率：${packages.length} 个包，语句 ${percent(total.statements)}（${count(total.statements.covered)} / ${count(total.statements.total)}），分支 ${percent(total.branches)}，函数 ${percent(total.functions)}。`;
}

/** 写进 summary.txt 的内容：合计和全部包的表。 */
export function coverageTable(packages) {
  return [totalLine(packages), SCOPE_NOTE, "", `${HEADER}包`, ...packages.toSorted(byUncovered).map((pkg) => row(pkg, pkg.name))];
}

/**
 * 终端上的报告。`packages` 是 `{ name, statements, branches, functions, files }`，`missing` 是没拿到数字的包名。
 * 点名跑时（detailed）列每个包里没测到的语句最多的文件，全量跑时列没测到的语句最多的包。
 */
export function coverageReport({ packages, missing, detailed, logs }) {
  if (packages.length === 0) return ["没有拿到任何覆盖率数字。Vitest 的输出在 logs/test/last/。"];
  const lines = [totalLine(packages)];
  if (detailed) {
    for (const pkg of packages.toSorted(byUncovered)) {
      const files = pkg.files.filter((file) => uncovered(file) > 0).toSorted(byUncovered);
      lines.push("", `${pkg.name}：语句 ${percent(pkg.statements)}，分支 ${percent(pkg.branches)}，函数 ${percent(pkg.functions)}，${files.length} 个文件有没测到的语句${files.length > LISTED ? `，列出最多的 ${LISTED} 个` : ""}`);
      if (files.length > 0) lines.push(`${HEADER}文件`, ...files.slice(0, LISTED).map((file) => row(file, file.file)));
    }
  } else {
    const listed = packages.toSorted(byUncovered).slice(0, LISTED);
    lines.push("", `没测到的语句最多的 ${listed.length} 个包（全部在 ${logs}/summary.txt）：`, `${HEADER}包`, ...listed.map((pkg) => row(pkg, pkg.name)));
    lines.push("", "看一个包里哪些文件没测到：pnpm test:coverage <包名>");
  }
  if (missing.length > 0) lines.push("", `这些包没有覆盖率数字（Vitest 没跑完）：${missing.join("、")}`);
  lines.push("", `每个文件的数字在 ${logs}/<包>/coverage-summary.json。${SCOPE_NOTE}`);
  return lines;
}
