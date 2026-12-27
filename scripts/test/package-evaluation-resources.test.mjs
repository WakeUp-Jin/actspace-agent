import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { posixShell } from "../run-bash.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = join(repoRoot, "scripts", "package-evaluation-resources.mjs");

/** 按 `artifacts/agent-cli-managed` 的布局放好各架构的包，再对一个空的部署目录跑打包脚本。 */
async function run(t, archives) {
  const root = await mkdtemp(join(tmpdir(), "actspace-evaluation-resources-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const deploy = join(root, "deploy");
  await writeArchives(source, archives);
  return { deploy, result: spawnSync(process.execPath, [script, deploy, source], { encoding: "utf8" }) };
}

async function writeArchives(source, archives) {
  for (const [arch, content] of Object.entries(archives)) {
    await mkdir(join(source, `linux-${arch}`), { recursive: true });
    await writeFile(join(source, `linux-${arch}`, "actspace-agent.tar.gz"), content);
  }
}

test("the installer gets one evaluation CLI archive shared by both architectures, plus the adapter", async t => {
  const { deploy, result } = await run(t, { arm64: "portable", x64: "portable" });
  assert.equal(result.status, 0, result.stderr);
  const files = (await readdir(join(deploy, "evaluation"), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(join(deploy, "evaluation").length + 1).split("\\").join("/"));
  assert.deepEqual(files.sort(), ["actspace_agent.py", "agent-cli-managed/actspace-agent.tar.gz"]);
  assert.equal(await readFile(join(deploy, "evaluation/agent-cli-managed/actspace-agent.tar.gz"), "utf8"), "portable");
  const adapter = await readFile(join(repoRoot, "packages/harness-evolution/harness-evaluation/actspace_agent.py"), "utf8");
  assert.equal(await readFile(join(deploy, "evaluation/actspace_agent.py"), "utf8"), adapter);
});

test("packaging stops when the two architectures' archives differ", async t => {
  const { deploy, result } = await run(t, { arm64: "built yesterday", x64: "built today" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /内容不一样.*pnpm package:agent-cli --linux-portable/);
  assert.ok(!existsSync(join(deploy, "evaluation/agent-cli-managed/actspace-agent.tar.gz")));
});

for (const [present, missing] of [["arm64", "x64"], ["x64", "arm64"]]) {
  test(`packaging names the missing ${missing} archive`, async t => {
    const { deploy, result } = await run(t, { [present]: "portable" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`缺少 Linux ${missing} 评估命令行包`));
    assert.ok(!existsSync(join(deploy, "evaluation/agent-cli-managed/actspace-agent.tar.gz")));
  });
}

// 在隔离目录运行真实的 release 入口。用 pnpm 替身记录调用，在桌面构建开始时停止。
async function preflight(t, { custom = false, archives = {}, fail = false, prebuilt = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "actspace-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, custom ? "external archives" : "artifacts/agent-cli-managed");
  await mkdir(join(root, "scripts"));
  await mkdir(join(root, "apps/desktop"), { recursive: true });
  await writeFile(join(root, "apps/desktop/package.json"), "{}");
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "dist/previous"), "previous build");
  for (const file of ["release-package.sh", "package-evaluation-resources.mjs"])
    await copyFile(join(repoRoot, "scripts", file), join(root, "scripts", file));
  await writeArchives(source, archives);
  // Simulate Git Bash tar's rejection of drive-qualified archives on POSIX CI too.
  await writeFile(join(root, "scripts/tar"), `#!/bin/sh
if [ "$1" = -tzf ] && [ "$2" != actspace-agent.tar.gz ]; then
  echo "expected the archive basename, got $2" >&2
  exit 1
fi
exec "$REAL_TAR" "$@"
`, { mode: 0o755 });
  const { bash, env } = posixShell();
  const result = spawnSync(bash, ["-c", `
    export REAL_TAR="$(command -v tar)"
    export PATH="$PWD/scripts:$PATH"
    uname() { if [[ "$1" == -s ]]; then echo Darwin; else echo arm64; fi; }
    make_archives() {
      local base="$1"
      mkdir -p actspace-agent/bin actspace-agent/dist "$base/linux-arm64" "$base/linux-x64"
      touch actspace-agent/bin/actspace-agent actspace-agent/dist/cli.js
      tar -czf "$base/linux-arm64/actspace-agent.tar.gz" actspace-agent
      cp "$base/linux-arm64/actspace-agent.tar.gz" "$base/linux-x64/"
    }
    pnpm() {
      echo "called $*"
      [[ "$1" == package:agent-cli ]] || return 77
      [[ "$*" == *--linux-portable* ]] || return 78
      [[ "$FAIL" != yes ]] || return 79
      while [[ "$1" != --out-dir ]]; do shift; done
      make_archives "$(dirname "$2")"
    }
    if [[ "$PREBUILT" == yes ]]; then make_archives "external archives"; fi
    source scripts/release-package.sh
  `], {
    cwd: root, encoding: "utf8",
    env: {
      ...env, RELEASE_SHA: "test", ACTSPACE_EVALUATION_CLI_ROOT: custom ? source : "",
      FAIL: fail ? "yes" : "no", PREBUILT: prebuilt ? "yes" : "no",
    },
  });
  return { ...result, previous: existsSync(join(root, "dist/previous")) };
}

test("macOS local updates build a portable CLI before starting the desktop build", async t => {
  const result = await preflight(t);
  assert.equal(result.status, 77, result.stderr);
  assert.match(result.stdout, /called package:agent-cli .*--linux-portable.*\ncalled --filter @actspace\/desktop build:after-cli/);
});

test("a complete custom pair uses the normal desktop build without regenerating the CLI", async t => {
  const result = await preflight(t, { custom: true, prebuilt: true });
  assert.equal(result.status, 77, result.stderr);
  assert.equal(result.stdout.trim(), "called --filter @actspace/desktop build");
});

test("failed automatic preparation preserves the previous desktop build", async t => {
  const result = await preflight(t, { fail: true });
  assert.equal(result.status, 79, result.stderr);
  assert.equal(result.previous, true);
  assert.doesNotMatch(result.stdout, /@actspace\/desktop/);
});

test("missing custom, mismatched, empty and corrupt archives fail before cleanup without running pnpm", async t => {
  for (const options of [
    { custom: true },
    { archives: { arm64: "a", x64: "b" } },
    { archives: { arm64: "", x64: "" } },
    { archives: { arm64: "broken", x64: "broken" } },
  ]) {
    const result = await preflight(t, options);
    assert.notEqual(result.status, 0);
    assert.equal(result.previous, true, result.stderr);
    assert.doesNotMatch(result.stdout, /called /);
  }
});
