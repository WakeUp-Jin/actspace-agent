import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { runSteps } from "../run-steps.mjs";
import { testSteps } from "../run-tests.mjs";

test("Windows test steps keep the root out of recursion and pass Vitest flags only to Vitest packages", () => {
  const [scripts, packages, promo] = testSteps("win32");
  assert.equal(scripts.command, "pnpm test:scripts");
  const manifest = path => JSON.parse(readFileSync(path, "utf8"));
  const excluded = Array.from(packages.command.matchAll(/--filter "!([^"]+)"/g), match => match[1]);
  assert.deepEqual(excluded, [manifest("package.json").name, "@actspace/promo-video"]);
  assert.match(packages.command, /--no-bail .*run test --maxWorkers=1/);
  assert.match(promo.command, /--filter @actspace\/promo-video .* test$/);
  for (const file of globSync(["apps/*/package.json", "packages/*/*/package.json"])) {
    const { name, scripts } = manifest(file);
    if (scripts?.test) assert.equal(/\bvitest run\b/.test(scripts.test), !excluded.includes(name), file);
  }
  assert.equal(testSteps("linux")[1].command, "pnpm -r --no-bail --if-present test");
});

const node = JSON.stringify(process.execPath);
test("pnpm checks, hooks and release commands run Bash scripts without a Windows file association", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const name of ["ci", "check:docs", "check:actions", "check:repo", "check:secrets", "hooks:install", "package:desktop", "package:desktop:dmg", "release-package"]) {
    const command = scripts[name];
    assert.match(command, /^node scripts\/run-bash\.mjs (?:\.\/)?scripts\/[\w-]+\.sh$/, name);
    assert.ok(existsSync(command.split(" ").at(-1)), name);
  }
});

test("Bash checks preserve UTF-8 arguments, output and a failing exit code", () => {
  const result = spawnSync(process.execPath, [resolve("scripts/run-bash.mjs"), "-c", 'printf "%s" "$1"; exit 7', "test", "中文 路径"], { encoding: "utf8" });
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stdout, "中文 路径");
});
const exitWith = (code) => `${node} -e "process.exit(${code})"`;
const touch = (file) => `${node} -e "require('node:fs').writeFileSync('${file}', '')"`;

async function withScratch(run) {
  const cwd = await mkdtemp(join(tmpdir(), "actspace-run-steps-"));
  try { return await run(cwd); } finally { await rm(cwd, { recursive: true, force: true }); }
}

test("a failed step does not stop the steps after it, and the run exits non-zero", async () => {
  await withScratch(async (cwd) => {
    const lines = [];
    const steps = [{ name: "first", command: exitWith(3) }, { name: "second", command: touch("second-ran") }, { name: "third", command: exitWith(1) }];
    assert.equal(await runSteps(steps, { cwd, log: (line) => lines.push(line) }), 1);
    assert.equal(existsSync(join(cwd, "second-ran")), true);
    const summary = lines.slice(lines.indexOf("\n== 汇总") + 1);
    assert.equal(summary.length, 3);
    assert.match(summary[0], /^失败 {2}first（.*，退出码 3）$/);
    assert.match(summary[1], /^通过 {2}second（.* s）$/);
    assert.match(summary[2], /^失败 {2}third（.*，退出码 1）$/);
  });
});

test("the run exits zero only when every step passes", async () => {
  await withScratch(async (cwd) => {
    const quiet = { cwd, log: () => {} };
    assert.equal(await runSteps([{ name: "a", command: exitWith(0) }, { name: "b", command: exitWith(0) }], quiet), 0);
    assert.equal(await runSteps([{ name: "a", command: exitWith(0) }, { name: "b", command: exitWith(2) }], quiet), 1);
    assert.equal(await runSteps([{ name: "a", command: exitWith(2) }, { name: "b", command: exitWith(0) }], quiet), 1);
  });
});

// `kill -KILL $$` kills the shell that runs the step, so the step ends with a signal and no exit code.
test("a step killed by a signal counts as failed and the next step still runs", { skip: process.platform === "win32" }, async () => {
  await withScratch(async (cwd) => {
    const lines = [];
    const steps = [{ name: "killed", command: "kill -KILL $$" }, { name: "after", command: touch("after-ran") }];
    assert.equal(await runSteps(steps, { cwd, log: (line) => lines.push(line) }), 1);
    assert.equal(existsSync(join(cwd, "after-ran")), true);
    assert.match(lines.at(-2), /^失败 {2}killed（.*，被 SIGKILL 终止）$/);
    assert.match(lines.at(-1), /^通过 {2}after（/);
  });
});
