import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";

// Resolve from inside the deployment, including the platform package used by
// esbuild. A link back to the workspace would fail on another machine.
const root = realpathSync(process.argv[2]);
function file(path) {
  const actual = realpathSync(path);
  if (!actual.startsWith(root + sep) || !statSync(actual).isFile()) throw new Error("Missing or external service file: " + path);
  return actual;
}
const cli = createRequire(file(join(root, "dist/cli.js")));
file(cli.resolve("@actspace/agent-host"));
const runtime = createRequire(file(cli.resolve("@actspace/runtime")));
const stats = file(runtime.resolve("@actspace/stats-read-model"));
file(join(dirname(stats), "usage-read-model-worker.js"));
const bundler = createRequire(file(runtime.resolve("esbuild")));
const metadata = JSON.parse(readFileSync(file(bundler.resolve("esbuild/package.json")), "utf8"));
const name = process.platform === "win32" ? "esbuild.exe" : "bin/esbuild";
const binary = file(bundler.resolve(`@esbuild/${process.platform}-${process.arch}/${name}`));
const version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim();
if (version !== metadata.version) throw new Error("Service esbuild version mismatch");
console.log(binary);
