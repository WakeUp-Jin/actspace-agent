import assert from "node:assert/strict";
import test from "node:test";
import { checkTestSuite, ciPlatformCoverage, globToRegExp, testGates, vitestPatterns } from "../check-test-suite.mjs";

const workflow = `
jobs:
  test-packages:
    steps:
      - name: Linux only
        run: pnpm --filter @x/linux test
  build:
    strategy: {}
    steps:
      - name: Build deps
        run: pnpm --filter @x/win... build
      - name: Test everywhere
        run: >-
          pnpm --workspace-concurrency=2 --filter @x/everywhere
          --filter @x/also test --testTimeout 25000
      - name: Test Windows
        if: runner.os == 'Windows'
        run: pnpm --filter @x/desktop test hand-presentation remote-host --maxWorkers 2
      - name: Test unix
        if: runner.os != 'Windows'
        shell: bash
        run: |
          # pnpm --filter @x/commented test
          export NONO=1
          pnpm --filter @x/unix \\
            --filter @x/unix-too test && pnpm --filter @x/exec exec vitest run
      - name: Linux desktop
        if: runner.os == 'Linux'
        run: pnpm --filter @x/linux-desktop test
      - name: Platform regression
        run: |
          if [[ "$RUNNER_OS" == Linux ]]; then
            bash scripts/ci-linux-desktop.sh source node --test scripts/test/platform.test.mjs
          else
            node --test scripts/test/platform.test.mjs
          fi
  release:
    steps:
      - run: pnpm --filter @x/release test
`;

test("glob 只支持用得到的写法：**、* 和 {a,b}", () => {
  const vitest = globToRegExp("**/*.{test,spec}.{ts,tsx}");
  assert.equal(vitest.test("src/test/a.test.ts"), true);
  assert.equal(vitest.test("a.spec.tsx"), true);
  assert.equal(vitest.test("src/a.test.js"), false);
  assert.equal(globToRegExp("scripts/test/*.test.mjs").test("scripts/test/a.test.mjs"), true);
  assert.equal(globToRegExp("scripts/test/*.test.mjs").test("scripts/test/sub/a.test.mjs"), false);
  assert.equal(globToRegExp("src/main/**/*.test.ts").test("src/main/a.test.ts"), true);
});

test("读 Vitest 配置里的 include / exclude，没写 include 用默认值", () => {
  const config = 'projects: [{ test: { include: ["src/main/**/*.test.ts", "../../scripts/test/desktop-service/**/*.test.ts"] } }, { test: { include: [\'src/renderer/**/*.test.{ts,tsx}\'], exclude: ["src/renderer/legacy/**"] } }]';
  assert.deepEqual(vitestPatterns(config), {
    include: ["src/main/**/*.test.ts", "../../scripts/test/desktop-service/**/*.test.ts", "src/renderer/**/*.test.{ts,tsx}"],
    exclude: ["src/renderer/legacy/**"],
  });
  assert.equal(globToRegExp(vitestPatterns("").include[0]).test("tests/a.spec.ts"), true);
});

test("Vitest 文件：only、无条件跳过、环境变量开关、限定平台", () => {
  const gates = (source) => testGates(`import { it } from "vitest";\n${source}`);
  assert.equal(gates('it.only("a", () => {}); describe.only("b", () => {});').only, 2);
  assert.equal(gates('it.skip("a", () => {}); describe.skip("b", () => {}); it.todo("c"); xit("d", () => {}); it.skip.each([1])("e", () => {});').skipped, 5);
  // 用例体里的运行时跳过不算；跑在某个平台之外也不算「限定平台」。
  assert.deepEqual(gates('it("a", (context) => { if (!git) context.skip(); }); it.skipIf(process.platform === "win32")("b", () => {});'), { only: 0, skipped: 0, env: [], platforms: [] });

  assert.deepEqual(gates('it.skipIf(!process.env.A_B)("a", () => {}); describe.runIf(process.env["C_D"] === "1")("b", () => {});').env, ["A_B", "C_D"]);
  // 条件写在变量里、隔了一层变量，都要能看出背后的环境变量。
  assert.deepEqual(gates('const flag = process.env.DEEP === "1";\nconst enabled = windows && flag;\nit.runIf(enabled)("a", () => {});').env, ["DEEP"]);
  assert.deepEqual(gates('const live = process.env.LIVE === "1" ? it : it.skip;\nlive("a", () => {});'), { only: 0, skipped: 0, env: ["LIVE"], platforms: [] });
  // 字符串里的词、对象的键、属性名不是变量。
  assert.deepEqual(gates('const FIXTURE = process.env.NOPE;\nit.skipIf(options.FIXTURE === "FIXTURE" || { FIXTURE: 1 }.x)("a", () => {});').env, []);
  assert.deepEqual(gates('it("a", () => { expect(process.env.HOME).toBeDefined(); });').env, []);

  assert.deepEqual(gates('describe.runIf(process.platform === "win32")("a", () => {}); it.skipIf(process.platform !== "darwin")("b", () => {});').platforms, ["darwin", "win32"]);
  assert.deepEqual(gates('const windows = process.platform === "win32" && process.arch === "x64";\nit.runIf(windows && process.env.FORCE === "1")("a", () => {});'), { only: 0, skipped: 0, env: ["FORCE"], platforms: ["win32"] });
});

