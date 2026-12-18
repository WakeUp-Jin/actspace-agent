import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { sha256 } from "../sandbox/fetch-nono.mjs";
import pinned from "./ripgrep-version.json" with { type: "json" };

export { pinned as ripgrepVersion };
// Linux ships tarballs. The Windows build is an MSVC x64 ZIP with an rg.exe entry.
export async function fetchRipgrep({ target, out, config = pinned, cacheDir = resolve(".cache/agent-cli/ripgrep"), download = (url, file) => execFileSync("curl", ["-fsSL", "--retry", "3", "-o", file, url], { stdio: "inherit" }) }) {
  const asset = config.assets[target];
  if (!asset || !/^[a-f0-9]{64}$/.test(asset.sha256) || asset.file.includes("/")) throw new Error(`Invalid ripgrep asset: ${target}`);
  const archive = join(cacheDir, asset.file);
  if (await sha256(archive).catch(() => undefined) !== asset.sha256) {
    await mkdir(cacheDir, { recursive: true });
    const partial = `${archive}.partial`;
    await rm(partial, { force: true });
    await download(`${config.releaseUrl}/${asset.file}`, partial);
    if (await sha256(partial) !== asset.sha256) {
      await rm(partial, { force: true });
      throw new Error(`ripgrep archive hash mismatch: ${asset.file}`);
    }
    await rename(partial, archive);
  }
  const work = await mkdtemp(join(tmpdir(), "actspace-rg-"));
  const windows = target === "win32-x64";
  const folder = asset.file.replace(/(?:\.tar\.gz|\.zip)$/, "");
  const binary = windows ? "rg.exe" : "rg";
  const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
  try {
    execFileSync(tar, [windows ? "-xf" : "-xzf", archive, "-C", work, `${folder}/${binary}`, `${folder}/COPYING`, `${folder}/LICENSE-MIT`, `${folder}/UNLICENSE`], { windowsHide: true });
    const source = join(work, folder, binary);
    if (windows && await sha256(source) !== asset.binarySha256) throw new Error("Windows ripgrep executable hash mismatch");
    await mkdir(dirname(out), { recursive: true });
    await copyFile(source, out);
    if (!windows) await chmod(out, 0o755);
    for (const license of ["COPYING", "LICENSE-MIT", "UNLICENSE"]) await copyFile(join(work, folder, license), join(dirname(out), `ripgrep-${license}`));
  } finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = `${process.platform}-${process.arch}`;
  const out = process.argv[2];
  if (!out) throw new Error("Usage: node scripts/agent-cli/fetch-ripgrep.mjs <output executable>");
  await fetchRipgrep({ target, out: resolve(out) });
  console.log(`ripgrep ${pinned.version} (${target}) -> ${out}`);
}
