import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { APPROVAL_LABEL, GUARD_DATA, loosened, RULES } from "../check-guard-data.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(repoRoot, "scripts/check-guard-data.mjs");
const workflow = readFileSync(join(repoRoot, ".github/workflows/guard-data.yml"), "utf8");

/** 一份数据改动前后比出来的结果。值是对象就按 JSON 写出来，null 表示没有这个文件；renames 是这次改动里改了名的文件。 */
function result(file, base, head, renames = {}) {
  const text = (value) => value === null || typeof value === "string" ? value : JSON.stringify(value);
  const read = (value) => (name) => name === file ? text(value) : null;
  return loosened({ files: [file], readBase: read(base), readHead: read(head), moved: (name) => renames[name] ?? name });
}

const items = (...args) => result(...args).flatMap((entry) => entry.items);

test("计数基线：数变大、多出一个文件算放宽；变小、删掉不算", () => {
  const file = "scripts/hot-path-reads-baseline.json";
  const base = { "src/a.ts": { "full-read": 1, "structured-clone": 2 }, "src/b.ts": { "full-read": 1 } };
  assert.deepEqual(items(file, base, { "src/a.ts": { "full-read": 2, "structured-clone": 1 } }), ["src/a.ts › full-read：1 → 2 处"]);
  assert.deepEqual(items(file, base, { ...base, "src/c.ts": { "json-roundtrip": 3 } }), ["src/c.ts › json-roundtrip：新增 3 处"]);
  assert.deepEqual(items(file, base, { "src/a.ts": { "full-read": 1 } }), []);
  assert.deepEqual(items(file, base, {}), []);
  // 一处变多、别处变少：照样报，附上合计让人一眼看出是不是代码搬了位置。
  assert.deepEqual(result(file, base, { "src/a.ts": { "full-read": 1 }, "src/c.ts": { "full-read": 3 } }), [{ file, items: ["src/c.ts › full-read：新增 3 处"], note: "整份合计 4 → 4 处" }]);

  // 可访问性基线：规则下面是「场景-主题」。多一处、多一条规则、多一个场景都算；修掉一批不算。
  const a11y = "scripts/a11y-baseline.json";
  const known = { region: { "empty-light": 3, "empty-dark": 3 }, "color-contrast": { "empty-dark": 1 } };
  assert.deepEqual(items(a11y, known, { ...known, region: { "empty-light": 4, "empty-dark": 3 } }), ["region › empty-light：3 → 4 处"]);
  assert.deepEqual(items(a11y, known, { ...known, "aria-allowed-attr": { "empty-light": 1 } }), ["aria-allowed-attr › empty-light：新增 1 处"]);
  assert.deepEqual(items(a11y, known, { ...known, "color-contrast": { "empty-dark": 1, "settings-dark": 2 } }), ["color-contrast › settings-dark：新增 2 处"]);
  assert.deepEqual(items(a11y, known, { region: { "empty-light": 2 } }), []);
});

test("计数基线：条目跟着文件改名挪位置不算放宽，挪完变多了才算", () => {
  const hot = "scripts/hot-path-reads-baseline.json";
  const renames = { "src/old.ts": "src/new.ts" };
  assert.deepEqual(items(hot, { "src/old.ts": { "full-read": 2 } }, { "src/new.ts": { "full-read": 2 } }, renames), []);
  assert.deepEqual(items(hot, { "src/old.ts": { "full-read": 2 } }, { "src/new.ts": { "full-read": 3 } }, renames), ["src/new.ts › full-read：2 → 3 处"]);
  assert.deepEqual(items(hot, { "src/old.ts": { "full-read": 2 } }, { "src/new.ts": { "full-read": 2 } }), ["src/new.ts › full-read：新增 2 处"]);

  // 前端两份基线里的路径不从仓库根写起：desktop 相对 apps/desktop/src/renderer，web 相对 apps/web/src。
  const desktop = { "apps/desktop/src/renderer/components/Old.tsx": "apps/desktop/src/renderer/components/chat/New.tsx" };
  assert.deepEqual(items("scripts/native-button-baseline.json", { "components/Old.tsx": 2 }, { "components/chat/New.tsx": 2 }, desktop), []);
  assert.deepEqual(items("scripts/native-button-baseline.json", { "components/Old.tsx": 2 }, { "components/chat/New.tsx": 2 }), ["components/chat/New.tsx：新增 2 处"]);
  const web = { "apps/web/src/pages/Old.tsx": "apps/web/src/pages/New.tsx" };
  const spacing = "scripts/spacing-literal-baseline.json";
  assert.deepEqual(items(spacing, { desktop: { "components/Old.tsx": 1 }, web: { "pages/Old.tsx": 4 } }, { desktop: { "components/chat/New.tsx": 1 }, web: { "pages/New.tsx": 4 } }, { ...desktop, ...web }), []);
  assert.deepEqual(items(spacing, { desktop: {}, web: { "pages/Old.tsx": 4 } }, { desktop: {}, web: { "pages/New.tsx": 5 } }, web), ["web › pages/New.tsx：4 → 5 处"]);
});