test("node:test 文件：选项里的 only / skip / todo", () => {
  const gates = (source) => testGates(`import test from "node:test";\n${source}`);
  assert.deepEqual(gates('test("a", { skip: true }, () => {}); test("b", { skip: "等上游修复" }, () => {}); test("c", { todo: true }, () => {}); test("d", { only: true }, () => {});'), { only: 1, skipped: 3, env: [], platforms: [] });
  assert.deepEqual(gates('test("a", { skip: false }, () => {}); test("b", { skip: !process.env.FAULT_DIR }, () => {}); test("c", { skip: process.platform !== "win32" }, () => {});'), { only: 0, skipped: 0, env: ["FAULT_DIR"], platforms: ["win32"] });
  // Vitest 文件里对象的 skip 键不是测试选项。
  assert.equal(testGates('import { it } from "vitest";\nconst options = { skip: true };').skipped, 0);
});

test("写在 if 块里的用例：条件里的环境变量和平台也算开关", () => {
  const gates = (source) => testGates(`import test from "node:test";\n${source}`);
  const wrapped = [
    "const archive = process.env.PACKED_APP;",
    'const win = process.platform === "win32";',
    'if (archive || process.env.DESKTOP === "1") {',
    '  test("launches", async () => {});',
    "}",
    "if (win) {",
    '  test("windows only", () => {});',
    "}",
  ].join("\n");
  assert.deepEqual(gates(wrapped), { only: 0, skipped: 0, env: ["DESKTOP", "PACKED_APP"], platforms: ["win32"] });
  // 用例体里的 if、块里只有 t.test 或 regex.test 这类成员调用的 if，都不是在开关用例。
  const inside = [
    'test("a", async (t) => {',
    '  if (process.env.UPDATE_GOLDEN === "1") {',
    "    await write(golden);",
    '    await t.test("nested", () => {});',
    "    assert.ok(/x/.test(name));",
    "  }",
    "});",
    'if (process.platform === "darwin") prepare();',
  ].join("\n");
  assert.deepEqual(gates(inside), { only: 0, skipped: 0, env: [], platforms: [] });
});

test("CI 平台覆盖：只看 build 任务，按步骤的 if 分平台，构建命令和 exec 不算", () => {
  const everywhere = { packages: ["@x/everywhere", "@x/also"], filters: [], scripts: [] };
  const platform = { packages: [], filters: [], scripts: ["scripts/test/platform.test.mjs"] };
  assert.deepEqual(ciPlatformCoverage(workflow), {
    win32: [everywhere, { packages: ["@x/desktop"], filters: ["hand-presentation", "remote-host"], scripts: [] }, platform, platform],
    darwin: [everywhere, { packages: ["@x/unix", "@x/unix-too"], filters: [], scripts: [] }, platform, platform],
  });
  assert.throws(() => ciPlatformCoverage("jobs:\n  other:\n    steps: []\n"), /找不到 build 任务/);
});

