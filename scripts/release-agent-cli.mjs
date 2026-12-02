import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fetchNono, readNonoVersion } from "./sandbox/fetch-nono.mjs";

import { fetchRipgrep, ripgrepVersion } from "./agent-cli/fetch-ripgrep.mjs";

// Only the public package names change; internal managed workspace names stay private.
const scope = process.env.ACTSPACE_NPM_SCOPE ?? "@actspace";
if (!/^@[a-z0-9][a-z0-9-]*$/.test(scope)) throw new Error("ACTSPACE_NPM_SCOPE must be an npm scope, e.g. @actspace");
const out = resolve("dist/agent-cli-release");
const managed = resolve("artifacts/agent-cli-managed/npm-release", `${process.platform}-${process.arch}`, "actspace-agent");
const run = (command, args) => execFileSync(command, args, { stdio: "inherit" });
const tarMetadataOptions = execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("bsdtar") ? ["--no-mac-metadata"] : [];
function archivePackage(archive, stage) {
  execFileSync("tar", [...tarMetadataOptions, "--exclude=._*", "--exclude=.DS_Store", "-czf", archive, "-C", resolve(stage, ".."), "package"], {
    stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
}
run("node", ["scripts/package-agent-cli.mjs", "--npm-release", "--out-dir", resolve(managed, "..") ]);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const manifest = JSON.parse(await readFile(join(managed, "package.json"), "utf8"));
const version = manifest.version;
const config = await readNonoVersion();
const optionalDependencies = {};
for (const arch of ["x64", "arm64"]) {
  const name = `${scope}/agent-cli-linux-${arch}`;
  optionalDependencies[name] = version;
  const stage = join(out, `linux-${arch}`, "package");
  await mkdir(join(stage, "bin"), { recursive: true });
  await fetchNono({ target: `linux-${arch}`, out: join(stage, "bin/nono"), config });
  await fetchRipgrep({ target: `linux-${arch}`, out: join(stage, "bin/rg") });
  await writeFile(join(stage, "package.json"), `${JSON.stringify({ name, version, license: "Apache-2.0", os: ["linux"], cpu: [arch], libc: ["glibc"], nonoVersion: config.version, ripgrepVersion: ripgrepVersion.version, files: ["bin"], exports: { "./bin/nono": "./bin/nono", "./bin/rg": "./bin/rg" } }, null, 2)}\n`);
  await cp("LICENSE", join(stage, "LICENSE"));
  archivePackage(join(out, `agent-cli-linux-${arch}-${version}.tgz`), stage);
}
const stage = join(out, "main", "package");
// Keep Cordis in its supported single vendor family, and keep npm from pruning the managed payload.
await cp(managed, join(stage, "vendor"), { recursive: true, dereference: true });
await mkdir(join(stage, "bin"), { recursive: true });
const launcher = (await readFile(join(managed, "bin/actspace-agent"), "utf8")).replace("../dist/cli.js", "../vendor/dist/cli.js");
await writeFile(join(stage, "bin/actspace-agent"), launcher, { mode: 0o755 });
await mkdir(join(stage, "scripts"), { recursive: true });
const installer = (await readFile("scripts/agent-cli/install.sh", "utf8")).replace("@actspace/agent-cli", `${scope}/agent-cli`);
await writeFile(join(stage, "scripts/install.sh"), installer, { mode: 0o755 });
await mkdir(join(stage, "vendor/scripts"), { recursive: true });
await writeFile(join(stage, "vendor/scripts/install.sh"), installer, { mode: 0o755 });
const { dependencies: _dependencies, devDependencies: _devDependencies, private: _private, scripts: _scripts, ...publicManifest } = manifest;
await writeFile(join(stage, "package.json"), `${JSON.stringify({ ...publicManifest, name: `${scope}/agent-cli`, main: "vendor/dist/cli.js", types: "vendor/dist/cli.d.ts", files: ["bin", "vendor", "scripts"], optionalDependencies, os: ["linux"], cpu: ["x64", "arm64"], libc: ["glibc"] }, null, 2)}\n`);
// A managed deployment already owns its complete dependency tree (with links materialized for npm extraction).
// Create npm's package/ tar layout directly so npm-pack's node_modules exclusion cannot drop it.
archivePackage(join(out, `agent-cli-${version}.tgz`), stage);
console.log(`Release archives: ${out} (scope ${scope}); no packages published.`);