test("例外名单：多一条算放宽；改理由、删掉、文件改名不算", () => {
  const file = "scripts/plugin-identity-baseline.json";
  const entry = { rule: "module-state", file: "packages/a/src/cache.ts", name: "projections", reason: "只影响速度" };
  assert.deepEqual(items(file, [entry], [entry, { ...entry, name: "sessions" }]), ["多了一条例外：packages/a/src/cache.ts 的 sessions（module-state）"]);
  assert.deepEqual(items(file, [entry], [{ ...entry, reason: "换了个说法" }]), []);
  assert.deepEqual(items(file, [entry], []), []);
  assert.deepEqual(items(file, [entry], [{ ...entry, file: "packages/a/src/store.ts" }], { "packages/a/src/cache.ts": "packages/a/src/store.ts" }), []);
});

test("测试清单：四张登记表里多一条、跳过变多、开关从 CI 改成手动都算放宽", () => {
  const file = "scripts/test-suite-manifest.json";
  const base = {
    skipped: [{ file: "apps/a/test/editor.test.tsx", count: 1, why: "…" }],
    envGates: [{ name: "ACTSPACE_TEST_A", enabledIn: ".github/workflows/ci.yml", why: "…" }, { name: "ACTSPACE_TEST_B", manual: "ACTSPACE_TEST_B=1 pnpm test", why: "…" }],
    platformUncovered: [{ platform: "win32", file: "apps/a/test/speech.test.ts", why: "…" }],
    noTests: [{ package: "@actspace/bundle", why: "…" }],
  };
  const edit = (change) => { const head = structuredClone(base); change(head); return items(file, base, head); };

  assert.deepEqual(edit((head) => { head.skipped[0].count = 3; }), ["skipped 的 apps/a/test/editor.test.tsx：1 → 3 处无条件跳过"]);
  assert.deepEqual(edit((head) => { head.skipped.push({ file: "apps/a/test/new.test.ts", count: 2, why: "…" }); }), ["skipped 多了 apps/a/test/new.test.ts（2 处无条件跳过）"]);
  assert.deepEqual(edit((head) => { head.envGates.push({ name: "ACTSPACE_TEST_C", manual: "ACTSPACE_TEST_C=1 pnpm test", why: "…" }); }), ["envGates 多了只能手动打开的 ACTSPACE_TEST_C"]);
  assert.deepEqual(edit((head) => { head.envGates[0] = { name: "ACTSPACE_TEST_A", manual: "ACTSPACE_TEST_A=1 pnpm test", why: "…" }; }), ["envGates 的 ACTSPACE_TEST_A：原来由 .github/workflows/ci.yml 打开，现在只能手动打开"]);
  assert.deepEqual(edit((head) => { head.platformUncovered.push({ platform: "darwin", file: "apps/a/test/speech.test.ts", why: "…" }); }), ["platformUncovered 多了 apps/a/test/speech.test.ts（darwin）"]);
  assert.deepEqual(edit((head) => { head.noTests.push({ package: "@actspace/new", why: "…" }); }), ["noTests 多了 @actspace/new"]);

  // 收紧的方向：删登记、跳过变少、开关接进 CI、新开关一开始就由 workflow 打开、只改理由。
  assert.deepEqual(edit((head) => { head.skipped = []; head.platformUncovered = []; head.noTests = []; }), []);
  assert.deepEqual(edit((head) => { head.envGates[1] = { name: "ACTSPACE_TEST_B", enabledIn: ".github/workflows/ci.yml", why: "…" }; }), []);
  assert.deepEqual(edit((head) => { head.envGates.push({ name: "ACTSPACE_TEST_C", enabledIn: ".github/workflows/ci.yml", why: "…" }); }), []);
  assert.deepEqual(edit((head) => { head.skipped[0].why = "换了个说法"; }), []);
  const moved = structuredClone(base);
  moved.skipped[0].file = "apps/a/tests/editor.test.tsx";
  moved.platformUncovered[0].file = "apps/a/tests/speech.test.ts";
  assert.deepEqual(items(file, base, moved, { "apps/a/test/editor.test.tsx": "apps/a/tests/editor.test.tsx", "apps/a/test/speech.test.ts": "apps/a/tests/speech.test.ts" }), []);
});

