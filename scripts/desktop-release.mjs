import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const targets = ["darwin-arm64", "darwin-x64", "linux-x64", "windows-x64"];
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + "\n");

export async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export function assetsFor(target, manifest, version, sha) {
  assert.ok(targets.includes(target));
  assert.equal(manifest.platform + "-" + manifest.arch, target);
  assert.equal(manifest.version, version);
  assert.equal(manifest.git_sha, sha);
  assert.ok(["none", "ad-hoc", "developer-id"].includes(manifest.signature));
  assert.equal(manifest.signed, manifest.signature === "developer-id");
  assert.equal(typeof manifest.notarized, "boolean");
  if (manifest.notarized) assert.equal(manifest.signed, true);
  const prefix = "actspace-desktop-" + target;
  const archive = prefix + (target === "windows-x64" ? ".zip" : ".tar.gz");
  assert.equal(manifest.artifact, archive);
  const dmg = target.startsWith("darwin-") ? prefix + ".dmg" : null;
  assert.equal(manifest.dmg_artifact, dmg);
  return dmg ? [archive, dmg] : [archive];
}

async function validateFiles(dist, target, version, sha) {
  const path = join(dist, "release-manifest-" + target + ".json");
  const manifest = await readJson(path);
  const files = assetsFor(target, manifest, version, sha);
  const checksums = {};
  for (const file of files) {
    const source = join(dist, file);
    const expected = file.endsWith(".dmg") ? manifest.dmg_artifact_size_bytes : manifest.artifact_size_bytes;
    assert.ok(expected > 0 && (await stat(source)).size === expected, "Unexpected size: " + file);
    checksums[file] = await sha256(source);
  }
  return { path, manifest, checksums };
}

export async function verifyWindowsSandbox(app, dist) {
  const directory = "sandbox-components/win32-x64";
  for (const name of ["wxc-exec.exe", "LICENSE.md", "appcontainer.exe", "appcontainer.exe.sha256"]) {
    const path = join(app, directory, name);
    assert.ok((await stat(path)).size > 0, "Empty Windows sandbox component: " + name);
    assert.equal(await sha256(path), await sha256(join(dist, directory, name)), "Changed Windows sandbox component: " + name);
  }
  const executable = join(app, directory, "appcontainer.exe");
  const digest = await readFile(executable + ".sha256", "utf8");
  assert.equal(digest.replace(/\r?\n$/, ""), await sha256(executable), "Invalid AppContainer digest");
}

