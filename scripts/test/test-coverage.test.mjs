import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { coverageArgs, coverageReport, coverageTable, readCoverage, sumCoverage } from "../test-coverage.mjs";

const metric = (covered, total) => ({ covered, total });
const numbers = (statements, branches = [0, 0], functions = [0, 0]) => ({ statements: metric(...statements), branches: metric(...branches), functions: metric(...functions) });

test("给 Vitest 的参数：只统计 src 下的源码，测试文件除外，有用例失败也出数字；--html 多出一份网页报告", () => {
  assert.deepEqual(coverageArgs("/repo/logs/coverage/pkg"), [
    "--coverage.enabled",
    "--coverage.provider=v8",
    "--coverage.reporter=json-summary",
    '--coverage.reportsDirectory="/repo/logs/coverage/pkg"',
    "--coverage.reportOnFailure",
    '--coverage.include="src/**/*.{ts,tsx,mjs}"',
    '--coverage.exclude="**/test/**"',
    '--coverage.exclude="**/*.test.{ts,tsx}"',
    '--coverage.exclude="**/*.d.ts"',
  ]);
  assert.deepEqual(coverageArgs("/r", true).filter((arg) => arg.startsWith("--coverage.reporter=")), ["--coverage.reporter=json-summary", "--coverage.reporter=html"]);
});

test("读 Vitest 写出的 coverage-summary.json：取语句、分支、函数，文件路径相对包目录；没有这个文件返回 null", () => {
  const dir = mkdtempSync(join(tmpdir(), "actspace-coverage-"));
  try {
    assert.equal(readCoverage(dir, "/repo/packages/g/one"), null);
    const cell = (covered, total) => ({ total, covered, skipped: 0, pct: total === 0 ? 100 : covered / total * 100 });
    // 一行里写了几条语句时，行数比语句数少：读的是语句。
    const file = (lines, statements, branches, functions) => ({ lines: cell(...lines), statements: cell(...statements), branches: cell(...branches), functions: cell(...functions) });
    writeFileSync(join(dir, "coverage-summary.json"), JSON.stringify({
      total: file([20, 25], [30, 50], [4, 10], [3, 6]),
      "/repo/packages/g/one/src/a.ts": file([20, 20], [30, 30], [4, 4], [3, 3]),
      "/repo/packages/g/one/src/deep/b.tsx": file([0, 5], [0, 20], [0, 6], [0, 3]),
    }));
    assert.deepEqual(readCoverage(dir, "/repo/packages/g/one"), {
      ...numbers([30, 50], [4, 10], [3, 6]),
      files: [
        { file: "src/a.ts", ...numbers([30, 30], [4, 4], [3, 3]) },
        { file: "src/deep/b.tsx", ...numbers([0, 20], [0, 6], [0, 3]) },
      ],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("合计是各包的数字相加，不是百分比的平均", () => {
  assert.deepEqual(
    sumCoverage([{ name: "a", ...numbers([90, 100], [1, 2], [5, 5]) }, { name: "b", ...numbers([0, 900], [0, 8], [0, 5]) }]),
    numbers([90, 1000], [1, 10], [5, 10]),
  );
});

test("全量的报告：一行合计，没测到的语句多的包排前面，最多列 15 个，没有数字的包单独说", () => {
  const packages = Array.from({ length: 20 }, (_, index) => ({ name: `@fake/p${index}`, ...numbers([100 - index, 100], [1, 2], [1, 1]), files: [] }));
  const lines = coverageReport({ packages, missing: ["@fake/broken"], detailed: false, logs: "logs/coverage" });
  assert.equal(lines[0], "覆盖率：20 个包，语句 90.5%（1,810 / 2,000），分支 50.0%，函数 100.0%。");
  const rows = lines.filter((line) => /@fake\/p\d+$/.test(line));
  assert.equal(rows.length, 15);
  assert.match(rows[0], /^ +81\.0% +50\.0% +100\.0% +19 {2}@fake\/p19$/);
  assert.match(rows[14], /^ +95\.0% .* 5 {2}@fake\/p5$/);
  assert.ok(lines.includes("没测到的语句最多的 15 个包（全部在 logs/coverage/summary.txt）："));
  assert.ok(lines.includes("这些包没有覆盖率数字（Vitest 没跑完）：@fake/broken"));
  // 终端上的行数不跟着包的数量涨。
  assert.ok(lines.length <= 26, `输出了 ${lines.length} 行`);
  // summary.txt 里是全部的包：合计、说明、空行、表头，再加 20 行。
  assert.equal(coverageTable(packages).length, 24);
  assert.equal(coverageTable(packages)[0], lines[0]);
});

test("点名的报告：每个包列没测到的语句最多的文件，全测到的文件不列；分母是 0 写「—」", () => {
  const files = [
    { file: "src/full.ts", ...numbers([10, 10], [2, 2], [1, 1]) },
    { file: "src/half.ts", ...numbers([5, 10], [0, 0], [1, 2]) },
    { file: "src/none.ts", ...numbers([0, 40], [0, 4], [0, 3]) },
  ];
  const lines = coverageReport({ packages: [{ name: "@fake/one", ...numbers([15, 60], [2, 6], [2, 6]), files }], missing: [], detailed: true, logs: "logs/coverage" });
  assert.equal(lines[0], "覆盖率：1 个包，语句 25.0%（15 / 60），分支 33.3%，函数 33.3%。");
  assert.ok(lines.includes("@fake/one：语句 25.0%，分支 33.3%，函数 33.3%，2 个文件有没测到的语句"));
  const rows = lines.filter((line) => /src\/\w+\.ts$/.test(line));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^ +0\.0% +0\.0% +0\.0% +40 {2}src\/none\.ts$/);
  assert.match(rows[1], /^ +50\.0% +— +50\.0% +5 {2}src\/half\.ts$/);
  assert.equal(lines.some((line) => line.includes("没有覆盖率数字")), false);
});

test("一个包的数字都没拿到时只说这一句", () => {
  assert.deepEqual(coverageReport({ packages: [], missing: ["@fake/one"], detailed: true, logs: "logs/coverage" }), ["没有拿到任何覆盖率数字。Vitest 的输出在 logs/test/last/。"]);
});

test("覆盖率进程返回真实路径时，经过符号链接打开的包也能得到相对路径", () => {
  const dir = mkdtempSync(join(tmpdir(), "actspace-coverage-"));
  try {
    const pkg = join(dir, "pkg");
    const alias = join(dir, "alias");
    mkdirSync(pkg);
    symlinkSync(pkg, alias, "junction");
    const entry = numbers([1, 2]);
    writeFileSync(join(dir, "coverage-summary.json"), JSON.stringify({
      total: entry, [join(realpathSync(pkg), "src", "a.ts")]: entry,
    }));
    assert.equal(readCoverage(dir, alias).files[0].file, "src/a.ts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