test("规模测试清单：少一个入口或它的测试、多一条 pending 算放宽", () => {
  const file = "scripts/scale-test-coverage.json";
  const base = {
    entries: [{ path: "投递", source: "packages/a/src/service.ts", tests: ["packages/a/src/test/delivery.scale.test.ts", "apps/b/test/delivery.scale.test.ts"] }],
    pending: { "packages/a/src/repair.ts": "低频（恢复）" },
  };
  const edit = (change, renames) => { const head = structuredClone(base); change(head); return items(file, base, head, renames); };

  assert.deepEqual(edit((head) => { head.entries = []; }), ["entries 少了 packages/a/src/service.ts"]);
  assert.deepEqual(edit((head) => { head.entries[0].tests.pop(); }), ["entries 的 packages/a/src/service.ts 少了规模测试 apps/b/test/delivery.scale.test.ts"]);
  assert.deepEqual(edit((head) => { head.pending["packages/a/src/ledger.ts"] = "低频"; }), ["pending 多了 packages/a/src/ledger.ts（登记为还没有规模测试）"]);

  assert.deepEqual(edit((head) => { head.entries.push({ path: "恢复", source: "packages/a/src/repair.ts", tests: ["packages/a/src/test/repair.scale.test.ts"] }); head.pending = {}; }), []);
  assert.deepEqual(edit((head) => { head.entries[0].tests.push("packages/a/src/test/more.scale.test.ts"); head.entries[0].path = "消息投递"; }), []);
  assert.deepEqual(edit((head) => {
    head.entries[0].source = "packages/a/src/delivery.ts";
    head.entries[0].tests[1] = "apps/b/tests/delivery.scale.test.ts";
    head.pending = { "packages/a/src/recovery.ts": "低频（恢复）" };
  }, { "packages/a/src/service.ts": "packages/a/src/delivery.ts", "apps/b/test/delivery.scale.test.ts": "apps/b/tests/delivery.scale.test.ts", "packages/a/src/repair.ts": "packages/a/src/recovery.ts" }), []);
});

test("性能守卫清单：少一条守卫、守卫下少一个登记的用例算放宽", () => {
  const file = "scripts/perf-guards.json";
  const base = { guards: [
    { id: "stream-off-journal", what: "流式增量不写日志", tests: [{ file: "packages/a/src/stream.test.ts", name: "does not append deltas" }, { file: "packages/a/src/stream.scale.test.ts" }] },
    { id: "estimate-shared", what: "估算只算一次", tests: [{ file: "packages/a/src/estimate.test.ts", name: "shares the estimate" }] },
  ] };
  const edit = (change, renames) => { const head = structuredClone(base); change(head); return items(file, base, head, renames); };

  assert.deepEqual(edit((head) => { head.guards.pop(); }), ["少了守卫 estimate-shared（估算只算一次）"]);
  assert.deepEqual(edit((head) => { head.guards[0].tests.pop(); }), ["守卫 stream-off-journal 不再登记 packages/a/src/stream.scale.test.ts（整个文件）"]);
  // 换了标题：旧的那条不在了，新登记的一并写出来，由人判断断言有没有变松。
  assert.deepEqual(edit((head) => { head.guards[1].tests[0].name = "keeps one estimate"; }), ["守卫 estimate-shared 不再登记 packages/a/src/estimate.test.ts「shares the estimate」，新登记的是 packages/a/src/estimate.test.ts「keeps one estimate」"]);
  // 从点名一条用例改成整个文件：那条用例被删也查不出来了。
  assert.deepEqual(edit((head) => { delete head.guards[1].tests[0].name; }), ["守卫 estimate-shared 不再登记 packages/a/src/estimate.test.ts「shares the estimate」，新登记的是 packages/a/src/estimate.test.ts（整个文件）"]);

  assert.deepEqual(edit((head) => { head.guards.push({ id: "new", what: "…", tests: [{ file: "packages/a/src/new.test.ts" }] }); head.guards[0].tests.push({ file: "packages/a/src/more.test.ts" }); head.guards[0].what = "换了个说法"; }), []);
  assert.deepEqual(edit((head) => { head.guards[0].tests[0].file = "packages/a/src/test/stream.test.ts"; }, { "packages/a/src/stream.test.ts": "packages/a/src/test/stream.test.ts" }), []);
});

