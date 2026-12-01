import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "prune-deploy-dir.sh");
const runtimeDist = "node_modules/@actspace/runtime/dist";
const kept = [
  `${runtimeDist}/plugin-sources/filesystem-read/src/plugin.ts`,
  `${runtimeDist}/plugin-sources/filesystem-read/source.json`,
  `${runtimeDist}/package-sources/@actspace/shared/src/test/helper.ts`,
  `${runtimeDist}/plugin-types/node_modules/@actspace/shared/dist/index.d.ts`,
  `${runtimeDist}/plugin-types/node_modules/@types/node/test.d.ts`,
  `${runtimeDist}/plugin-types/node_modules/@types/node/test/reporters.d.ts`,
  `${runtimeDist}/plugin-types/lib/lib.es2022.d.ts`,
  `${runtimeDist}/plugin-types/tsconfig.json`,
  `${runtimeDist}/index.js`,
  "node_modules/other/lib/index.js",
];
const removed = [
  `${runtimeDist}/index.d.ts`,
  `${runtimeDist}/index.js.map`,
  "node_modules/other/lib/index.d.mts",
  "node_modules/other/test/fixture.js",
  "node_modules/other/lib/test/nested.js",
];

test("prune-deploy-dir removes declarations, maps and test dirs but keeps the three shipped source directories", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "actspace-prune-deploy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of [...kept, ...removed]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), `content of ${file}`);
  }
  execFileSync("bash", [script, root]);
  for (const file of kept) {
    assert.ok(existsSync(join(root, file)), `${file} should be kept`);
    assert.equal(readFileSync(join(root, file), "utf8"), `content of ${file}`);
  }
  for (const file of removed) assert.ok(!existsSync(join(root, file)), `${file} should be removed`);
  assert.ok(!existsSync(join(root, "node_modules/other/test")), "test directory should be removed");
});

test("prune-deploy-dir requires a directory argument", () => {
  assert.throws(() => execFileSync("bash", [script], { stdio: "pipe" }));
});
