import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assemble, releaseNotes, sha256, targets, verifyWindowsSandbox } from "../desktop-release.mjs";

const copy = JSON.parse(await readFile(new URL("../desktop-release-notes.json", import.meta.url), "utf8"));
const log = await readFile(new URL("../../docs/releases/feature-release-notes.md", import.meta.url), "utf8");
const version = copy.version + "-rc.1";
const sha = "f".repeat(40);

test("release notes use the selected dated entry and include the real version", () => {
  for (const label of [version, copy.version]) {
    const notes = releaseNotes(label, "owner/repo", log, copy, []);
    assert.match(notes, /## 中文[\s\S]+#### 新功能[\s\S]+## English/);
    assert.ok(notes.includes("/compare/" + copy.previous + "...v" + label));
    assert.doesNotMatch(notes, /^### \d{4}-\d{2}-\d{2} —/m);
  }
  assert.throws(() => releaseNotes(version, "owner/repo", "", copy, []), /Missing/);
});

test("PR preflight validates the desktop version and both languages without build artifacts", () => {
  const result = spawnSync(process.execPath, ["scripts/desktop-release.mjs", "check-notes"], {
    cwd: new URL("../../", import.meta.url), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  for (const invalid of [{ version: "0.0.0" }, { date: "2000-01-01" }, { english: " " }, { previous: "" }]) {
    assert.throws(() => releaseNotes(version, "owner/repo", log, { ...copy, ...invalid }, []), assert.AssertionError);
  }
  const empty = "### " + copy.date + " — ActSpace " + copy.version + "\n\n";
  assert.throws(() => releaseNotes(version, "owner/repo", empty, copy, []), /Missing Chinese/);
});

async function fixture(t) {
  const dist = await mkdtemp(join(tmpdir(), "release-check-"));
  t.after(() => rm(dist, { recursive: true, force: true }));
  await writeFile(join(dist, "sbom.spdx.json"), "{}");
  for (const target of targets) {
    const [platform, arch] = target.split("-");
    const base = "actspace-desktop-" + target;
    const artifact = base + (platform === "windows" ? ".zip" : ".tar.gz");
    const dmg = platform === "darwin" ? base + ".dmg" : null;
    const checksums = {};
    for (const file of dmg ? [artifact, dmg] : [artifact]) {
      await writeFile(join(dist, file), "abc");
      checksums[file] = await sha256(join(dist, file));
    }
    await writeFile(join(dist, "release-manifest-" + target + ".json"), JSON.stringify({
      platform, arch, version, git_sha: sha, artifact, dmg_artifact: dmg,
      artifact_size_bytes: 3, dmg_artifact_size_bytes: dmg ? 3 : null, checksums, signature: "none", signed: false, notarized: false,
    }));
  }
  return { dist, run: (v = version, hash = sha, tag = "v" + v) => assemble(dist, v, hash, tag, "owner/repo", log, copy) };
}

test("release requires all four verified targets and publishes checksums for six binaries plus metadata", async t => {
  const { dist, run } = await fixture(t);
  await run();
  const lines = (await readFile(join(dist, "SHA256SUMS"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 8);
  assert.ok(lines.every(line => /^[a-f0-9]{64}  \S+$/.test(line)));
  await rm(join(dist, "release-manifest-windows-x64.json"));
  await assert.rejects(run(), { code: "ENOENT" });
});

test("release rejects relabelled RC builds, different commits, mismatched tags and same-size tampering", async t => {
  const { dist, run } = await fixture(t);
  await assert.rejects(run(copy.version), assert.AssertionError);
  await assert.rejects(run(version, "e".repeat(40)), assert.AssertionError);
  await assert.rejects(run(version, sha, "v1.0.0"), assert.AssertionError);
  await writeFile(join(dist, "actspace-desktop-windows-x64.zip"), "xyz");
  await assert.rejects(run(), /changed archive/);
});

test("release accepts only the expected archives and consistent signing metadata", async t => {
  const { dist, run } = await fixture(t);
  const extra = join(dist, "actspace-desktop-other.zip");
  await writeFile(extra, "extra");
  await assert.rejects(run(), /Unexpected release asset/);
  await rm(extra);
  const file = join(dist, "release-manifest-darwin-arm64.json");
  const record = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...record, signature: "ad-hoc", notarized: true }));
  await assert.rejects(run(), assert.AssertionError);
});

test("an offline Windows sandbox archive is checked before extraction and never replaced by a download", async t => {
  const root = await mkdtemp(join(tmpdir(), "sandbox 离线-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "prepare.mjs");
  await writeFile(script, await readFile(new URL("../prepare-windows-sandbox.mjs", import.meta.url)));
  const archive = join(root, "指定 软件包.tgz");
  await writeFile(archive, "incomplete");
  // No network or external tools are needed to reject an incomplete cache entry.
  const preload = join(root, "no-tools.mjs");
  await writeFile(preload, [
    'import cp from "node:child_process";',
    'import { syncBuiltinESMExports } from "node:module";',
    'cp.execFileSync = () => { throw new Error("Unexpected external command"); };',
    'syncBuiltinESMExports();',
  ].join("\n"));
  const result = spawnSync(process.execPath, ["--import", "./no-tools.mjs", script], {
    cwd: root, env: { ...process.env, ACTSPACE_MXC_ARCHIVE: archive },
    encoding: "utf8", windowsHide: true, timeout: 15000,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Error: MXC archive integrity mismatch/);
  assert.equal(await readFile(archive, "utf8"), "incomplete");
});

test("Windows archives must contain both sandbox executables, the generated hash and the MXC license", async t => {
  const root = await mkdtemp(join(tmpdir(), "sandbox-release-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, "dist");
  const app = join(root, "resources/app");
  const path = (dir, file) => join(dir, "sandbox-components/win32-x64", file);
  for (const dir of [dist, app]) {
    await mkdir(path(dir, ""), { recursive: true });
    for (const file of ["appcontainer.exe", "wxc-exec.exe", "LICENSE.md"]) await writeFile(path(dir, file), file);
    await writeFile(path(dir, "appcontainer.exe.sha256"), await sha256(path(dir, "appcontainer.exe")) + "\n");
  }
  await verifyWindowsSandbox(app, dist);
  for (const file of ["appcontainer.exe", "appcontainer.exe.sha256", "wxc-exec.exe", "LICENSE.md"]) {
    await rm(path(app, file));
    await assert.rejects(verifyWindowsSandbox(app, dist), { code: "ENOENT" });
    await writeFile(path(app, file), "replaced");
    await assert.rejects(verifyWindowsSandbox(app, dist), assert.AssertionError);
    await writeFile(path(app, file), await readFile(path(dist, file)));
  }
  // A stale checksum generated during compilation cannot bless an incorrect build.
  for (const dir of [dist, app]) await writeFile(path(dir, "appcontainer.exe.sha256"), "0".repeat(64));
  await assert.rejects(verifyWindowsSandbox(app, dist), /digest/i);
});
