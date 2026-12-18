import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fetchUv, parseArgs, readUvVersion, uvExecutableName, uvTarget } from "../evaluation/fetch-uv.mjs";

const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
const posixFixture = "#!/bin/sh\necho 'uv 0.0.0-test'\n";

async function verifyPosixFixture(out) {
  assert.equal(await readFile(out, "utf8"), posixFixture);
  if (process.platform !== "win32") {
    assert.equal((await stat(out)).mode & 0o777, 0o755);
    assert.match(execFileSync(out, { encoding: "utf8" }), /uv 0\.0\.0-test/);
  }
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "actspace-fetch-uv-"));
  // Same layout as the official archives: tar.gz has a folder, zip has the files at the top.
  await mkdir(join(dir, "pkg", "uv-test"), { recursive: true });
  await writeFile(join(dir, "pkg", "uv-test", "uv"), posixFixture);
  await writeFile(join(dir, "pkg", "uv-test", "uvx"), "other");
  const archive = join(dir, "uv-test.tar.gz");
  execFileSync(tar, ["-czf", archive, "-C", join(dir, "pkg"), "uv-test"]);
  await writeFile(join(dir, "pkg", "uv.exe"), "MZ-test");
  await writeFile(join(dir, "pkg", "uvx.exe"), "other");
  const zip = join(dir, "uv-test.zip");
  execFileSync(tar, ["-a", "-cf", zip, "-C", join(dir, "pkg"), "uv.exe", "uvx.exe"]);
  const hash = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");
  const config = {
    version: "0.0.0-test",
    releaseUrl: "https://example.invalid",
    assets: {
      "darwin-arm64": { file: "uv-test.tar.gz", sha256: await hash(archive) },
      "win32-x64": { file: "uv-test.zip", sha256: await hash(zip) },
    },
  };
  return { dir, archive, zip, config };
}

test("pins all five supported builds with valid hashes", async () => {
  const config = await readUvVersion();
  assert.equal(config.version, "0.11.3");
  assert.deepEqual(Object.keys(config.assets).sort(), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]);
  assert.equal(config.assets["darwin-arm64"].file, "uv-aarch64-apple-darwin.tar.gz");
  assert.equal(config.assets["win32-x64"].file, "uv-x86_64-pc-windows-msvc.zip");
  assert.equal(uvTarget("linux", "x64"), "linux-x64");
  assert.equal(uvExecutableName("win32-x64"), "uv.exe");
  assert.equal(uvExecutableName("darwin-arm64"), "uv");
});

test("installs the binary from a verified archive and reuses the cache", async () => {
  const { dir, archive, config } = await fixture();
  try {
    const downloads = [];
    const download = async (url, file) => { downloads.push(url); await copyFile(archive, file); };
    const out = join(dir, "dist", "uv");
    const cacheDir = join(dir, "cache");
    await fetchUv({ target: "darwin-arm64", out, config, cacheDir, download });
    assert.deepEqual(downloads, ["https://example.invalid/uv-test.tar.gz"]);
    await verifyPosixFixture(out);
    await fetchUv({ target: "darwin-arm64", out, config, cacheDir, download });
    assert.equal(downloads.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("takes uv.exe out of the Windows zip", async () => {
  const { dir, zip, config } = await fixture();
  try {
    const download = async (_url, file) => { await copyFile(zip, file); };
    const out = join(dir, "dist", "uv.exe");
    await fetchUv({ target: "win32-x64", out, config, cacheDir: join(dir, "cache"), download });
    assert.equal(await readFile(out, "utf8"), "MZ-test");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("deletes a download whose hash does not match and fails", async () => {
  const { dir, config } = await fixture();
  try {
    const cacheDir = join(dir, "cache");
    const download = async (_url, file) => { await writeFile(file, "tampered"); };
    await assert.rejects(fetchUv({ target: "darwin-arm64", out: join(dir, "out", "uv"), config, cacheDir, download }), /hash mismatch/);
    await assert.rejects(stat(join(cacheDir, "uv-test.tar.gz.partial")), /ENOENT/);
    await assert.rejects(stat(join(cacheDir, "uv-test.tar.gz")), /ENOENT/);
    await assert.rejects(stat(join(dir, "out", "uv")), /ENOENT/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("downloads again when the cached archive is corrupted", async () => {
  const { dir, archive, config } = await fixture();
  try {
    const cacheDir = join(dir, "cache");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "uv-test.tar.gz"), "corrupted");
    let downloads = 0;
    const download = async (_url, file) => { downloads += 1; await copyFile(archive, file); };
    const out = join(dir, "out", "uv");
    await fetchUv({ target: "darwin-arm64", out, config, cacheDir, download });
    assert.equal(downloads, 1);
    await verifyPosixFixture(out);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("rejects a malformed config", async () => {
  await assert.rejects(readUvVersion({ version: "1", releaseUrl: "u" }), /invalid/);
  await assert.rejects(readUvVersion({ version: "1", releaseUrl: "u", assets: { "darwin-arm64": { file: "a/b.tgz", sha256: "0".repeat(64) } } }), /invalid asset for darwin-arm64/);
  await assert.rejects(readUvVersion({ version: "1", releaseUrl: "u", assets: { "darwin-arm64": { file: "a.tgz", sha256: "abc" } } }), /invalid asset for darwin-arm64/);
});

test("fails for a platform that has no pinned build", async () => {
  const { dir, config } = await fixture();
  try {
    await assert.rejects(fetchUv({ target: "linux-x64", out: join(dir, "x"), config, cacheDir: join(dir, "cache"), download: async () => {} }), /No pinned uv build for linux-x64/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("parses arguments strictly", () => {
  assert.deepEqual(parseArgs(["--target", "linux-x64", "--out", "/tmp/uv"]), { all: false, target: "linux-x64", out: "/tmp/uv" });
  assert.deepEqual(parseArgs(["--all"]), { all: true, target: undefined, out: undefined });
  assert.throws(() => parseArgs(["--all", "--out", "/tmp/uv"]), /cannot be combined/);
  assert.throws(() => parseArgs(["--target"]), /needs a value/);
  assert.throws(() => parseArgs(["--bogus"]), /Unknown argument/);
});
