import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fetchRipgrep, ripgrepVersion } from "../agent-cli/fetch-ripgrep.mjs";

test("ripgrep pinned download is verified, cached, executable, licensed; tampering fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "actspace-rg-test-"));
  try {
    assert.equal(ripgrepVersion.version, "14.1.1");
    const folder = "ripgrep-test";
    await mkdir(join(root, folder));
    for (const file of ["rg", "COPYING", "LICENSE-MIT", "UNLICENSE"]) await writeFile(join(root, folder, file), file);
    const archive = join(root, `${folder}.tar.gz`);
    execFileSync("tar", ["-czf", archive, "-C", root, folder]);
    const config = { version: "test", releaseUrl: "https://example.invalid", assets: { "linux-x64": { file: `${folder}.tar.gz`, sha256: createHash("sha256").update(await readFile(archive)).digest("hex") } } };
    const out = join(root, "bin/rg");
    let downloads = 0;
    const options = { target: "linux-x64", out, config, cacheDir: join(root, "cache"), download: async (_url, file) => { downloads++; await copyFile(archive, file); } };
    await fetchRipgrep(options);
    await fetchRipgrep(options);
    assert.equal(downloads, 1);
    assert.equal(await readFile(out, "utf8"), "rg");
    if (process.platform !== "win32") assert.equal((await stat(out)).mode & 0o777, 0o755);
    assert.equal(await readFile(join(root, "bin/ripgrep-LICENSE-MIT"), "utf8"), "LICENSE-MIT");
    await rm(options.cacheDir, { recursive: true });
    await assert.rejects(fetchRipgrep({ ...options, download: async (_url, file) => writeFile(file, "bad") }), /hash mismatch/);
    await assert.rejects(stat(join(options.cacheDir, `${folder}.tar.gz.partial`)), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});
