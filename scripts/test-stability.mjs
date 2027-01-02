// 每次都启动新进程，保留每轮证据。任何一轮失败都返回非零。
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readWorkspace, selectedPlan } from "./test-scope.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const testFile = /\.(test|spec)\.[cm]?[jt]sx?$/;

export function optionsFor(argv) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: Object.fromEntries(["repeat", "seed", "workers", "tz", "cache"].map(key => [key, { type: "string" }])),
  });
  if (positionals.length !== 1) throw new Error("用法：pnpm test:stability <Vitest 包或测试文件> [--repeat 5] [--seed 1] [--workers 2] [--tz UTC] [--cache cold|warm]");
  for (const [key, limit] of Object.entries({ repeat: 100, seed: 2147483547, workers: 64 })) {
    if (values[key] === undefined) continue;
    const n = Number(values[key]);
    if (!Number.isInteger(n) || n < 1 || n > limit) throw new Error("--" + key + " 需要 1 到 " + limit + " 的整数");
    values[key] = n;
  }
  if (values.tz !== undefined) new Intl.DateTimeFormat("en", { timeZone: values.tz });
  if (values.cache !== undefined && !["cold", "warm"].includes(values.cache)) throw new Error("--cache 只支持 cold 或 warm");
  return { target: positionals[0], repeat: 5, seed: 1, ...values };
}

export function profile(opts, i) {
  return {
    seed: opts.seed + i,
    workers: opts.workers ?? 1 + (i % 2),
    tz: opts.tz ?? ["UTC", "Asia/Shanghai", "America/Los_Angeles"][i % 3],
    cache: opts.cache ?? (i % 2 ? "warm" : "cold"),
  };
}

export function targetFor(raw) {
  let target = raw.replaceAll("\\", "/").replace(/^\.\//, "");
  const workspace = readWorkspace(root);
  if (!workspace.some(pkg => pkg.name === target || pkg.dir === target)) {
    if (!testFile.test(target) || posix.normalize(target) !== target || (target.includes("/") && !/^(apps|packages|scripts)\//.test(target))) throw new Error("请指定包或测试文件");
    if (basename(target) === target) {
      const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps", "packages", "scripts/test"],
        { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\0").filter(file => posix.basename(file) === target && existsSync(join(root, file)));
      if (!files.length) throw new Error("找不到 " + target);
      if (files.length > 1) throw new Error("有同名测试文件，请指定相对路径：" + files.slice(0, 4).join("、"));
      target = files[0];
    }
  }
  const { units } = selectedPlan({ workspace, testScripts: "", selectors: [target], exists: file => existsSync(join(root, file)) });
  if (!units[0]?.vitest) throw new Error("只支持 Vitest 包及其测试文件");
  return units[0];
}

export function summarize(rows) {
  if (!rows.length) throw new Error("未执行测试");
  const failed = rows.filter(row => !row.ok).length;
  return { runs: rows.length, failed, slowestMs: Math.max(...rows.map(r => r.ms)), status: !failed ? "本轮全部通过" : failed === rows.length ? "全部失败" : "结果不一致" };
}

export function inspectReport(report, code) {
  const cases = report?.testResults.flatMap(suite => suite.assertionResults) ?? [];
  const passed = cases.filter(item => item.status === "passed").length;
  const failures = cases.filter(item => item.status === "failed").map(item => item.fullName);
  return { ok: code === 0 && report?.success === true && passed > 0 && !failures.length, passed, failures };
}

function main(argv) {
  const opts = optionsFor(argv);
  const unit = targetFor(opts.target);
  const dir = join(root, "logs/test/stability");
  mkdirSync(dir, { recursive: true });
  const folder = mkdtempSync(join(dir, "run-"));
  const rows = [];
  console.log("本次结果", folder);
  for (let i = 0; i < opts.repeat; i++) {
    const p = profile(opts, i);
    const json = join(folder, i + ".json");
    const fd = openSync(join(folder, i + ".log"), "w");
    const args = [...unit.command.split(" ").slice(1), "--reporter=json", "--outputFile=" + json, "--sequence.shuffle", "--sequence.seed=" + p.seed, "--maxWorkers=" + p.workers];
    const env = { ...process.env, TZ: p.tz, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", VITEST_FS_MODULE_CACHE: String(p.cache === "warm") };
    delete env.NODE_TEST_CONTEXT;
    const start = Date.now();
    let child;
    try {
      // pnpm run 提供 pnpm 的 JS 入口。Windows 也无需把参数拼给 shell。
      const pnpm = process.env.npm_execpath;
      child = spawnSync(pnpm ? process.execPath : "pnpm", pnpm ? [pnpm, ...args] : args, { cwd: join(root, unit.cwd), env, stdio: ["ignore", fd, fd] });
    } finally { closeSync(fd); }
    if (child.error) throw child.error;
    const data = existsSync(json) ? JSON.parse(readFileSync(json, "utf8")) : null;
    const row = { ...p, ms: Date.now() - start, ...inspectReport(data, child.status) };
    rows.push(row);
    console.log(i, row.ok ? "通过" : "失败", row.ms + "ms", p, row.failures.join("、"));
    if (child.signal) break;
  }
  const summary = summarize(rows);
  writeFileSync(join(folder, "summary.json"), JSON.stringify({ target: opts.target, ...summary, rows }, null, 2));
  console.log(summary);
  return summary.failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