// 一个小仓库：两个 Vitest 包（一个带配置）、一个 node:test 包、脚本测试。
const workspace = [
  { name: "@x/desktop", dir: "apps/desktop", test: "vitest run", dependencies: [] },
  { name: "@x/everywhere", dir: "packages/a/everywhere", test: "vitest run --globals --passWithNoTests", dependencies: [] },
  { name: "@x/plain", dir: "packages/a/plain", test: "vitest run --passWithNoTests", dependencies: [] },
  { name: "@x/video", dir: "apps/video", test: "node --test scripts/test/*.test.mjs", dependencies: [] },
  { name: "@x/untested", dir: "packages/a/untested", test: null, dependencies: [] },
];
const baseFiles = {
  ".github/workflows/ci.yml": workflow,
  ".github/workflows/cli.yml": "jobs:\n  cli:\n    steps:\n      - run: pnpm test:cli\n        env:\n          NONO_PATH: /x\n",
  "apps/desktop/vitest.config.ts": 'export default { test: { include: ["src/**/*.test.ts"] } };',
  "apps/desktop/src/main.test.ts": 'it("a", () => {});',
  "packages/a/everywhere/src/test/a.test.ts": 'it("a", () => {});',
  "packages/a/plain/tests/a.spec.ts": 'it("a", () => {});',
  "apps/video/scripts/test/a.test.mjs": 'import test from "node:test";\ntest("a", () => {});',
  "scripts/test/a.test.mjs": 'import test from "node:test";\ntest("a", () => {});',
  "scripts/test/agent-cli-process.test.mjs": 'import test from "node:test";\ntest("a", () => {});',
};
const rootScripts = { "test:cli": "node --test scripts/test/agent-cli-process.test.mjs scripts/test/agent-cli-safety.test.mjs", "test:unused": "node --test scripts/test/other.test.mjs" };
const emptyManifest = { skipped: [], envGates: [], platformUncovered: [], noTests: [] };

function check(extraFiles = {}, manifest = {}) {
  const contents = { ...baseFiles, ...extraFiles };
  for (const [file, source] of Object.entries(contents)) if (source === null) delete contents[file];
  return checkTestSuite({ files: Object.keys(contents), read: (file) => contents[file] ?? null, workspace, manifest: { ...emptyManifest, ...manifest }, rootScripts });
}

test("每个测试文件都有入口、没有开关时通过", () => {
  assert.deepEqual(check(), []);
});

test("没有入口会跑到的测试文件报出来", () => {
  const problems = check({
    "apps/desktop/e2e/a.test.ts": "",
    "apps/video/src/a.test.mjs": "",
    "scripts/test/sub/a.test.mjs": "",
    "tools/a.test.ts": "",
    "packages/a/untested/src/a.test.ts": "",
  });
  assert.equal(problems.length, 5);
  for (const file of ["apps/desktop/e2e/a.test.ts", "apps/video/src/a.test.mjs", "scripts/test/sub/a.test.mjs", "tools/a.test.ts", "packages/a/untested/src/a.test.ts"]) {
    assert.ok(problems.some((problem) => problem.startsWith(`${file}：没有任何测试入口会跑到它`)), file);
  }
  // 从默认入口摘出去的脚本测试，要有被 workflow 调用的根脚本跑它。
  assert.match(check({ ".github/workflows/cli.yml": "jobs: {}\n" })[0], /^scripts\/test\/agent-cli-process\.test\.mjs：没有任何测试入口/);
});

test("测试文件导入别的测试文件会报：被导入的用例会跑两遍", () => {
  const importing = (line) => ({ "scripts/test/b.test.mjs": `import test from "node:test";\n${line}\ntest("b", () => {});` });
  assert.match(check(importing('import "./a.test.mjs";'))[0], /^scripts\/test\/b\.test\.mjs：导入了测试文件 scripts\/test\/a\.test\.mjs/);
  assert.equal(check(importing('import {\n  helper,\n} from "./a.test.mjs";')).length, 1);
  assert.equal(check(importing('await import("./a.test.mjs");')).length, 1);
  assert.match(check({ "packages/a/everywhere/src/test/b.test.ts": 'import "../test/a.test.js";\nit("b", () => {});' })[0], /导入了测试文件 packages\/a\/everywhere\/src\/test\/a\.test\.js/);
  // 夹具、辅助模块和包名不算。
  assert.deepEqual(check(importing('import { loop } from "./fixtures/peer-loop.mjs";\nimport assert from "node:assert/strict";')), []);
});

test(".only 直接报；无条件跳过要登记，个数对不上、登记已经不成立都报", () => {
  assert.match(check({ "packages/a/plain/tests/a.spec.ts": 'it.only("a", () => {});' })[0], /a\.spec\.ts：有 1 处 \.only/);
  const skipping = { "packages/a/plain/tests/a.spec.ts": 'it("a", () => {}); it.skip("b", () => {});' };
  const entry = { file: "packages/a/plain/tests/a.spec.ts", count: 1, why: "等上游" };
  assert.match(check(skipping)[0], /有 1 处无条件跳过/);
  assert.deepEqual(check(skipping, { skipped: [entry] }), []);
  assert.match(check(skipping, { skipped: [{ ...entry, count: 2 }] })[0], /从登记的 2 处变成了 1 处/);
  assert.match(check(skipping, { skipped: [{ ...entry, why: " " }] })[0], /缺 why/);
  assert.match(check({}, { skipped: [entry] })[0], /已经没有无条件跳过的用例，删掉这条登记/);
});

