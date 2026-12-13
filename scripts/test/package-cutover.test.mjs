import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, copyFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("cutover distinguishes workspace plugins from package-local paths in the same file", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-cutover-"));
  try {
    await mkdir(join(root, "scripts"));
    const script = join(root, "scripts/check-package-cutover.mjs");
    await copyFile("scripts/check-package-cutover.mjs", script);
    const coverage = join(root, "scripts/scale-test-coverage.json");
    const local = ["packages/host/agent-host/src/plugins/subagents.ts", "apps/site/src/plugins/view.ts"];
    for (const legacy of [null, "/plugins/old/index.ts", "plugins/old/index.ts", "\\plugins\\old", "../plugins/old"]) {
      await writeFile(coverage, JSON.stringify(legacy ? [...local, legacy] : local));
      const result = spawnSync(process.execPath, [script, "--strict"], { encoding: "utf8" });
      assert.equal(result.status, legacy ? 1 : 0, result.stdout + result.stderr);
      assert.ok(result.stdout.includes(`genericPlugins: ${legacy ? 1 : 0}`));
      if (legacy) assert.match(result.stdout, /scripts\/scale-test-coverage\.json/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cutover ignores generated Astro caches but rejects retired production imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-cutover-"));
  const check = () => spawnSync(process.execPath, [join(root, "scripts/check-package-cutover.mjs"), "--strict"], { encoding: "utf8" });
  try {
    await mkdir(join(root, "scripts"));
    await copyFile("scripts/check-package-cutover.mjs", join(root, "scripts/check-package-cutover.mjs"));
    await mkdir(join(root, "apps/site/.astro"), { recursive: true });
    await writeFile(join(root, "apps/site/.astro/content.json"), '{"path":"/eval"}');
    await writeFile(join(root, "apps/site/migration.json"), '{"asset":"/evaluation/image.png"}');
    await writeFile(join(root, "apps/site/local.ts"), 'import "../plugins/plugin-switches";');
    // Package names in prose must not consume later lines and invent deep imports.
    await writeFile(join(root, "apps/site/prose.ts"), '// @actspace/runtime build first\n// packages/fs/tool-fs-read/src/manifest.ts\n');
    await mkdir(join(root, "packages/harness-evolution/harness-repo/src"), { recursive: true });
    const allowed = join(root, "packages/harness-evolution/harness-repo/src/read.ts");
    await writeFile(allowed, 'const path = "bundles/weather/plugins/tools/plugin.ts";');
    assert.equal(check().status, 0);
    // A category exception must not exempt retired imports in the same file.
    await writeFile(allowed, 'import "@actspace/agent-runtime";');
    assert.equal(check().status, 1);
    await rm(allowed);
    for (const [name, source] of [
      ["command.ts", 'const command = "/eval";'],
      ["retired.ts", 'import "@actspace/agent-core";'],
      ["monolith.mjs", 'import "@actspace/agent-runtime";'],
      ["plugins.ts", 'const path = "/plugins/legacy/plugin.ts";'],
      ["workspace.ts", 'import "../../plugins/legacy/plugin.ts";'],
      ["bare.ts", 'import "plugins/legacy/plugin.ts";'],
      ["dynamic.ts", 'const load = () => import("plugins/legacy/plugin.ts");'],
      ["template.ts", 'const path = `${root}/plugins/legacy/plugin.ts`;'],
      ["package-deep.ts", 'import "@actspace/shared/src/index";'],
      ["deep.ts", 'import "../../packages/agent-runtime/src/index";'],
    ]) {
      const path = join(root, "apps/site", name);
      await writeFile(path, source);
      const result = check();
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, new RegExp(name.replace('.', '\\.')));
      await rm(path);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
