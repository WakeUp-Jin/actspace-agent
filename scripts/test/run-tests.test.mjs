import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { excerpt, main, parallelism, parseArgs, unitCommand } from "../run-tests.mjs";

test("参数：--changed、--base、--list、--coverage、点名；互斥的组合和不认识的参数报错", () => {
  assert.deepEqual(parseArgs([]), { changed: false, list: false, verbose: false, coverage: false, html: false, base: null, selectors: [] });
  assert.deepEqual(parseArgs(["--changed", "--base", "HEAD~2", "--list"]), { changed: true, list: true, verbose: false, coverage: false, html: false, base: "HEAD~2", selectors: [] });
  assert.deepEqual(parseArgs(["@actspace/shared", "scripts/test/a.test.mjs"]).selectors, ["@actspace/shared", "scripts/test/a.test.mjs"]);
  assert.deepEqual(parseArgs(["--coverage", "--html", "@actspace/shared"]), { changed: false, list: false, verbose: false, coverage: true, html: true, base: null, selectors: ["@actspace/shared"] });
  assert.throws(() => parseArgs(["--changed", "@actspace/shared"]), /只能用一种/);
  assert.throws(() => parseArgs(["--verbose", "--changed"]), /只用于全量/);
  assert.throws(() => parseArgs(["--coverage", "--changed"]), /--coverage 不能和/);
  assert.throws(() => parseArgs(["--coverage", "--verbose"]), /--coverage 不能和/);
  assert.throws(() => parseArgs(["--html"]), /--html 只用于 --coverage/);
  assert.throws(() => parseArgs(["--base"]), /--base 后面/);
  assert.throws(() => parseArgs(["--watch"]), /不认识的参数 --watch/);
});

test("Vitest 包只报失败、限制 worker 数，Windows 固定单 worker 和更长时限；别的命令不动", () => {
  assert.equal(unitCommand({ command: "pnpm run test", vitest: true }, "linux", 2), "pnpm run test --reporter=agent --maxWorkers=2");
  assert.equal(unitCommand({ command: "pnpm run test", vitest: true }, "win32", 1), "pnpm run test --reporter=agent --maxWorkers=1 --testTimeout=90000 --hookTimeout=120000");
  assert.equal(unitCommand({ command: "pnpm run test", vitest: false }, "win32", 1), "pnpm run test");
});

test("同时跑的单元数乘以每个单元的 worker 数不超过 CPU 数；只跑一个单元时它用全部的核", () => {
  assert.deepEqual(parallelism(4, 104, "linux"), { concurrency: 2, workers: 2 });
  assert.deepEqual(parallelism(4, 1, "linux"), { concurrency: 1, workers: 4 });
  assert.deepEqual(parallelism(10, 104, "darwin"), { concurrency: 4, workers: 2 });
  assert.deepEqual(parallelism(16, 3, "linux"), { concurrency: 3, workers: 5 });
  assert.deepEqual(parallelism(1, 104, "linux"), { concurrency: 1, workers: 1 });
  assert.deepEqual(parallelism(16, 104, "win32"), { concurrency: 1, workers: 1 });
  for (let cpus = 1; cpus <= 64; cpus++) {
    for (const units of [1, 2, 3, 5, 104]) {
      const { concurrency, workers } = parallelism(cpus, units, "linux");
      assert.ok(concurrency >= 1 && workers >= 1 && concurrency * workers <= cpus, `${cpus} 核、${units} 个单元`);
    }
  }
});

test("摘录：TAP 只留失败的块，别的输出太长时留头尾", () => {
  const tap = ["TAP version 13", "ok 1 - fine", "  ---", "  duration_ms: 1", "  ...", "not ok 2 - broken", "  ---", "  error: 'boom'", "  ...", "ok 3 - fine"].join("\n");
  assert.deepEqual(excerpt(tap), ["not ok 2 - broken", "  ---", "  error: 'boom'"]);
  const long = excerpt(Array.from({ length: 100 }, (_, index) => `line ${index}`).join("\n"), 10);
  assert.deepEqual(long, ["line 0", "line 1", "line 2", "line 3", "line 4", "line 5", "…（省略 90 行）", "line 96", "line 97", "line 98", "line 99"]);
  assert.deepEqual(excerpt("a\n\n\nb\n"), ["a", "b"]);
});

