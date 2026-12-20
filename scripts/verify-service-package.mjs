import { realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { ripgrepVersion } from "./agent-cli/fetch-ripgrep.mjs";
import { sha256 } from "./sandbox/fetch-nono.mjs";

// Resolve from inside the deployment. A link back to the workspace would fail on another machine.
const root = realpathSync(process.argv[2]);
function file(path) {
  let actual;
  try { actual = realpathSync(path); }
  catch (cause) { throw new Error("Cannot resolve service file: " + path, { cause }); }
  if (!actual.startsWith(root + sep) || !statSync(actual).isFile()) throw new Error("Missing or external service file: " + path);
  return actual;
}
const cli = createRequire(file(join(root, "dist/cli.js")));
const check = file(join(root, "plugin-check.sh"));
if (process.platform !== "win32" && !(statSync(check).mode & 0o111)) throw new Error("Plugin check launcher is not executable: " + check);
file(cli.resolve("@actspace/harness-repo"));
file(cli.resolve("@actspace/plugin-manager"));
file(cli.resolve("@actspace/agent-host"));
const runtimeEntry = file(cli.resolve("@actspace/runtime"));
const runtime = createRequire(runtimeEntry);
const stats = file(runtime.resolve("@actspace/stats-read-model"));
file(join(dirname(stats), "usage-read-model-worker.js"));
// The default Harness is prebuilt. Plugin edits are compiled by plugin-manager at runtime.
file(join(dirname(runtimeEntry), "default-harness", "files.json"));
const pluginManager = createRequire(file(runtime.resolve("@actspace/plugin-manager")));
file(pluginManager.resolve("typescript"));
// The adapter loads TypeScript only to parse a module that came without an import table, such as one the user wrote,
// so a service that starts does not show that it is there.
const adapter = createRequire(file(runtime.resolve("@actspace/cordis-adapter")));
file(adapter.resolve("typescript"));
if (process.platform === "win32") {
  const binary = file(join(root, "bin/rg.exe"));
  if (await sha256(binary) !== ripgrepVersion.assets["win32-x64"].binarySha256) throw new Error("Invalid bundled ripgrep executable");
  for (const name of ["COPYING", "LICENSE-MIT", "UNLICENSE"]) file(join(root, "bin/ripgrep-" + name));
}
