import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = join(repoRoot, "scripts", "package-evaluation-resources.mjs");

/** 按 `artifacts/agent-cli-managed` 的布局放好各架构的包，再对一个空的部署目录跑打包脚本。 */
async function run(t, archives) {
  const root = await mkdtemp(join(tmpdir(), "actspace-evaluation-resources-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const deploy = join(root, "deploy");
  for (const [arch, content] of Object.entries(archives)) {
    await mkdir(join(source, `linux-${arch}`), { recursive: true });
    await writeFile(join(source, `linux-${arch}`, "actspace-agent.tar.gz"), content);
  }
  return { deploy, result: spawnSync(process.execPath, [script, deploy, source], { encoding: "utf8" }) };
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