function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), "actspace-run-tests-"));
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  write("ok.mjs", 'console.log("passing unit noise"); console.log("git=" + (process.env.GIT_CONFIG_GLOBAL ?? "-"));');
  write("bad.mjs", 'for (let i = 0; i < 200; i++) console.log("detail " + i); console.error("the reason"); process.exit(3);');
  write("package.json", JSON.stringify({ name: "fake", scripts: { "test:scripts": "node ok.mjs && node bad.mjs" } }));
  write("packages/g/one/package.json", JSON.stringify({ name: "@fake/one", scripts: { test: "node ../../../ok.mjs" } }));
  write("packages/g/two/package.json", JSON.stringify({ name: "@fake/two", scripts: { test: "node ../../../bad.mjs" } }));
  mkdirSync(join(root, "apps"));
  return root;
}

test("全量：通过的单元不出声，失败的单元给摘录、重跑命令和日志，并且不拦别的单元", async () => {
  const root = fakeRepo();
  try {
    const lines = [];
    const early = [];
    assert.equal(await main([], { root, log: (line) => {
      lines.push(line);
      // 脚本阶段结束才会启动包测试。用文件判断先后，无需依赖机器快慢。
      if (!existsSync(join(root, "logs/test/last/fake-one.log"))) early.push(line);
    } }), 1);
    assert.match(early.join("\n"), /重跑：node bad\.mjs/);
    assert.match(early.join("\n"), /the reason/);
    assert.equal(lines.filter(line => line.includes("重跑：node bad.mjs")).length, 1);
    const output = lines.join("\n");
    assert.equal(output.includes("passing unit noise"), false);
    assert.match(output, /✗ node bad\.mjs（退出码 3，/);
    assert.match(output, /✗ @fake\/two（退出码 \d+，/);
    assert.match(output, /重跑：pnpm test @fake\/two/);
    assert.match(output, /\| the reason/);
    assert.match(output, /…（省略 \d+ 行）/);
    assert.match(lines.at(-1), /^\n测试失败：2 个单元没过（共 4 个，用时 \d+ 秒）：node bad\.mjs、@fake\/two$/);
    // 终端上每个失败单元最多 60 行摘录；完整输出在日志里。
    assert.ok(lines.length < 140, `输出了 ${lines.length} 行`);
    assert.match(readFileSync(join(root, "logs/test/last/fake-two.log"), "utf8"), /detail 199/);
    assert.match(readFileSync(join(root, "logs/test/last/timings.txt"), "utf8"), /^(\d+ s\t(node ok\.mjs|node bad\.mjs|@fake\/one|@fake\/two)\n){4}$/);
    // 包的测试看不到开发机的 git 配置；根目录的单元照常继承。
    assert.match(readFileSync(join(root, "logs/test/last/fake-one.log"), "utf8"), /passing unit noise\ngit=\/dev\/null\n/);
    assert.ok(readFileSync(join(root, "logs/test/last/node-ok.mjs.log"), "utf8").includes(`git=${process.env.GIT_CONFIG_GLOBAL ?? "-"}\n`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("点名只跑点到的单元，全过时只有一行；--list 不执行", async () => {
  const root = fakeRepo();
  try {
    const lines = [];
    assert.equal(await main(["@fake/one"], { root, log: (line) => lines.push(line) }), 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^测试通过：1 个单元，用时 \d+ 秒。完整输出在 logs\/test\/last\/$/);
    rmSync(join(root, "logs"), { recursive: true });
    const listed = [];
    assert.equal(await main(["--list"], { root, log: (line) => listed.push(line) }), 0);
    assert.deepEqual(listed, ["node ok.mjs：node ok.mjs", "node bad.mjs：node bad.mjs", "@fake/one：pnpm run test（packages/g/one）", "@fake/two：pnpm run test（packages/g/two）"]);
    assert.equal(existsSync(join(root, "logs")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--coverage 只留 Vitest 包并给它加上覆盖率参数；点名点到别的报错", async () => {
  const root = fakeRepo();
  try {
    mkdirSync(join(root, "packages/g/three"), { recursive: true });
    writeFileSync(join(root, "packages/g/three/package.json"), JSON.stringify({ name: "@fake/three", scripts: { test: "vitest run --globals" } }));
    const listed = [];
    assert.equal(await main(["--coverage", "--list"], { root, cpus: 4, log: (line) => listed.push(line) }), 0);
    assert.equal(listed.length, 1);
    const reports = join(root, "logs", "coverage", "fake-three");
    assert.equal(listed[0], `@fake/three：pnpm run test --coverage.enabled --coverage.provider=v8 --coverage.reporter=json-summary --coverage.reportsDirectory="${reports}" --coverage.reportOnFailure --coverage.include="src/**/*.{ts,tsx,mjs}" --coverage.exclude="**/test/**" --coverage.exclude="**/*.test.{ts,tsx}" --coverage.exclude="**/*.d.ts" --reporter=agent --maxWorkers=4（packages/g/three）`);
    assert.equal(existsSync(join(root, "logs")), false);
    await assert.rejects(main(["--coverage", "@fake/one"], { root, log() {} }), /覆盖率只支持用 Vitest 的包，这些不是：@fake\/one/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--coverage 有单元没过时照样读数字，并提醒用例过没过以 pnpm test 为准", async () => {
  const root = fakeRepo();
  try {
    // 名字叫 vitest 的假命令：写出 Vitest 会写的那份数字，然后以 3 退出。
    const pkg = join(root, "packages/g/three");
    mkdirSync(pkg, { recursive: true });
    const cell = (covered, total) => ({ total, covered, skipped: 0, pct: 0 });
    const entry = { lines: cell(1, 2), statements: cell(3, 4), branches: cell(1, 2), functions: cell(1, 1) };
    writeFileSync(join(pkg, "fake-vitest.mjs"), [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'const dir = process.argv.find((arg) => arg.startsWith("--coverage.reportsDirectory=")).split("=")[1];',
      "mkdirSync(dir, { recursive: true });",
      `writeFileSync(join(dir, "coverage-summary.json"), JSON.stringify({ total: ${JSON.stringify(entry)}, [join(process.cwd(), "src/a.ts")]: ${JSON.stringify(entry)} }));`,
      "process.exit(3);",
    ].join("\n"));
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@fake/three", scripts: { test: "node fake-vitest.mjs vitest run" } }));
    const lines = [];
    assert.equal(await main(["--coverage", "@fake/three"], { root, log: (line) => lines.push(line) }), 1);
    const output = lines.join("\n");
    assert.match(output, /测试失败：1 个单元没过/);
    assert.match(output, /用例过没过以 pnpm test 为准/);
    assert.match(output, /覆盖率：1 个包，语句 75\.0%（3 \/ 4），分支 50\.0%，函数 100\.0%。/);
    assert.match(output, / 1 {2}src\/a\.ts$/m);
    assert.match(readFileSync(join(root, "logs/coverage/summary.txt"), "utf8"), /^覆盖率：1 个包，语句 75\.0%/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, "logs/coverage/summary.json"), "utf8")).packages, [{ name: "@fake/three", statements: { covered: 3, total: 4 }, branches: { covered: 1, total: 2 }, functions: { covered: 1, total: 1 } }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--coverage 跑完一个数字都没拿到算失败，即使测试命令本身退出 0", async () => {
  const root = fakeRepo();
  try {
    // 名字叫 vitest 的假命令：退出 0，但不写 coverage-summary.json。
    mkdirSync(join(root, "packages/g/three"), { recursive: true });
    writeFileSync(join(root, "packages/g/three/package.json"), JSON.stringify({ name: "@fake/three", scripts: { test: "node ../../../ok.mjs vitest run" } }));
    const lines = [];
    assert.equal(await main(["--coverage", "@fake/three"], { root, log: (line) => lines.push(line) }), 1);
    assert.match(lines[0], /^测试通过：1 个单元/);
    assert.deepEqual(lines.slice(1), ["没有拿到任何覆盖率数字。Vitest 的输出在 logs/test/last/。"]);
    assert.equal(existsSync(join(root, "logs/coverage/summary.txt")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("精简 reporter 只写失败的用例、失败文件最后的输出和一行汇总", () => {
  // 去掉这个变量，里面的 `node --test` 才会当自己是最外层，而不是这个用例的子测试进程。
  const { NODE_TEST_CONTEXT: _nested, ...env } = process.env;
  const cwd = join(import.meta.dirname, "fixtures");
  const run = (...files) => spawnSync(process.execPath, ["--test", "--test-reporter=../../quiet-test-reporter.mjs", ...files], { cwd, env, encoding: "utf8" });

  const passing = run("quiet-reporter-pass.mjs");
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /^node:test：2 个用例，1 通过，0 失败，1 跳过，\d+ s\n$/);

  const failing = run("quiet-reporter-pass.mjs", "quiet-reporter-fail.mjs");
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /^✗ inner（quiet-reporter-fail\.mjs:6）\n {2}AssertionError/);
  assert.match(failing.stdout, /quiet-reporter-fail\.mjs 最后的输出：\n {2}child said why\n/);
  assert.match(failing.stdout, /node:test：4 个用例，1 通过，2 失败，1 跳过，\d+ s\n失败的文件：quiet-reporter-fail\.mjs\n$/);
  // 外层用例只是「有子用例失败」，不重复报；通过文件的输出和 node 内部的栈帧不出现。
  assert.equal(failing.stdout.includes("✗ outer"), false);
  assert.equal(failing.stdout.includes("noise from a passing file"), false);
  assert.equal(/\(node:internal/.test(failing.stdout), false);
});
