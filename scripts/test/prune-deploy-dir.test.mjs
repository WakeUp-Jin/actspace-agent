import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm, symlink, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { posixShell } from "../run-bash.mjs";

const { bash, env } = posixShell();
const shellPath = path => path.split(sep).join("/");
const script = join(dirname(fileURLToPath(import.meta.url)), "..", "prune-deploy-dir.sh");
const prune = (...args) => execFileSync(bash, [script, ...args].map(shellPath), { env, stdio: "pipe" });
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
  prune(root);
  for (const file of kept) {
    assert.ok(existsSync(join(root, file)), `${file} should be kept`);
    assert.equal(readFileSync(join(root, file), "utf8"), `content of ${file}`);
  }
  for (const file of removed) assert.ok(!existsSync(join(root, file)), `${file} should be removed`);
  assert.ok(!existsSync(join(root, "node_modules/other/test")), "test directory should be removed");
});

test("prune-deploy-dir removes broken and source-only self-links before signing", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "actspace-link-prune-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const links = ["node_modules/.pnpm/node_modules/@actspace/desktop", "service/node_modules/.pnpm/node_modules/@actspace/agent-cli"];
  for (const link of links) {
    await mkdir(dirname(join(root, link)), { recursive: true });
    await symlink("missing-workspace", join(root, link));
  }
  const other = join(root, "unrelated");
  await symlink("missing", other);
  prune(root);
  for (const link of links) await assert.rejects(lstat(join(root, link)), { code: "ENOENT" });
  assert.ok((await lstat(other)).isSymbolicLink());
  await symlink(".", join(root, links[0]));
  const cli = join(root, "apps/cli");
  await mkdir(cli, { recursive: true });
  await symlink(cli, join(root, links[1]));
  assert.ok(existsSync(join(root, links[1])));
  prune(root);
  assert.ok((await lstat(join(root, links[0]))).isSymbolicLink());
  await assert.rejects(lstat(join(root, links[1])), { code: "ENOENT" });
  assert.ok(existsSync(cli));
});

test("prune-deploy-dir requires a directory argument", () => {
  assert.throws(() => prune(), /usage: prune-deploy-dir\.sh/);
});

test("release package ships the standalone actspace command at the entrance's resources path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "actspace-command-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = dirname(dirname(script));
  const cli = join(repo, "packages/local-entrance/actspace-cli");
  execFileSync(process.execPath, ["build.mjs"], { cwd: cli });
  const release = readFileSync(join(repo, "scripts/release-package.sh"), "utf8");
  const fragment = release.slice(release.indexOf('phase "bundle actspace command"'), release.indexOf('phase "prepare evaluation resources"'));
  assert.ok(fragment.includes('pnpm --filter @actspace/actspace-cli build'));
  execFileSync(bash, ["-c", `phase() { :; }; pnpm() { :; }; repo_root="$1"; deploy_dir="$2"; ${fragment}`, "test", shellPath(repo), shellPath(root)], { env });
  const bin = join(root, "actspace-cli/bin");
  for (const name of ["actspace", "actspace.cmd", "actspace.mjs"]) assert.ok(existsSync(join(bin, name)), name);
  assert.equal(execFileSync(process.execPath, [join(bin, "actspace.mjs"), "--version"], { encoding: "utf8" }), "0.1.0\n");
});

test("Windows Host deploy retries a cold cache without deleting the desktop tree", async t => {
  const root = await mkdtemp(join(tmpdir(), "actspace-deploy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const release = readFileSync(join(dirname(script), "release-package.sh"), "utf8");
  const fragment = release.slice(release.indexOf('phase "deploy production dependencies"'), release.indexOf('phase "bundle actspace command"'));
  execFileSync(bash, ["-ec", `
    platform=windows
    deploy_dir="$1/app"
    phase() { :; }
    pnpm() {
      local dest="\${!#}"
      [[ "$dest" == build ]] && return 0
      [[ "$*" == *--config.node-linker=hoisted* ]] || exit 2
      if [[ "$dest" == "$deploy_dir" ]]; then
        mkdir -p "$dest" && touch "$dest/desktop"
      elif [[ "$*" == *--offline* ]]; then
        mkdir -p "$dest" && touch "$dest/partial"
        return 1
      else
        [[ ! -e "$dest/partial" && -f "$deploy_dir/desktop" ]] || exit 3
        mkdir -p "$dest" && touch "$dest/cli" "$dest/plugin-check.sh"
      fi
    }
    ${fragment}
  `, "test", shellPath(root)], { env, stdio: "pipe" });
  assert.ok(existsSync(join(root, "app/service/cli")));
  assert.ok(existsSync(join(root, "app/desktop")));
  assert.ok(!existsSync(join(root, "app/service/partial")));
  const launcher = await lstat(join(root, "app/service/plugin-check.sh"));
  if (process.platform !== "win32") assert.equal(launcher.mode & 0o777, 0o755);
});
