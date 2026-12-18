import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import pinned from "./uv-version.json" with { type: "json" };
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const CACHE_DIR = join(root, ".cache", "evaluation", "uv");

/** `<process.platform>-<process.arch>`, the key used in uv-version.json and dist/evaluation/uv. */
export function uvTarget(platform = process.platform, arch = process.arch) { return `${platform}-${arch}`; }

/** File name of the uv executable for a target; only Windows differs. */
export function uvExecutableName(target) { return target.startsWith("win32-") ? "uv.exe" : "uv"; }

/** The pinned release is imported as a module, so the download URL never derives from a file read at runtime. */
export async function readUvVersion(config = pinned) {
  if (typeof config.version !== "string" || typeof config.releaseUrl !== "string" || !config.assets || typeof config.assets !== "object") {
    throw new Error("uv-version.json is invalid.");
  }
  for (const [target, asset] of Object.entries(config.assets)) {
    if (typeof asset?.file !== "string" || asset.file.includes("/") || !/^[a-f0-9]{64}$/.test(asset?.sha256 ?? "")) throw new Error(`uv-version.json has an invalid asset for ${target}.`);
  }
  return config;
}

export async function sha256(file) { return createHash("sha256").update(await readFile(file)).digest("hex"); }

/**
 * Installs the pinned uv for `target` at `out`. The archive is cached by file name and re-verified on every use;
 * a download whose hash does not match is deleted and the call fails.
 */
export async function fetchUv({ target, out, config, cacheDir = CACHE_DIR, download = curlDownload }) {
  const asset = config.assets[target];
  if (!asset) throw new Error(`No pinned uv build for ${target}.`);
  const archive = join(cacheDir, asset.file);
  if (await sha256(archive).catch(() => null) !== asset.sha256) {
    await rm(archive, { force: true });
    await mkdir(cacheDir, { recursive: true });
    const partial = `${archive}.partial`;
    await rm(partial, { force: true });
    await download(`${config.releaseUrl}/${asset.file}`, partial);
    const actual = await sha256(partial);
    if (actual !== asset.sha256) {
      await rm(partial, { force: true });
      throw new Error(`uv archive hash mismatch for ${asset.file}: expected ${asset.sha256}, got ${actual}.`);
    }
    await rename(partial, archive);
  }
  const executable = uvExecutableName(target);
  const work = await mkdtemp(join(tmpdir(), "actspace-uv-"));
  try {
    let extracted;
    if (asset.file.endsWith(".zip")) {
      // bsdtar reads zip. On Windows, `tar` on PATH may be Git's GNU tar, which cannot read zip and treats `D:\…` as a remote host.
      execFileSync(TAR, ["-xf", archive, "-C", work, executable]);
      extracted = join(work, executable);
    } else {
      const folder = asset.file.replace(/\.tar\.gz$/, "");
      execFileSync(TAR, ["-xzf", archive, "-C", work, `${folder}/${executable}`]);
      extracted = join(work, folder, executable);
    }
    await mkdir(dirname(out), { recursive: true });
    await copyFile(extracted, out);
    await chmod(out, 0o755);
  } finally { await rm(work, { recursive: true, force: true }); }
  return { target, out, version: config.version };
}

/** The system bsdtar on Windows 10+; `tar` from PATH elsewhere. */
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/** curl honours https_proxy, which Node's fetch does not. */
function curlDownload(url, file) { execFileSync("curl", ["-fsSL", "--retry", "3", "-o", file, url], { stdio: "inherit" }); }

export function parseArgs(argv) {
  const options = { all: false, target: undefined, out: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--all") options.all = true;
    else if (arg === "--target" || arg === "--out") {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} needs a value.`);
      options[arg.slice(2)] = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.all && (options.target || options.out)) throw new Error("--all cannot be combined with --target or --out.");
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseArgs(process.argv.slice(2));
  const config = await readUvVersion();
  const targets = options.all ? Object.keys(config.assets) : [options.target ?? uvTarget()];
  for (const target of targets) {
    const out = resolve(options.out ?? join(root, "dist", "evaluation", "uv", target, uvExecutableName(target)));
    await fetchUv({ target, out, config });
    console.log(`uv ${config.version} (${target}) -> ${out}`);
  }
}