test("环境变量开关：要么有文件打开它，要么写明怎么手动跑", () => {
  const gated = { "packages/a/plain/tests/a.spec.ts": 'it.skipIf(!process.env.NONO_PATH)("a", () => {});' };
  assert.match(check(gated)[0], /环境变量 NONO_PATH 不设就会跳过用例（packages\/a\/plain\/tests\/a\.spec\.ts），却没有登记/);
  assert.deepEqual(check(gated, { envGates: [{ name: "NONO_PATH", enabledIn: ".github/workflows/cli.yml", why: "CI 下载后设置" }] }), []);
  assert.deepEqual(check(gated, { envGates: [{ name: "NONO_PATH", manual: "NONO_PATH=/x pnpm test", why: "要真机" }] }), []);
  assert.match(check(gated, { envGates: [{ name: "NONO_PATH", enabledIn: ".github/workflows/ci.yml", why: "x" }] })[0], /ci\.yml 会设置 NONO_PATH，但文件里找不到它/);
  assert.match(check(gated, { envGates: [{ name: "NONO_PATH", manual: "pnpm test", why: "x" }] })[0], /manual 要写出带这个变量的完整命令/);
  assert.match(check(gated, { envGates: [{ name: "NONO_PATH", why: "x" }] })[0], /二选一/);
  assert.match(check(gated, { envGates: [{ name: "NONO_PATH", enabledIn: ".github/workflows/cli.yml", manual: "NONO_PATH=1 x", why: "x" }] })[0], /二选一/);
  assert.match(check({}, { envGates: [{ name: "NONO_PATH", manual: "NONO_PATH=/x pnpm test", why: "x" }] })[0], /已经没有用例靠它开关/);
});

test("限定平台的用例：CI 在那个平台上跑到才算，带文件名过滤词的步骤只算匹配的文件", () => {
  const windowsOnly = 'it.runIf(process.platform === "win32")("a", () => {});';
  // everywhere 包在 build 任务里不限平台整包跑；desktop 包在 Windows 上只跑名字里带 hand-presentation / remote-host 的文件。
  assert.deepEqual(check({ "packages/a/everywhere/src/test/a.test.ts": windowsOnly, "apps/desktop/src/hand-presentation.test.ts": windowsOnly }), []);
  const uncovered = { "apps/desktop/src/main.test.ts": windowsOnly, "packages/a/plain/tests/a.spec.ts": 'it.skipIf(process.platform !== "darwin")("a", () => {});' };
  const problems = check(uncovered);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /apps\/desktop\/src\/main\.test\.ts：有只在 Windows 上跑的用例，但 CI 的 Windows 步骤/);
  assert.match(problems[1], /a\.spec\.ts：有只在 macOS 上跑的用例/);
  const registered = [{ platform: "win32", file: "apps/desktop/src/main.test.ts", why: "还没接" }, { platform: "darwin", file: "packages/a/plain/tests/a.spec.ts", why: "还没接" }];
  assert.deepEqual(check(uncovered, { platformUncovered: registered }), []);
  assert.match(check({}, { platformUncovered: registered.slice(0, 1) })[0], /platformUncovered 里有 win32 apps\/desktop\/src\/main\.test\.ts，但 CI 已经跑到它/);
  // 直接用 node --test 跑的脚本测试。
  assert.deepEqual(check({ "scripts/test/platform.test.mjs": 'import test from "node:test";\ntest("a", { skip: process.platform !== "win32" }, () => {});' }), []);
  assert.match(check({ "scripts/test/a.test.mjs": 'import test from "node:test";\ntest("a", { skip: process.platform !== "win32" }, () => {});' })[0], /scripts\/test\/a\.test\.mjs：有只在 Windows 上跑的用例/);
});

test("有 test 脚本却没有测试文件的包要登记", () => {
  const without = { "packages/a/plain/tests/a.spec.ts": null };
  assert.match(check(without)[0], /@x\/plain：有 test 脚本却没有测试文件/);
  assert.deepEqual(check(without, { noTests: [{ package: "@x/plain", why: "只有类型" }] }), []);
  assert.match(check({}, { noTests: [{ package: "@x/plain", why: "只有类型" }] })[0], /noTests 里有 @x\/plain，但它已经有测试/);
});