test("启动预算：上限变大、允许的第三方包变多、必须懒加载的 chunk 变少、只该有一份的库少了或换了文字算放宽", () => {
  const file = "scripts/startup-budget.json";
  const base = {
    host: { modules: 100, ownBytes: 2000, externalBytes: 3000, externalPackages: ["ws", "yaml"] },
    desktopMain: { modules: 30, ownBytes: 700, externalBytes: 200, externalPackages: ["ws"] },
    renderer: { initialJsBytes: 4000, initialCssBytes: 500, lazyChunks: ["SettingsPage", "katex"], singleCopy: { "highlight.js": "Could not find the language" } },
    web: { initialJsBytes: 900, initialCssBytes: 80 },
  };
  const edit = (change) => { const head = structuredClone(base); change(head); return items(file, base, head); };

  assert.deepEqual(edit((head) => { head.host.modules = 101; head.renderer.initialCssBytes = 501; head.web.initialJsBytes = 901; }), ["host.modules：上限 100 → 101", "renderer.initialCssBytes：上限 500 → 501", "web.initialJsBytes：上限 900 → 901"]);
  assert.deepEqual(edit((head) => { head.host.externalPackages.push("zod"); }), ["host.externalPackages 多了 zod"]);
  assert.deepEqual(edit((head) => { head.desktopMain.ownBytes = 701; head.desktopMain.externalPackages.push("typescript"); }), ["desktopMain.ownBytes：上限 700 → 701", "desktopMain.externalPackages 多了 typescript"]);
  assert.deepEqual(edit((head) => { head.renderer.lazyChunks.shift(); }), ["renderer.lazyChunks 少了 SettingsPage"]);
  assert.deepEqual(edit((head) => { head.renderer.singleCopy = {}; }), ["renderer.singleCopy 少了 highlight.js"]);
  // 换成一段别处也有、或者哪里都只出现一次的文字，两份就数不出来了。脚本分不清，交给人看。
  assert.deepEqual(edit((head) => { head.renderer.singleCopy["highlight.js"] = "registerLanguage"; }), ["renderer.singleCopy 的 highlight.js：用来数它的文字换了，要确认新的这段只有这个库里有"]);
  assert.deepEqual(edit((head) => { delete head.host.ownBytes; delete head.renderer; delete head.web; }), ["host.ownBytes 没了", "renderer.initialJsBytes 没了", "renderer.initialCssBytes 没了", "renderer.lazyChunks 没了", "renderer.singleCopy 没了", "web.initialJsBytes 没了", "web.initialCssBytes 没了"]);

  // 收紧的方向：上限变小、允许的包变少、多管一个 chunk 或一个库、给 Web 端也登记这两样。
  assert.deepEqual(edit((head) => { head.host.modules = 90; head.host.externalPackages.pop(); head.renderer.lazyChunks.push("mermaid.core"); head.renderer.singleCopy.katex = "KaTeX parse error"; }), []);
  assert.deepEqual(edit((head) => { head.desktopMain = { modules: 29, ownBytes: 700, externalBytes: 200, externalPackages: [] }; }), []);
  assert.deepEqual(edit((head) => { head.web = { initialJsBytes: 800, initialCssBytes: 80, lazyChunks: ["SettingsPage"], singleCopy: { "highlight.js": "Could not find the language" } }; }), []);
});

