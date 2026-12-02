import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { sha256 } from "../sandbox/fetch-nono.mjs";
import pinned from "./ripgrep-version.json" with { type: "json" };

export { pinned as ripgrepVersion };
// Upstream x64 is a static musl binary (runs on glibc too); arm64 is the GNU build.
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
  const folder = asset.file.replace(/\.tar\.gz$/, "");
  try {
    execFileSync("tar", ["-xzf", archive, "-C", work, `${folder}/rg`, `${folder}/COPYING`, `${folder}/LICENSE-MIT`, `${folder}/UNLICENSE`]);
    await mkdir(dirname(out), { recursive: true });
    await copyFile(join(work, folder, "rg"), out);
    await chmod(out, 0o755);
    for (const license of ["COPYING", "LICENSE-MIT", "UNLICENSE"]) await copyFile(join(work, folder, license), join(dirname(out), `ripgrep-${license}`));
  } finally { await rm(work, { recursive: true, force: true }); }
}
