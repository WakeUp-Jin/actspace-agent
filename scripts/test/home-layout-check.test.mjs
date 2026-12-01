import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkFile, findLayoutLiteralsInPathCalls, readHomeLayoutValues } from "../check-home-layout.mjs";

const layoutValues = await readHomeLayoutValues();

// 旧名字拆开写，这个文件自己才不会被规则 1 扫到（它也在豁免名单里，两层都不依赖对方）。
const OLD = {
  sessions: ["sessions", "v2"].join("-"),
  envDir: ["ACTSPACE", "DATA", "DIR"].join("_"),
  resolver: ["resolveActSpace", "DataRoot"].join(""),
};

/** 在临时扫描根里写文件，跑 `node scripts/check-home-layout.mjs`。 */
async function runScript(files) {
  const root = await mkdtemp(join(tmpdir(), "home-layout-check-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const result = spawnSync(process.execPath, ["scripts/check-home-layout.mjs"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, ACTSPACE_HOME_LAYOUT_ROOT: root },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("reads the HOME_LAYOUT values from home-layout.ts", () => {
  for (const value of ["sessions", "secrets.json", "harness/state", "AGENTS.md", "tmp"]) assert.ok(layoutValues.has(value), value);
});

test("rule 1: an old name fails with file:line; a new name passes", async () => {
  const failing = await runScript({ "packages/a/b/src/paths.ts": `const ok = 1;\nconst dir = "/data/${OLD.sessions}/x";\n` });
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, new RegExp(`packages/a/b/src/paths\\.ts:2 .*${OLD.sessions}`));
  const envName = await runScript({ "apps/cli/src/x.ts": `process.env.${OLD.envDir};\n` });
  assert.equal(envName.status, 1);
  assert.match(envName.stderr, /apps\/cli\/src\/x\.ts:1/);
  const removedFunction = await runScript({ "scripts/tool.mjs": `${OLD.resolver}();\n` });
  assert.equal(removedFunction.status, 1);
  const passing = await runScript({ "packages/a/b/src/paths.ts": 'const dir = "/data/sessions/x";\n' });
  assert.equal(passing.status, 0, passing.stderr);
});

test("rule 1 exemptions: recorded session data and the layout module only", async () => {
  const text = `{"path":"/Users/x/${OLD.sessions}/s1"}\n`;
  const recorded = await runScript({
    "apps/desktop/src/main/test/fixtures/surface-derived/expected.json": text,
    "apps/desktop/src/main/test/fixtures/context-trusted/expected.json": text,
    "packages/util/shared/src/home-layout.ts": `export const x = "${OLD.envDir}";\n`,
    "packages/util/shared/src/test/home-layout.test.ts": `const x = "${OLD.envDir}";\n`,
  });
  assert.equal(recorded.status, 0, recorded.stderr);
  // 同一个文本放在别的 fixtures 目录里照样失败。
  const other = await runScript({ "apps/desktop/src/main/test/fixtures/other/expected.json": text });
  assert.equal(other.status, 1);
  // 其他测试文件里写旧环境变量名也失败：要断言报错，请拆开拼名字。
  const test = await runScript({ "packages/a/b/src/test/legacy.test.ts": `delete process.env.${OLD.envDir};\n` });
  assert.equal(test.status, 1);
});

test("rule 2: getPath(userData) is only allowed in index.ts and app-paths.ts", async () => {
  const call = 'const root = app.getPath("userData");\n';
  const failing = await runScript({ "apps/desktop/src/main/settings/store.ts": `\n${call}` });
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /apps\/desktop\/src\/main\/settings\/store\.ts:2 .*userData/);
  const singleQuoted = await runScript({ "apps/desktop/src/main/x.ts": "app.getPath( 'userData' );\n" });
  assert.equal(singleQuoted.status, 1);
  const passing = await runScript({
    "apps/desktop/src/main/index.ts": call,
    "apps/desktop/src/main/app-paths.ts": call,
    "apps/desktop/src/main/other.ts": 'app.getPath("logs"); app.getPath("home");\n',
  });
  assert.equal(passing.status, 0, passing.stderr);
});

test("rule 3: dataRoot plus a layout literal in one join/resolve call fails", async () => {
  const failing = await runScript({ "packages/a/b/src/store.ts": 'import { join } from "node:path";\nconst p = join(dataRoot, "sessions", id);\n' });
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /packages\/a\/b\/src\/store\.ts:2 .*homePath/);
  const memberAndMultiline = await runScript({ "apps/desktop/src/main/a.ts": 'const p = resolve(\n  options.dataRoot,\n  "skills",\n);\n' });
  assert.equal(memberAndMultiline.status, 1);
  assert.match(memberAndMultiline.stderr, /apps\/desktop\/src\/main\/a\.ts:1 /);
  const nestedPath = await runScript({ "scripts/x.mjs": 'path.join(dataRoot, "harness/state", "x.json");\n' });
  assert.equal(nestedPath.status, 1);
});

test("rule 3: homePath calls, other strings and test files pass", async () => {
  const passing = await runScript({
    "packages/a/b/src/store.ts": [
      'const a = homePath(dataRoot, "sessions", id);',
      'const b = resolve(homePath(dataRoot, "skills"));',
      'const c = join(dataRoot, "host-admin");',
      'const d = join(home, "sessions");',
      'const e = join(workspaceRoot, "tmp", "dataRoot");',
      "// join(dataRoot, \"sessions\") in a comment would still be written with homePath",
      "",
    ].join("\n"),
    // 测试文件不查规则 3：夹具里常有自己拼的目录。
    "packages/a/b/src/test/store.test.ts": 'const p = join(dataRoot, "sessions");\n',
    "apps/desktop/scripts/check.test.mjs": 'const p = join(dataRoot, "sessions");\n',
  });
  assert.equal(passing.status, 0, passing.stderr);
});

test("rule 3 parser: ignores strings, comments and unbalanced input", () => {
  assert.deepEqual(findLayoutLiteralsInPathCalls('join(dataRoot, "sessions")', layoutValues), [1]);
  assert.deepEqual(findLayoutLiteralsInPathCalls('join("(", dataRoot, ")sessions")', layoutValues), []);
  assert.deepEqual(findLayoutLiteralsInPathCalls('join(dataRoot, /* "sessions" */ name)', layoutValues), []);
  assert.deepEqual(findLayoutLiteralsInPathCalls('join(dataRoot, "sessions"', layoutValues), []);
  assert.deepEqual(findLayoutLiteralsInPathCalls('const x = `${join(dataRoot, "tmp")}`;', layoutValues), [1]);
});

test("files outside the scan roots and node_modules/dist are not scanned", async () => {
  const ignored = await runScript({
    "docs/notes.ts": `"${OLD.sessions}"\n`,
    "packages/a/b/dist/x.js": `"${OLD.sessions}"\n`,
    "packages/a/b/node_modules/p/index.js": `"${OLD.sessions}"\n`,
    "apps/desktop/src/README.md": `${OLD.sessions}\n`,
  });
  assert.equal(ignored.status, 0, ignored.stderr);
  assert.deepEqual(checkFile("scripts/check-home-layout.mjs", `"${OLD.sessions}"`, layoutValues), []);
});

test("the repository itself passes", () => {
  const result = spawnSync(process.execPath, ["scripts/check-home-layout.mjs"], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /check:home-layout 通过/);
});