test("看不懂的改动按放宽报：不认识的字段动了、结构不对、JSON 坏了", () => {
  const budget = { host: { modules: 100, graceMs: 50 }, renderer: {}, cli: { modules: 10 } };
  assert.deepEqual(items("scripts/startup-budget.json", budget, { ...budget, host: { modules: 100, graceMs: 80 } }), ["host.graceMs：脚本不认识这个字段，说不清是不是放宽"]);
  assert.deepEqual(items("scripts/startup-budget.json", budget, { ...budget, cli: { modules: 5 } }), ["cli：脚本不认识这个字段，说不清是不是放宽"]);
  // 不认识的字段没动就不报，否则每个 PR 都要为它放行一次。
  assert.deepEqual(items("scripts/startup-budget.json", budget, { ...budget, host: { modules: 90, graceMs: 50 } }), []);

  assert.match(items("scripts/test-suite-manifest.json", { skipped: [] }, { skipped: "none" })[0], /^比不了（skipped 不是数组）/);
  assert.match(items("scripts/perf-guards.json", { guards: [] }, { guards: [{ what: "没有 id" }] })[0], /^比不了（guards 的 id 不是字符串）/);
  assert.match(items("scripts/native-button-baseline.json", { "a.tsx": 1 }, { "a.tsx": "1" })[0], /^比不了（a\.tsx 不是对象）/);
  assert.match(items("scripts/hot-path-reads-baseline.json", "{}", "{ 不是 JSON")[0], /^比不了（/);
});

test("整份删掉算放宽；新增一份不算；没登记规则的数据改了要先登记", () => {
  assert.deepEqual(items("scripts/perf-guards.json", { guards: [] }, null), ["整份删掉了"]);
  assert.deepEqual(items("scripts/perf-guards.json", null, { guards: [] }), []);
  assert.deepEqual(items("scripts/made-up-budget.json", null, { max: 1 }), []);
  assert.deepEqual(items("scripts/made-up-budget.json", { max: 1 }, { max: 2 }), ["scripts/check-guard-data.mjs 的 RULES 里没有登记这份数据怎么算放宽，先补上"]);
  assert.deepEqual(items("scripts/made-up-budget.json", { max: 1 }, { max: 1 }), []);
});

test("改了判断放宽的脚本自己也要放行；第一次加进来不用", () => {
  const compare = (base, head) => loosened({ files: [], readBase: () => base, readHead: () => head });
  assert.deepEqual(compare("old", "new"), [{ file: "scripts/check-guard-data.mjs", items: ["判断放宽的脚本改了（合并之后才生效，这次仍按目标分支上的那份判断）"] }]);
  assert.deepEqual(compare("old", null), [{ file: "scripts/check-guard-data.mjs", items: ["判断放宽的脚本被删了"] }]);
  assert.deepEqual(compare("same", "same"), []);
  assert.deepEqual(compare(null, "new"), []);
});

test("仓库里的每份守卫数据都登记了规则，规则看得到每个顶层字段", () => {
  const files = readdirSync(join(repoRoot, "scripts")).map((name) => `scripts/${name}`).filter((file) => GUARD_DATA.test(file)).sort();
  assert.deepEqual(Object.keys(RULES).sort(), files);

  for (const file of files) {
    const data = JSON.parse(readFileSync(join(repoRoot, file), "utf8"));
    // 同一份数据换个排版：规则要能读完整份而不报任何东西。
    assert.deepEqual(result(file, JSON.stringify(data), JSON.stringify(data, null, 4)), [], file);
    // 把一个字段换成规则没见过的值：不能当作没看见。预算的字段在第二层。
    const holders = file.endsWith("-budget.json") ? Object.keys(data).map((section) => [section]) : [[]];
    for (const path of holders) {
      const holder = path.reduce((value, key) => value[key], data);
      for (const key of Array.isArray(holder) ? [0] : Object.keys(holder)) {
        const changed = structuredClone(data);
        path.reduce((value, step) => value[step], changed)[key] = "__changed__";
        assert.notDeepEqual(items(file, data, changed), [], `${file} 的 ${[...path, key].join(".")} 被改了却没有报`);
      }
    }
  }
});

