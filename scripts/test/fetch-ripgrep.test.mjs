import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fetchRipgrep, ripgrepVersion } from "../agent-cli/fetch-ripgrep.mjs";

test("Windows ripgrep extracts the pinned ZIP layout, executable and licenses under a Unicode path", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "搜索 组件 "));
  try {
    const asset = ripgrepVersion.assets["win32-x64"];
    assert.match(asset.file, /^ripgrep-[\d.]+-x86_64-pc-windows-msvc\.zip$/);
    assert.match(asset.binarySha256, /^[0-9a-f]{64}$/);
    const folder = asset.file.slice(0, -4);
    await mkdir(join(root, folder));
    const files = ["rg.exe", "COPYING", "LICENSE-MIT", "UNLICENSE"];
    for (const file of files) await writeFile(join(root, folder, file), file);
    const archive = join(root, asset.file);
    // Names relative to the working directory: tar.exe can't open an absolute path with characters outside the system code page.
    execFileSync(join(process.env.SystemRoot, "System32/tar.exe"), ["-a", "-cf", asset.file, folder], { cwd: root });
    const out = join(root, "service/bin/rg.exe");
    const config = { assets: { "win32-x64": {
      file: asset.file, sha256: createHash("sha256").update(await readFile(archive)).digest("hex"),
      binarySha256: createHash("sha256").update("rg.exe").digest("hex"),
    } } };
    await fetchRipgrep({ target: "win32-x64", out, config, cacheDir: root, download: () => assert.fail("cache miss") });
    assert.equal(await readFile(out, "utf8"), "rg.exe");
    for (const file of files.slice(1)) assert.equal(await readFile(join(root, "service/bin", "ripgrep-" + file), "utf8"), file);
    config.assets["win32-x64"].binarySha256 = "0".repeat(64);
    const rejected = join(root, "rejected/rg.exe");
    await assert.rejects(fetchRipgrep({ target: "win32-x64", out: rejected, config, cacheDir: root }), /executable hash mismatch/);
    await assert.rejects(readFile(rejected), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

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
