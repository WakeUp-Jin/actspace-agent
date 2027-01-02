import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { changedFiles, changedPlan, fullPlan, readWorkspace, relatedScriptTests, removedCases, removedTests, scriptUnits, selectedPlan, staleBuilds } from "../test-scope.mjs";

const testScripts = "pnpm check:a && pnpm check:b && node scripts/run-script-tests.mjs";
const pkg = (name, dir, dependencies = [], script = "vitest run") => ({ name, dir, test: script, dependencies });
// leaf ← mid ← top：top 只通过 mid 间接依赖 leaf。
const workspace = [
  pkg("@x/leaf", "packages/a/leaf"),
  pkg("@x/mid", "packages/a/mid", ["@x/leaf"]),
  pkg("@x/top", "apps/top", ["@x/mid"]),
  pkg("@x/other", "packages/b/other"),
  pkg("@x/untested", "packages/b/untested", [], null),
  pkg("@x/desktop", "apps/desktop", [], "vitest run"),
  pkg("@x/video", "apps/video", [], "node --test scripts/test/*.test.mjs"),
];
const scriptTests = [
  { file: "scripts/test/check-a.test.mjs", source: 'import "../check-a.mjs";' },
  { file: "scripts/test/host.test.mjs", source: 'spawn("apps/top/dist/cli.js")' },
  { file: "scripts/test/unrelated.test.mjs", source: "" },
];
const labels = (plan) => plan.units.map((unit) => unit.label);
const commands = (plan) => plan.units.map((unit) => unit.command);

test("每一段 test:scripts 是一个单元，全量再加上每个有 test 脚本的包", () => {
  assert.deepEqual(scriptUnits(testScripts).map((unit) => unit.command), ["pnpm check:a", "pnpm check:b", "node scripts/run-script-tests.mjs"]);
  const plan = fullPlan({ workspace, testScripts });
  assert.deepEqual(labels(plan), ["check:a", "check:b", "脚本与进程级测试", "@x/leaf", "@x/mid", "@x/top", "@x/other", "@x/desktop", "@x/video"]);
  assert.deepEqual(plan.units.filter((unit) => unit.vitest).map((unit) => unit.label), ["@x/leaf", "@x/mid", "@x/top", "@x/other", "@x/desktop"]);
  assert.deepEqual([...new Set(plan.units.map((unit) => unit.phase))], [0, 1]);
});

test("改动的包和直接依赖它的包要跑，隔一层的不跑", () => {
  const plan = changedPlan({ workspace, testScripts, scriptTests, files: ["packages/a/leaf/src/index.ts"] });
  assert.deepEqual(labels(plan), ["check:a", "check:b", "@x/leaf", "@x/mid"]);
  assert.match(plan.notes[1], /其余 4 个包、3 个脚本测试文件/);
});

test("改了源码却没改测试的包会被点名，改了测试就不点", () => {
  const without = changedPlan({ workspace, testScripts, scriptTests, files: ["packages/a/leaf/src/index.ts", "packages/b/other/README.md"] });
  assert.match(without.notes.at(-1), /没有改测试.*：@x\/leaf$/);
  const withTest = changedPlan({ workspace, testScripts, scriptTests, files: ["packages/a/leaf/src/index.ts", "packages/a/leaf/src/test/index.test.ts"] });
  assert.equal(withTest.notes.some((note) => note.includes("没有改测试")), false);
});

test("改了守卫的基线、清单或登记在案的性能守卫测试会被点名，跑全量时也点", () => {
  const guardTests = ["packages/a/leaf/src/test/append.scale.test.ts"];
  const files = ["packages/a/leaf/src/test/append.scale.test.ts", "packages/a/leaf/src/test/other.test.ts", "scripts/hot-path-reads-baseline.json", "scripts/perf-guards.json", "scripts/startup-budget.json", "scripts/test-suite-manifest.json", "scripts/desktop-release-notes.json"];
  const plan = changedPlan({ workspace, testScripts, scriptTests, guardTests, files });
  assert.match(plan.notes.at(-1), /^留意：这次改了守卫的基线、清单或性能守卫测试，它们只能收紧；.*：packages\/a\/leaf\/src\/test\/append\.scale\.test\.ts、scripts\/hot-path-reads-baseline\.json、scripts\/perf-guards\.json、scripts\/startup-budget\.json、scripts\/test-suite-manifest\.json$/);
  assert.match(changedPlan({ workspace, testScripts, scriptTests, guardTests, files: [...files, "pnpm-lock.yaml"] }).notes.at(-1), /^留意：这次改了守卫/);
  assert.equal(changedPlan({ workspace, testScripts, scriptTests, guardTests, files: ["packages/a/leaf/src/test/other.test.ts"] }).notes.some((note) => note.includes("守卫")), false);
});