test("workflow：只认「刚加上标签」的那次运行，加、去标签都触发，不带路径过滤", () => {
  assert.ok(workflow.includes(`APPROVED: \${{ github.event.action == 'labeled' && github.event.label.name == '${APPROVAL_LABEL}' }}`));
  assert.match(workflow, /^ {4}types: \[opened, synchronize, reopened, labeled, unlabeled\]$/m);
  assert.doesNotMatch(workflow, /^\s*paths(-ignore)?:/m);
});

/** 建一个临时 git 仓库。run 在里面跑检查脚本，from 可以换成别处的一份。 */
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), "actspace-guard-data-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GITHUB_ACTIONS: "", PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}` };
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: root, encoding: "utf8", env }).trim();
  const write = (file, value) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  };
  const commit = (message) => { git("add", "-A"); git("commit", "--quiet", "-m", message); };
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env: { ...env, ...extra } });
  git("init", "--quiet", "--initial-branch=main");
  return { root, env, git, write, commit, run };
}

test("命令行：放宽时以 1 退出并列出来，带 --approved 照样列出但通过", (t) => {
  const { git, write, commit, run } = repository(t);
  write("scripts/hot-path-reads-baseline.json", { "src/old.ts": { "full-read": 1 } });
  write("src/old.ts", "export const value = 1;\n".repeat(20));
  commit("base");

  let outcome = run(["--base", "HEAD"]);
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.match(outcome.stdout, /^守卫数据没有放宽（和 HEAD [0-9a-f]{8} 比）\n$/);

  // 文件改名，基线里的条目跟着挪：git 认得出改名，不算放宽。
  git("mv", "src/old.ts", "src/new.ts");
  write("scripts/hot-path-reads-baseline.json", { "src/new.ts": { "full-read": 1 } });
  outcome = run(["--base", "HEAD"]);
  assert.equal(outcome.status, 0, outcome.stderr);

  write("scripts/hot-path-reads-baseline.json", { "src/new.ts": { "full-read": 2 } });
  outcome = run(["--base", "HEAD"]);
  assert.equal(outcome.status, 1);
  assert.equal(outcome.stdout, "");
  assert.match(outcome.stderr, /^守卫数据放宽了 1 处（和 HEAD [0-9a-f]{8} 比）：\nscripts\/hot-path-reads-baseline\.json\n- src\/new\.ts › full-read：1 → 2 处\n {2}整份合计 1 → 2 处\n/);
  assert.ok(outcome.stderr.includes(`由维护者给 PR 加上「${APPROVAL_LABEL}」标签`));

  outcome = run(["--base", "HEAD", "--approved"]);
  assert.equal(outcome.status, 0);
  assert.equal(outcome.stderr, "");
  assert.match(outcome.stdout, new RegExp(`^守卫数据放宽了 1 处（和 HEAD [0-9a-f]{8} 比），维护者已经用「${APPROVAL_LABEL}」标签放行：\nscripts/hot-path-reads-baseline\\.json\n- src/new\\.ts › full-read：1 → 2 处\n`));

  // 在 GitHub Actions 里多写一行批注，显示在 PR 里对应的文件上。
  outcome = run(["--base", "HEAD"], { GITHUB_ACTIONS: "true" });
  assert.match(outcome.stdout, /^::error file=scripts\/hot-path-reads-baseline\.json,title=守卫数据放宽了::src\/new\.ts › full-read：1 → 2 处%0A整份合计 1 → 2 处\n$/);
  outcome = run(["--base", "HEAD", "--approved"], { GITHUB_ACTIONS: "true" });
  assert.match(outcome.stdout, /\n::warning file=scripts\/hot-path-reads-baseline\.json,title=守卫数据放宽了（已放行）::/);

  outcome = run(["--base", "no-such-ref"]);
  assert.equal(outcome.status, 2);
  assert.equal(outcome.stderr, "守卫数据检查没跑成：找不到提交 no-such-ref\n");
  outcome = run(["--approved", "--base"]);
  assert.equal(outcome.status, 2);
  assert.equal(outcome.stderr, "守卫数据检查没跑成：--base 后面要写一个提交或分支\n");
});