async function verify(dist, version, sha) {
  const target = (process.platform === "win32" ? "windows" : process.platform) + "-" + process.arch;
  const { path, manifest, checksums } = await validateFiles(dist, target, version, sha);
  const unpacked = await mkdtemp(join(await realpath(tmpdir()), "actspace-"));
  try {
    const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
    execFileSync(tar, ["-xf", join(dist, manifest.artifact), "-C", unpacked], { stdio: "inherit" });
    const app = join(unpacked, process.platform === "darwin" ? "ActSpace.app/Contents/Resources/app" : "resources/app");
    assert.equal((await readJson(join(app, "package.json"))).version, version);
    const cli = createRequire(join(app, "service/dist/cli.js"));
    const runtime = createRequire(cli.resolve("@actspace/runtime"));
    for (const plugin of ["tool-pwsh", "sandbox-windows", "sandbox-appcontainer", "tool-shell"]) runtime.resolve("@actspace/" + plugin + "/plugin");
    if (process.platform === "win32") await verifyWindowsSandbox(app, dist);
    else assert.ok((await stat(join(app, "sandbox-components/bin/nono"))).size > 0, "Missing nono");
    if (manifest.dmg_artifact) execFileSync("hdiutil", ["verify", join(dist, manifest.dmg_artifact)]);
    execFileSync(process.execPath, ["--test", "scripts/test/platform.test.mjs"], {
      stdio: "inherit", env: { ...process.env, ACTSPACE_TEST_APP: unpacked },
    });
    await writeJson(path, { ...manifest, checksums });
  } finally {
    await rm(unpacked, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function releaseNotes(version, repository, log, copy, platforms) {
  assert.equal(copy.version, version.split("-")[0], "Prepare bilingual notes for this version");
  assert.match(copy.previous, /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/, "Missing previous release tag");
  assert.match(copy.date, /^\d{4}-\d{2}-\d{2}$/, "Missing release date");
  assert.ok(copy.english?.trim(), "Missing English release notes");
  const entry = log.replaceAll("\r\n", "\n").split(/^### /m).find(item =>
    item.startsWith(copy.date + " — ") && item.split("\n")[0].split(/\s+/).includes(copy.version));
  assert.ok(entry, "Missing user-facing changelog entry");
  const zh = entry.split(/^## /m)[0].split("\n").slice(1).join("\n").trim();
  assert.ok(zh, "Missing Chinese release notes");
  const signing = platforms.filter(item => item.platform === "darwin").map(item =>
    item.arch + " " + item.signature + (item.notarized ? " (notarized)" : " (not notarized)")).join(", ");
  return [
    "[中文](#中文) · [English](#english)",
    "## 中文", zh, "#### 其他变更", "- 新增 Windows、macOS、Linux 的会话恢复、命令取消与桌面启动回归检查。",
    "## English", copy.english,
    "[Full Changelog](https://github.com/" + repository + "/compare/" + copy.previous + "...v" + version + ")",
    "## 下载与启动 / Downloads",
    "- Windows 10+ x64 · Extract the complete ZIP and run `ActSpace.exe` (portable, unsigned).",
    "- macOS 13+ · Apple silicon: arm64, Intel: x64. Open the DMG and drag ActSpace.app to Applications. " + signing + ".",
    "- Linux x64 · Extract the tar.gz and run `./actspace`.",
    "Windows 便携包未签名。macOS 的 ad-hoc 表示临时签名，不能证明开发者身份。系统可能在首次打开时提示。",
    "请在下方 Assets 选择对应系统的应用包，用 SHA256SUMS 核对下载文件。GitHub 的 Source code 仅含源码。",
    "An ad-hoc signature has no Developer ID. Verify the application archives with SHA256SUMS. GitHub’s Source code links contain source files only.",
  ].join("\n\n") + "\n";
}

export async function assemble(dist, version, sha, tag, repository, log, copy) {
  assert.equal(tag, "v" + version);
  const platforms = [];
  const sums = [];
  for (const target of targets) {
    const { manifest, checksums } = await validateFiles(dist, target, version, sha);
    assert.deepEqual(manifest.checksums, checksums, "Missing verification or changed archive: " + target);
    platforms.push(manifest);
    for (const [file, hash] of Object.entries(checksums)) sums.push(hash + "  " + file);
  }
  const archives = (await readdir(dist)).filter(name => /^actspace-desktop-.*\.(tar\.gz|zip|dmg)$/.test(name));
  assert.deepEqual(archives.sort(), platforms.flatMap(item => Object.keys(item.checksums)).sort(), "Unexpected release asset");
  const notes = releaseNotes(version, repository, log, copy, platforms);
  await writeJson(join(dist, "release-manifest.json"), { tag, platforms });
  for (const file of ["release-manifest.json", "sbom.spdx.json"]) sums.push(await sha256(join(dist, file)) + "  " + file);
  await writeFile(join(dist, "SHA256SUMS"), sums.join("\n") + "\n");
  await writeFile(join(dist, "release-notes.md"), notes);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = await readJson("apps/desktop/package.json");
  const { RELEASE_SHA: sha = process.env.GITHUB_SHA, RELEASE_TAG, GITHUB_REPOSITORY } = process.env;
  const command = process.argv[2];
  if (command !== "check-notes") assert.match(sha, /^[0-9a-f]{40}$/);
  if (command === "verify") await verify("dist", version, sha);
  else if (command === "notes" || command === "check-notes") {
    const log = await readFile("docs/releases/feature-release-notes.md", "utf8");
    const copy = await readJson("scripts/desktop-release-notes.json");
    if (command === "check-notes") releaseNotes(version, GITHUB_REPOSITORY, log, copy, []);
    else await assemble("dist", version, sha, RELEASE_TAG, GITHUB_REPOSITORY, log, copy);
  } else throw new Error("Expected verify, notes or check-notes");
}
