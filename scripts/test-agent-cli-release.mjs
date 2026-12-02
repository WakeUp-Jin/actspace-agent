import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const release = resolve("dist/agent-cli-release");
const archives = (await readdir(release)).filter(name => name.endsWith(".tgz"));
assert.equal(archives.length, 3);
const work = await mkdtemp(join(tmpdir(), "actspace-release-smoke-"));
const packages = new Map();
let server;
try {
  for (const [index, file] of archives.entries()) {
    // Python reads raw archive members; macOS tar can silently consume AppleDouble entries.
    const metadataEntries = JSON.parse(execFileSync("python3", ["-I", "-c", `
import json, posixpath, sys, tarfile
with tarfile.open(sys.argv[1], "r:gz") as archive:
    print(json.dumps([entry.name for entry in archive if posixpath.basename(entry.name.rstrip("/")).startswith("._") or posixpath.basename(entry.name.rstrip("/")) == ".DS_Store"]))
`, join(release, file)], { encoding: "utf8" }));
    assert.deepEqual(metadataEntries, [], `${file} contains macOS metadata`);
    const dir = join(work, String(index));
    execFileSync("mkdir", ["-p", dir]);
    execFileSync("tar", ["-xzf", join(release, file), "-C", dir]);
    const root = join(dir, "package");
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    packages.set(manifest.name, { manifest, file });
    if (manifest.nonoVersion) {
      assert.equal(manifest.nonoVersion, "0.80.0");
      assert.deepEqual(manifest.os, ["linux"]); assert.deepEqual(manifest.libc, ["glibc"]);
      assert.equal(manifest.ripgrepVersion, "14.1.1");
      for (const name of ["nono", "rg"]) {
        const binary = await readFile(join(root, `bin/${name}`));
        assert.equal(binary.subarray(0, 4).toString("hex"), "7f454c46");
        assert.equal(binary.readUInt16LE(18), manifest.cpu[0] === "x64" ? 62 : 183);
        assert.equal((await stat(join(root, `bin/${name}`))).mode & 0o777, 0o755);
      }
    } else {
      assert.equal(Object.keys(manifest.optionalDependencies).length, 2);
      assert.ok((await readFile(join(root, "scripts/install.sh"), "utf8")).includes(manifest.name));
    }
  }
  server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(req.url.split("?")[0]);
      if (path.startsWith("/tarballs/")) { res.end(await readFile(join(release, path.slice("/tarballs/".length)))); return; }
      const pkg = packages.get(path.slice(1));
      if (!pkg) { res.writeHead(404); res.end('{}'); return; }
      const manifest = { ...pkg.manifest, dist: { tarball: `${registry}/tarballs/${pkg.file}` } };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ name: manifest.name, "dist-tags": { latest: manifest.version }, versions: { [manifest.version]: manifest } }));
    } catch (error) { console.error(error); res.writeHead(500); res.end("internal error"); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const registry = `http://127.0.0.1:${server.address().port}`;
  const main = [...packages.values()].find(pkg => !pkg.manifest.nonoVersion).manifest;
  const prefix = join(work, "installed");
  // Exercise real npm resolution under a Linux/arm64 platform identity; binaries are inspected, not executed on macOS.
  const npmCli = await realpath(execFileSync("which", ["npm"], { encoding: "utf8" }).trim());
  const linuxNpm = "Object.defineProperty(process,'platform',{value:'linux'});Object.defineProperty(process,'arch',{value:'arm64'});const report=process.report.getReport.bind(process.report);process.report.getReport=()=>{const r=report();r.header.glibcVersionRuntime='2.36';return r};require(process.argv[1])";
  await run(process.execPath, ["-e", linuxNpm, npmCli, "install", "--prefix", prefix, "--registry", registry, "--os=linux", "--cpu=arm64", "--libc=glibc", "--ignore-scripts", "--no-audit", "--no-fund", `${main.name}@${main.version}`]);
  const root = join(prefix, "node_modules", main.name);
  const cli = join(root, "bin/actspace-agent");
  const help = await run(process.execPath, [cli, "--help"]);
  assert.match(help, /actspace-agent upgrade/);
  assert.match(help, /actspace-agent uninstall/);
  assert.match(await run(process.execPath, [cli, "upgrade", "--help"]), /Usage: actspace-agent upgrade/);
  assert.match(await run(process.execPath, [cli, "uninstall", "--help"]), /Usage: actspace-agent uninstall \[--purge\]/);
  await run(process.execPath, [cli, "--version"]);
  await run(process.execPath, [cli, "run", "--mock", "--json", "--workspace", work, "--input", "release smoke"]);
  const { resolveNodeHostRipgrepPath } = await import(pathToFileURL(join(root, "vendor/node_modules/@actspace/agent-host/dist/node-ports/ripgrep-path.js")).href);
  assert.ok(resolveNodeHostRipgrepPath({}, cli, "linux", "arm64")?.endsWith("/agent-cli-linux-arm64/bin/rg"));
  const { platformNonoPath } = await import(pathToFileURL(join(root, "vendor/node_modules/@actspace/sandbox-nono/dist/binary.js")).href);
  assert.ok(platformNonoPath(cli, "linux", "arm64")?.endsWith("/agent-cli-linux-arm64/bin/nono"));
  assert.equal((await stat(join(prefix, "node_modules", `${main.name}-linux-arm64`, "bin/nono"))).mode & 0o111, 0o111);
  await assert.rejects(stat(join(prefix, "node_modules", `${main.name}-linux-x64`)), { code: "ENOENT" });
  const mocks = join(work, "mocks");
  await mkdir(mocks);
  const trace = join(work, "management.log");
  for (const command of ["sh", "systemctl"]) {
    const stub = join(mocks, command);
    await writeFile(stub, `#!/bin/sh\necho '${command}' "$@" >> '${trace}'\n`);
    await chmod(stub, 0o755);
  }
  const originalPath = process.env.PATH;
  process.env.PATH = `${mocks}:${originalPath}`;
  try {
    const management = command => run(process.execPath, ["-e", `Object.defineProperty(process,'platform',{value:'linux'});process.getuid=()=>1000;require(process.argv[1]).main(process.argv.slice(2)).then(code=>process.exitCode=code)`, join(root, "vendor/dist/cli.js"), ...command]);
    await management(["upgrade"]);
    assert.ok((await readFile(trace, "utf8")).includes("vendor/scripts/install.sh"));
    const data = join(work, ".actspace");
    await mkdir(data);
    await writeFile(join(data, "env"), "PRESERVED=1\n");
    await mkdir(join(work, ".config/systemd/user"), { recursive: true });
    await writeFile(join(work, ".config/systemd/user/actspace-agent.service"), "fixture");
    await mkdir(join(work, ".local/bin"), { recursive: true });
    await symlink(join(data, "actspace-agent"), join(work, ".local/bin/actspace-agent"));
    await management(["uninstall"]);
    assert.equal(await readFile(join(data, "env"), "utf8"), "PRESERVED=1\n");
    assert.match(await readFile(trace, "utf8"), /systemctl --user disable --now actspace-agent.service/);
    await assert.rejects(stat(join(work, ".config/systemd/user/actspace-agent.service")), { code: "ENOENT" });
    await management(["uninstall", "--purge"]);
    await assert.rejects(stat(data), { code: "ENOENT" });
  } finally { process.env.PATH = originalPath; }
  console.log("Three archives verified; local registry install, optional arm64 package and managed CLI smoke passed.");
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(work, { recursive: true, force: true });
}
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["inherit", "pipe", "inherit"], env: { ...process.env, no_proxy: "127.0.0.1,localhost", NO_PROXY: "127.0.0.1,localhost", HOME: work, ACTSPACE_HOME: join(work, "data") } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; process.stdout.write(chunk); });
    child.once("error", reject); child.once("exit", code => code === 0 ? resolve(output) : reject(new Error(`${command} exited ${code}`)));
  });
}