test("用例变少的测试文件报出不在了的标题；总数没少的改名不报；成员调用不算用例", () => {
  const before = ['it("keeps a", () => {});', "it.skip('keeps b', () => {});", 'test.each([1, 2])("case %i", () => {});', 'it("drops c", async () => { await t.test("inner", () => {}); regex.test("x"); });'].join("\n");
  assert.deepEqual(removedCases(before, before.replace(/^it\("drops c".*$/m, "")), ["drops c"]);
  assert.deepEqual(removedCases(before, before.replace('"keeps a"', '"renamed a"')), []);
  assert.deepEqual(removedCases(before, ""), ["keeps a", "keeps b", "case %i", "drops c"]);
});

test("删掉的测试会被点名：整个文件、少了的用例；挪了位置的文件和新文件不算", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-removed-tests-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const dir = "packages/a/leaf/src/test";
  try {
    git("init", "--quiet");
    git("config", "core.quotePath", "true");
    write("docs/某项 设计.md", "old");
    write("apps/top/src/move.ts", "export const name = 1;");
    write(`${dir}/gone.test.ts`, 'it("a", () => {});');
    write(`${dir}/fewer.test.ts`, 'it("stays", () => {});\nit("dropped", () => {});');
    write(`${dir}/moved.test.ts`, 'it("moved", () => {});');
    git("add", "-A");
    git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--quiet", "-m", "base");
    const base = git("rev-parse", "HEAD");
    rmSync(join(root, `${dir}/gone.test.ts`));
    write(`${dir}/fewer.test.ts`, 'it("stays", () => {});');
    rmSync(join(root, `${dir}/moved.test.ts`));
    write("packages/a/leaf/tests/moved.test.ts", 'it("moved", () => {});');
    write(`${dir}/new.test.ts`, 'it("new", () => {});');
    const files = [`${dir}/fewer.test.ts`, `${dir}/gone.test.ts`, `${dir}/moved.test.ts`, `${dir}/new.test.ts`, "packages/a/leaf/tests/moved.test.ts"];
    git("mv", "apps/top/src/move.ts", "docs/move.md");
    write("docs/某项 设计.md", "new");
    write("apps/top/src/会话.ts", "export {}");
    assert.deepEqual(changedFiles(root, base).files, [...files, "docs/某项 设计.md", "apps/top/src/会话.ts", "apps/top/src/move.ts", "docs/move.md"].sort());
    const removed = removedTests(root, base, files);
    assert.deepEqual(removed, [{ file: `${dir}/fewer.test.ts`, cases: ["dropped"] }, { file: `${dir}/gone.test.ts`, cases: null }]);
    const plan = changedPlan({ workspace, testScripts, scriptTests, files, removed });
    assert.match(plan.notes.at(-1), /^留意：这次删了测试，.*：packages\/a\/leaf\/src\/test\/fewer\.test\.ts（1 条：「dropped」）；packages\/a\/leaf\/src\/test\/gone\.test\.ts（整个文件）$/);
    assert.match(changedPlan({ workspace, testScripts, scriptTests, files: [...files, "pnpm-lock.yaml"], removed }).notes.at(-1), /^留意：这次删了测试/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("脚本测试按「自己改了、提到改动的脚本、提到改动的包目录」选", () => {
  assert.deepEqual(relatedScriptTests(["scripts/check-a.mjs"], scriptTests, workspace), ["scripts/test/check-a.test.mjs"]);
  assert.deepEqual(relatedScriptTests(["apps/top/src/cli.ts"], scriptTests, workspace), ["scripts/test/host.test.mjs"]);
  assert.deepEqual(relatedScriptTests(["scripts/test/unrelated.test.mjs"], scriptTests, workspace), ["scripts/test/unrelated.test.mjs"]);
  const plan = changedPlan({ workspace, testScripts, scriptTests, files: ["apps/top/src/cli.ts", "scripts/check-a.mjs"] });
  assert.equal(commands(plan).at(2), "node scripts/run-script-tests.mjs scripts/test/check-a.test.mjs scripts/test/host.test.mjs");
});

test("包目录外由桌面端收集的测试算桌面端的改动", () => {
  const real = [...workspace, pkg("@actspace/desktop", "apps/real-desktop")];
  assert.deepEqual(labels(changedPlan({ workspace: real, testScripts, scriptTests, files: ["scripts/test/desktop-service/run-git.test.ts"] })).slice(2), ["@actspace/desktop"]);
});

test("只改文档只跑静态检查；没有改动什么都不跑；改了锁文件跑全量", () => {
  assert.deepEqual(labels(changedPlan({ workspace, testScripts, scriptTests, files: ["docs/a.md"] })), ["check:a", "check:b"]);
  assert.deepEqual(changedPlan({ workspace, testScripts, scriptTests, files: [] }).units, []);
  const everything = changedPlan({ workspace, testScripts, scriptTests, files: ["pnpm-lock.yaml", "docs/a.md"] });
  assert.deepEqual(labels(everything), labels(fullPlan({ workspace, testScripts })));
  assert.match(everything.notes[0], /pnpm-lock\.yaml.*跑全量/);
});

test("点名认包名、包目录、包里的文件和脚本测试文件，认不出就报错", () => {
  const plan = selectedPlan({ workspace, testScripts, selectors: ["@x/leaf", "./apps/top/", "packages/b/other/src/x.ts", "scripts/test/host.test.mjs"] });
  assert.deepEqual(commands(plan), ["node scripts/run-script-tests.mjs scripts/test/host.test.mjs", "pnpm run test", "pnpm run test", "pnpm run test"]);
  assert.deepEqual(labels(plan).slice(1), ["@x/leaf", "@x/top", "@x/other"]);
  assert.deepEqual(plan.units.map((unit) => unit.rerun).slice(1), ["pnpm test @x/leaf", "pnpm test @x/top", "pnpm test @x/other"]);
  assert.throws(() => selectedPlan({ workspace, testScripts, selectors: ["@x/nope"] }), /不认识「@x\/nope」/);
  assert.throws(() => selectedPlan({ workspace, testScripts, selectors: ["@x/untested"] }), /不认识/);
});

test("点到 Vitest 包里的测试文件只跑那个文件，同一个包的文件合成一次", () => {
  const real = [...workspace, pkg("@actspace/desktop", "apps/real-desktop")];
  const plan = selectedPlan({
    workspace: real, testScripts,
    selectors: ["packages\\a\\leaf\\src\\test\\b.test.ts", "packages/a/leaf/src/test/a.test.ts", "scripts/test/desktop-service/run-git.test.ts", "apps/video/scripts/test/x.test.mjs"],
  });
  assert.deepEqual(commands(plan), [
    "pnpm run test src/test/a.test.ts src/test/b.test.ts",
    // Node 测试运行器的包不认文件过滤，跑整个包。
    "pnpm run test",
    // 桌面端从包目录外收集的测试，过滤路径相对桌面端的目录。
    "pnpm run test ../../scripts/test/desktop-service/run-git.test.ts",
  ]);
  assert.deepEqual(labels(plan), ["@x/leaf（2 个文件）", "@x/video", "@actspace/desktop（1 个文件）"]);
  // 整个包和包里的文件一起点，跑整个包。
  assert.deepEqual(commands(selectedPlan({ workspace, testScripts, selectors: ["packages/a/leaf/src/test/a.test.ts", "@x/leaf"] })), ["pnpm run test"]);
});

test("点名的文件不存在、或名字里有要转义的字符，直接报错", () => {
  const exists = (file) => file === "packages/a/leaf/src/test/a.test.ts";
  assert.equal(selectedPlan({ workspace, testScripts, selectors: ["packages/a/leaf/src/test/a.test.ts"], exists }).units.length, 1);
  assert.throws(() => selectedPlan({ workspace, testScripts, selectors: ["packages/a/leaf/src/test/typo.test.ts"], exists }), /不认识「packages\/a\/leaf\/src\/test\/typo\.test\.ts」.*文件要存在/);
  assert.throws(() => selectedPlan({ workspace, testScripts, selectors: ["scripts/test/typo.test.mjs"], exists }), /不认识/);
  assert.throws(() => selectedPlan({ workspace, testScripts, selectors: ["packages/a/leaf/src/test/a.test.ts; rm -rf x"] }), /不认识/);
});

test("有依赖方的包，dist 比改动的源码旧或还没构建就报出来", () => {
  const root = mkdtempSync(join(tmpdir(), "actspace-test-scope-"));
  const write = (file, seconds) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
    utimesSync(join(root, file), seconds, seconds);
  };
  try {
    write("packages/a/leaf/src/index.ts", 200);
    write("packages/a/leaf/dist/index.js", 100);
    write("packages/a/mid/src/index.ts", 200);
    write("packages/a/mid/dist/nested/index.js", 300);
    write("packages/b/other/src/index.ts", 200);
    const files = ["packages/a/leaf/src/index.ts", "packages/a/mid/src/index.ts", "packages/b/other/src/index.ts"];
    assert.deepEqual(staleBuilds(root, workspace, workspace.slice(0, 4), files), ["@x/leaf"]);
    // 只改测试不需要重新构建；没有依赖方的包（other）不看。
    assert.deepEqual(staleBuilds(root, workspace, workspace.slice(0, 4), ["packages/a/leaf/src/test/a.test.ts"]), []);
    rmSync(join(root, "packages/a/leaf/dist"), { recursive: true });
    assert.deepEqual(staleBuilds(root, workspace, workspace.slice(0, 4), files), ["@x/leaf"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("读到的工作区和 pnpm 递归跑测试的范围一致", () => {
  const real = readWorkspace(join(import.meta.dirname, "..", ".."));
  assert.ok(real.length > 100);
  assert.equal(new Set(real.map((entry) => entry.name)).size, real.length);
  const desktop = real.find((entry) => entry.name === "@actspace/desktop");
  assert.equal(desktop.dir, "apps/desktop");
  assert.ok(desktop.dependencies.includes("@actspace/shared"));
  assert.equal(desktop.dependencies.every((name) => real.some((entry) => entry.name === name)), true);
});

test("脚本文件名需要转义时由测试入口枚举，避免拼进命令或漏跑", () => {
  const file = "scripts/test/改动 范围.test.mjs";
  const plan = changedPlan({ workspace, testScripts, files: [file], scriptTests: [{ file, source: "" }] });
  assert.equal(commands(plan).at(-1), "node scripts/run-script-tests.mjs");
});
