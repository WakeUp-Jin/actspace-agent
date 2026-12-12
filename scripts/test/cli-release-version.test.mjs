import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("compiled CLI reports the adjacent release manifest in managed and npm layouts", async t => {
  const root = await mkdtemp(join(tmpdir(), "cli-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile("apps/cli/package.json", "utf8"));
  for (const [folder, version] of [["service", "3.4.5"], ["package/vendor", "7.8.9-rc.1"]]) {
    const dir = join(root, folder);
    await cp("apps/cli/dist", join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ ...manifest, version }));
    const output = execFileSync(process.execPath, ["dist/cli.js", "--version"], {
      cwd: dir, encoding: "utf8", env: { ...process.env, NODE_PATH: resolve("apps/cli/node_modules") },
    });
    assert.equal(output.split(" ")[1], version);
  }
});