test("命令行：不写 --base 时和 main 的分叉点比，只看这条分支自己改了什么", (t) => {
  const { git, write, commit, run } = repository(t);
  write("scripts/native-button-baseline.json", { "components/A.tsx": 2 });
  commit("base");
  git("checkout", "--quiet", "-b", "work");
  write("scripts/native-button-baseline.json", { "components/A.tsx": 3 });
  commit("work");
  // main 上别人后来把它收紧到 1：不算到这条分支头上。
  git("checkout", "--quiet", "main");
  write("scripts/native-button-baseline.json", { "components/A.tsx": 1 });
  commit("tighten");
  git("checkout", "--quiet", "work");

  const outcome = run([]);
  assert.equal(outcome.status, 1);
  assert.match(outcome.stderr, /^守卫数据放宽了 1 处（和 main 的分叉点 [0-9a-f]{8} 比）：\nscripts\/native-button-baseline\.json\n- components\/A\.tsx：2 → 3 处\n/);
});

test("workflow 的那一步：用目标分支上的脚本判断，PR 改了脚本也不能给自己放行", { skip: process.platform === "win32" }, (t) => {
  const block = /^( +)run: \|\n((?:\1 {2}.*\n|\n)+)/m.exec(workflow);
  const shell = block[2].replace(new RegExp(`^${block[1]}  `, "gm"), "");
  const runner = mkdtempSync(join(tmpdir(), "actspace-guard-data-runner-"));
  t.after(() => rmSync(runner, { recursive: true, force: true }));
  // 没写 shell 的 run 步骤，GitHub 在 Linux 上用 `bash -e` 跑。
  const step = ({ root, env }, approved) => spawnSync("bash", ["-e", "-c", shell], { cwd: root, encoding: "utf8", env: { ...env, RUNNER_TEMP: runner, APPROVED: String(approved) } });
  /** GitHub 给 PR 准备的 merge commit：第一父提交是目标分支。 */
  const mergePullRequest = ({ git }) => { git("checkout", "--quiet", "main"); git("merge", "--quiet", "--no-ff", "-m", "merge", "pr"); };

  // 目标分支上有脚本。PR 放宽了基线，还把脚本改成什么都不报。
  const merged = repository(t);
  merged.write("scripts/check-guard-data.mjs", readFileSync(script, "utf8"));
  merged.write("scripts/native-button-baseline.json", { "components/A.tsx": 1 });
  merged.commit("base");
  merged.git("checkout", "--quiet", "-b", "pr");
  merged.write("scripts/native-button-baseline.json", { "components/A.tsx": 2 });
  merged.write("scripts/check-guard-data.mjs", "process.exit(0);\n");
  merged.commit("pr");
  mergePullRequest(merged);

  let outcome = step(merged, false);
  assert.equal(outcome.status, 1, outcome.stderr);
  assert.match(outcome.stderr, /\nscripts\/check-guard-data\.mjs\n- 判断放宽的脚本改了/);
  assert.match(outcome.stderr, /\nscripts\/native-button-baseline\.json\n- components\/A\.tsx：1 → 2 处\n/);
  outcome = step(merged, true);
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.match(outcome.stdout, new RegExp(`维护者已经用「${APPROVAL_LABEL}」标签放行`));

  // 目标分支上还没有脚本（引入它的那个 PR）：用 PR 里的这一份。
  const first = repository(t);
  first.write("scripts/native-button-baseline.json", { "components/A.tsx": 1 });
  first.commit("base");
  first.git("checkout", "--quiet", "-b", "pr");
  first.write("scripts/check-guard-data.mjs", readFileSync(script, "utf8"));
  first.commit("pr");
  mergePullRequest(first);
  outcome = step(first, false);
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.match(outcome.stdout, /^守卫数据没有放宽（和 HEAD\^1 [0-9a-f]{8} 比）\n$/);

  first.write("scripts/native-button-baseline.json", { "components/A.tsx": 2 });
  outcome = step(first, false);
  assert.equal(outcome.status, 1, outcome.stderr);
  assert.match(outcome.stderr, /- components\/A\.tsx：1 → 2 处\n/);
});
